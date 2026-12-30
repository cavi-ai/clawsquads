import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OpenClawPluginApi } from "../../api.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { backingAgentId, hasEphemeralBacking, hasRuntimeToolPolicy, isRuntimeScopedProfile } from "../../src/profiles/ephemeral/ephemeral-backing.js";
import { findEphemeralProfile } from "../../src/profiles/ephemeral/ephemeral-profile.js";
import { registerEphemeralSpawnHook } from "../../src/profiles/ephemeral/ephemeral-spawn-hook.js";
import { createLaneSessionRegistry, evaluateDirectorToolCall, evaluateLaneToolCall, evaluateToolArgRules, formatToolArgRule, registerLaneRuntimeEnforcement } from "../../src/profiles/ephemeral/lane-runtime-enforce.js";
import { collectHostSkillSearchDirs, findSkillToolDrift, formatInlineRuntimeSkills, resolveRuntimeProfileSkills } from "../../src/profiles/profile-skills.js";
import { probeEphemeralSkills, runSquadDoctor } from "../../src/squad/health/squad-doctor.js";
import { buildSquadPlan } from "../../src/squad/lifecycle/squad-plan.js";
import { registerSquadPlanContextTool } from "../../src/squad/lifecycle/squad-plan-context.js";
import { proposalEphemeralSchema } from "../../src/squad/proposals/squad-proposals.js";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "clawsquads-runtime-lane-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fsp.rm(dir, { recursive: true, force: true })));
});

function baseManifest(dir: string, ephemerals: SquadManifest["ephemerals"]): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "dev",
    name: "Dev",
    sharedDir: path.join(dir, "shared"),
    privateRoot: path.join(dir, "private"),
    coordinator: { id: "atlas", role: "coordinator", source: "host" },
    specialists: [],
    ephemerals,
    sandbox: { enabled: true, backend: "openshell" },
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed));
  return parsed.manifest;
}

describe("Part 1: accurate runtime-lane vs backing messaging", () => {
  it("reports zero backing agents for tools.allow + tools.deny + tools.rules + skills", async () => {
    const dir = await makeTempDir();
    const manifest = baseManifest(dir, [
      {
        id: "kestrel",
        purpose: "Independent read-only security reviewer",
        owner: "atlas",
        model: "openai/gpt-6.2-sol",
        runTimeoutSeconds: 600,
        tools: {
          allow: ["read", "github_publish"],
          deny: ["exec"],
          rules: [{ tool: "github_publish", params: { action: { required: true, in: ["inspect_pr"] } } }],
        },
        skills: ["kestrel-security"],
      },
    ]);
    const profile = manifest.ephemerals[0]!;
    expect(hasEphemeralBacking(profile)).toBe(false);
    expect(hasRuntimeToolPolicy(profile)).toBe(true);
    expect(isRuntimeScopedProfile(profile)).toBe(true);

    const resolved = findEphemeralProfile(manifest, "kestrel")!;
    expect(resolved.applied.agentId).toBeUndefined();
    expect(resolved.runtimeTools?.rules).toHaveLength(1);

    const plan = buildSquadPlan(manifest);
    const charter = plan.actions.find((action) => action.kind === "file" && action.target.endsWith("SQUAD.md"));
    expect(charter?.kind === "file" && "contents" in charter ? charter.contents : "").toContain("zero backing agents");
    expect(charter?.kind === "file" && "contents" in charter ? charter.contents : "").not.toContain("an explicit tool allowlist uses a backing agent");
  });

  it("squad_plan_context clarifies tools.allow does not create a persistent backing agent", async () => {
    const dir = await makeTempDir();
    let capturedTool: { execute: (id: string, params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }> } | undefined;
    const api = {
      registerTool: (factory: (ctx: { agentId?: string }) => typeof capturedTool) => {
        capturedTool = factory({ agentId: "atlas" });
      },
    } as unknown as OpenClawPluginApi;

    registerSquadPlanContextTool(api, {
      run: vi.fn(async (args: string[]) => {
        if (args[0] === "agents") return { code: 0, stdout: JSON.stringify([{ id: "atlas", workspace: dir }]), stderr: "" };
        if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [{ key: "openai/gpt-6.2-sol", available: true, local: false }] }), stderr: "" };
        return { code: 0, stdout: "{}", stderr: "" };
      }),
      readHostConfig: () => ({ agents: { entries: { atlas: { workspace: dir } } } }),
      registry: { list: () => [] } as never,
    });

    const out = await capturedTool!.execute("call-1", { modelRouting: "current" });
    const text = out.content[0]!.text;
    expect(text).toContain("ZERO persistent backing agents");
    expect(text).toContain('Only isolation: "backing", memory: "private" (persistent cross-session memory), or per-profile openshellPolicy');
    expect(text).not.toContain("A nonempty tools.allow creates a persistent backing agent");
  });
});

describe("Part 2: runtime skills resolution, bounded inlining, and doctor checks", () => {
  it("resolves slugs from searchDirs, rejects traversal/symlinks, truncates, and detects tool drift", async () => {
    const dir = await makeTempDir();
    const skillDir = path.join(dir, "skills", "kestrel-security");
    await fsp.mkdir(skillDir, { recursive: true });
    await fsp.writeFile(
      path.join(skillDir, "SKILL.md"),
      "---\nname: kestrel-security\n---\nReview diffs using `read` and never run `github_delete_repo`.\n" + "x".repeat(200),
      "utf8",
    );
    const outsideDir = await makeTempDir();
    await fsp.writeFile(path.join(outsideDir, "SKILL.md"), "secret", "utf8");
    const linkDir = path.join(dir, "skills", "symlinked");
    await fsp.symlink(outsideDir, linkDir);

    const ok = await resolveRuntimeProfileSkills(["kestrel-security"], {
      baseDir: dir,
      searchDirs: [path.join(dir, "skills")],
      allowedTools: ["read"],
      maxPerSkillChars: 120,
    });
    expect(ok.missing).toEqual([]);
    expect(ok.resolved).toHaveLength(1);
    expect(ok.resolved[0]!.slug).toBe("kestrel-security");
    expect(ok.resolved[0]!.truncated).toBe(true);
    expect(ok.resolved[0]!.content).toContain("[truncated]");
    expect(ok.resolved[0]!.driftedTools).toEqual(["github_delete_repo"]);
    expect(formatInlineRuntimeSkills(ok.resolved)).toContain("## Bound Skills");

    const bad = await resolveRuntimeProfileSkills(["../outside/SKILL.md", "symlinked"], {
      baseDir: dir,
      searchDirs: [path.join(dir, "skills")],
    });
    expect(bad.resolved).toEqual([]);
    expect(bad.missing).toHaveLength(2);
    expect(bad.missing[0]!.reason).toMatch(/escapes/i);
  });

  it("spawn hook soft-warns on missing skill while inlining resolved SKILL.md files on a runtime lane", async () => {
    const dir = await makeTempDir();
    const skillDir = path.join(dir, "skills", "sec-review");
    await fsp.mkdir(skillDir, { recursive: true });
    await fsp.writeFile(path.join(skillDir, "SKILL.md"), "---\nname: sec-review\n---\nCheck exact SHA and permissions.\n", "utf8");

    const manifest = baseManifest(dir, [
      {
        id: "kestrel",
        purpose: "Security reviewer",
        owner: "atlas",
        model: "openai/gpt-6.2-sol",
        tools: { allow: ["read"] },
        skills: ["sec-review"],
      },
      {
        id: "partial-skill-lane",
        purpose: "Mixed resolved and missing skills",
        owner: "atlas",
        model: "openai/gpt-6.2-sol",
        tools: { allow: ["read"] },
        skills: ["sec-review", "does-not-exist"],
      },
    ]);

    let handler: ((event: { toolName: string; params: Record<string, unknown> }, ctx: { agentId?: string; sessionKey?: string }) => unknown) | undefined;
    const warn = vi.fn();
    const api = {
      logger: { info: vi.fn(), warn, error: vi.fn() },
      on: (name: string, fn: typeof handler) => {
        if (name === "before_tool_call") handler = fn;
      },
    } as unknown as OpenClawPluginApi;

    registerEphemeralSpawnHook(api, {
      router: {
        squadFor: (id?: string) => (id === "atlas" ? manifest : null),
        squadIds: () => ["dev"],
      },
      listManifests: () => [manifest],
      squadsForProfile: () => [manifest],
      readHostConfig: () => ({ agents: { entries: { atlas: { workspace: dir, model: "openai/gpt-6.2-sol" } } } }),
      onLaneSpawn: vi.fn(),
      skillSearchDirs: () => ({ baseDir: dir, searchDirs: [path.join(dir, "skills")] }),
    });

    const valid = await handler!(
      { toolName: "sessions_spawn", params: { label: "eph:kestrel", task: "Review diff A" } },
      { agentId: "atlas", sessionKey: "agent:atlas:main" },
    ) as { params?: Record<string, unknown> };
    expect(String(valid.params?.task)).toContain("## Bound Skills");
    expect(String(valid.params?.task)).toContain("Check exact SHA and permissions.");
    expect(valid.params?.agentId).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();

    const partial = await handler!(
      { toolName: "sessions_spawn", params: { label: "eph:partial-skill-lane", task: "Review diff B" } },
      { agentId: "atlas", sessionKey: "agent:atlas:main" },
    ) as { block?: boolean; params?: Record<string, unknown> };
    expect(partial.block).toBeUndefined();
    expect(String(partial.params?.task)).toContain("Check exact SHA and permissions.");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("does-not-exist"));
  });

  it("bounds the rendered skill block including headings and truncation markers", async () => {
    const dir = await makeTempDir();
    const refs = ["first", "second", "third"];
    for (const ref of refs) {
      const skillDir = path.join(dir, ref);
      await fsp.mkdir(skillDir);
      await fsp.writeFile(path.join(skillDir, "SKILL.md"), "x".repeat(12_000));
    }
    const result = await resolveRuntimeProfileSkills(refs, { searchDirs: [dir] });
    expect(result.missing).toEqual([]);
    expect(result.resolved.map((skill) => skill.content.length)).toEqual([12_000, 12_000, 0]);
    const block = formatInlineRuntimeSkills(result.resolved);
    expect(block).toContain("### Skill: first");
    expect(block).toContain("Source: second (truncated)");
    expect(block.length).toBeLessThanOrEqual(24_000);
  });

  it("probeEphemeralSkills + doctor report ephemeral-skill-missing (error) and ephemeral-skill-tool-drift (warn)", async () => {
    const dir = await makeTempDir();
    const skillDir = path.join(dir, "skills", "drift-skill");
    await fsp.mkdir(skillDir, { recursive: true });
    await fsp.writeFile(path.join(skillDir, "SKILL.md"), "Call `github_publish` and `exec_shell`.\n", "utf8");

    const badManifest = baseManifest(dir, [
      {
        id: "reviewer",
        purpose: "Reviewer",
        owner: "atlas",
        model: "openai/gpt-6.2-sol",
        runTimeoutSeconds: 300,
        tools: { allow: ["read"] },
        skills: ["drift-skill", "missing-skill"],
      },
    ]);
    const probed = await probeEphemeralSkills(badManifest, { manifestDir: dir });
    const result = runSquadDoctor(badManifest, { ephemeralSkills: probed });
    expect(result.ok).toBe(false);
    expect(result.findings.some((f) => f.code === "ephemeral-skill-missing" && f.severity === "error")).toBe(true);
    expect(result.findings.some((f) => f.code === "ephemeral-skill-tool-drift" && f.severity === "warn" && f.message.includes("github_publish"))).toBe(true);
  });

  it("collectHostSkillSearchDirs expands extraDirs and resolves skills consistently in doctor and spawn hook", async () => {
    const homeDir = await makeTempDir();
    const stateDir = path.join(homeDir, ".openclaw");
    const extraSkillRoot = path.join(homeDir, ".agents", "skills");
    const extraSkillDir = path.join(extraSkillRoot, "web-browser");
    await fsp.mkdir(extraSkillDir, { recursive: true });
    await fsp.writeFile(
      path.join(extraSkillDir, "SKILL.md"),
      "---\nname: web-browser\n---\nDrive the browser safely with `web_browser__session_create`.\n",
      "utf8",
    );
    const tildeRoot = path.join(homeDir, "custom-skills");
    const hostConfig = {
      skills: {
        load: {
          extraDirs: ["${HOME}/.agents/skills", "${OPENCLAW_STATE_DIR}/workspace/skills", "~/custom-skills"],
        },
      },
    };
    const dirs = collectHostSkillSearchDirs(hostConfig, {
      env: { HOME: homeDir, OPENCLAW_STATE_DIR: stateDir },
    });
    expect(dirs).toContain(extraSkillRoot);
    expect(dirs).toContain(path.join(stateDir, "workspace", "skills"));
    expect(dirs).toContain(tildeRoot);
    expect(dirs).toContain(path.join(stateDir, "skills"));

    const manifest = baseManifest(homeDir, [
      {
        id: "browser-operator",
        purpose: "Browser operator",
        owner: "atlas",
        model: "openai/gpt-6.2-sol",
        runTimeoutSeconds: 300,
        tools: { allow: ["web_browser__*"] },
        skills: ["web-browser"],
      },
    ]);
    const probed = await probeEphemeralSkills(manifest, {
      manifestDir: homeDir,
      hostConfig: { skills: { load: { extraDirs: [extraSkillRoot] } } },
    });
    expect(probed["browser-operator"]?.missing).toEqual([]);
    expect(probed["browser-operator"]?.driftedTools).toEqual([]);
    const doctor = runSquadDoctor(manifest, { ephemeralSkills: probed });
    expect(doctor.ok).toBe(true);

    // Spawn hook resolves the exact same extraDirs skill and inlines its contents.
    let handler: ((event: { toolName: string; params: Record<string, unknown> }, ctx: { agentId?: string; sessionKey?: string }) => unknown) | undefined;
    const api = {
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
      on: (name: string, fn: typeof handler) => {
        if (name === "before_tool_call") handler = fn;
      },
    } as unknown as OpenClawPluginApi;
    registerEphemeralSpawnHook(api, {
      router: { squadFor: (id?: string) => (id === "atlas" ? manifest : null), squadIds: () => ["dev"] },
      listManifests: () => [manifest],
      squadsForProfile: () => [manifest],
      readHostConfig: () => ({ agents: { entries: { atlas: { workspace: homeDir, model: "openai/gpt-6.2-sol" } } }, skills: { load: { extraDirs: [extraSkillRoot] } } }),
      onLaneSpawn: vi.fn(),
      skillSearchDirs: () => ({ baseDir: homeDir, searchDirs: collectHostSkillSearchDirs({ skills: { load: { extraDirs: [extraSkillRoot] } } }, { env: { HOME: homeDir, OPENCLAW_STATE_DIR: stateDir } }) }),
    });
    const spawned = await handler!(
      { toolName: "sessions_spawn", params: { label: "eph:browser-operator", task: "Inspect page" } },
      { agentId: "atlas", sessionKey: "agent:atlas:main" },
    ) as { params?: Record<string, unknown> };
    expect(String(spawned.params?.task)).toContain("Drive the browser safely");
  });

  it("resolves explicit workspace-style skill paths under a custom skill root", async () => {
    const workspace = await makeTempDir();
    const extraSkills = path.join(workspace, "extra-skills");
    const skillDir = path.join(extraSkills, "scout");
    await fsp.mkdir(skillDir, { recursive: true });
    const skillFile = path.join(skillDir, "SKILL.md");
    await fsp.writeFile(skillFile, "---\nname: scout\n---\nScout steps.\n", "utf8");

    const result = await resolveRuntimeProfileSkills(["skills/scout/SKILL.md"], {
      baseDir: workspace,
      searchDirs: collectHostSkillSearchDirs({ skills: { load: { extraDirs: [extraSkills] } } }, { includeHostDefaults: false }),
    });
    expect(result.missing).toEqual([]);
    expect(result.resolved).toEqual([expect.objectContaining({ filePath: skillFile })]);
  });

  it("uses the effective OpenClaw home for extra dirs and the config directory for managed skills", async () => {
    const home = await makeTempDir();
    const effectiveHome = path.join(home, "claw-home");
    const configDir = path.join(effectiveHome, "config");
    const dirs = collectHostSkillSearchDirs({ skills: { load: { extraDirs: ["~/extra"] } } }, {
      env: { HOME: home, OPENCLAW_HOME: "~/claw-home", OPENCLAW_CONFIG_PATH: "~/config/openclaw.json" },
    });
    expect(dirs).toEqual([
      path.join(effectiveHome, "extra"),
      path.join(configDir, "skills"),
      path.join(effectiveHome, ".openclaw", "workspace", "skills"),
      path.join(effectiveHome, ".openclaw", ".agents", "skills"),
      path.join(home, ".agents", "skills"),
    ]);
  });

  it("includes personal skills only for the default state or when explicitly configured", async () => {
    const home = await makeTempDir();
    const personalSkills = path.join(home, ".agents", "skills");
    const defaultState = path.join(home, ".openclaw");
    const stateAlias = path.join(home, "default-state");
    await fsp.mkdir(defaultState);
    await fsp.symlink(defaultState, stateAlias, "dir");

    const namedEnv = { HOME: home, OPENCLAW_PROFILE: "review" };
    const namedDirs = collectHostSkillSearchDirs({}, { env: namedEnv });
    expect(namedDirs).toContain(path.join(home, ".openclaw-review", "skills"));
    expect(namedDirs).not.toContain(personalSkills);
    const customEnv = { HOME: home, OPENCLAW_STATE_DIR: "~/custom-state" };
    expect(collectHostSkillSearchDirs({}, { env: customEnv })).not.toContain(personalSkills);
    expect(collectHostSkillSearchDirs({ skills: { load: { extraDirs: [personalSkills] } } }, { env: customEnv }))
      .toContain(personalSkills);
    expect(collectHostSkillSearchDirs({}, { env: { ...namedEnv, OPENCLAW_STATE_DIR: stateAlias } }))
      .toContain(personalSkills);
  });

  it("scans a skill root once across unresolved names and refreshes on the next call", async () => {
    const dir = await makeTempDir();
    const nested = path.join(dir, "skills");
    await fsp.mkdir(nested);
    for (let i = 0; i < 100; i++) {
      const folder = path.join(nested, `folder-${i}`);
      await fsp.mkdir(folder);
      await fsp.writeFile(path.join(folder, "SKILL.md"), `---\nname: alias-${i}\n---\nOriginal`);
    }
    const refs = Array.from({ length: 10 }, (_, i) => `missing-${i}`);
    const listing = vi.spyOn(fsp, "readdir");
    try {
      const result = await resolveRuntimeProfileSkills([...refs, "alias-2", "alias-3"], { searchDirs: [dir] });
      expect(result.missing.map(m => m.ref)).toEqual(refs);
      expect(result.resolved.map(s => s.slug)).toEqual(["alias-2", "alias-3"]);
      expect(listing).toHaveBeenCalledTimes(2);
    } finally {
      listing.mockRestore();
    }
    await fsp.writeFile(path.join(nested, "folder-2", "SKILL.md"), "---\nname: alias-2\n---\nUpdated");
    const fresh = await resolveRuntimeProfileSkills(["alias-2"], { searchDirs: [dir] });
    expect(fresh.resolved[0]?.content).toContain("Updated");
  });

  it("matches bare slugs via case-insensitive directory or frontmatter name while still rejecting symlinks", async () => {
    const dir = await makeTempDir();
    const renamedDir = path.join(dir, "skills", "ReleaseDir");
    await fsp.mkdir(renamedDir, { recursive: true });
    await fsp.writeFile(path.join(renamedDir, "SKILL.md"), "---\nname: git-grandmaster\n---\nRelease steps.\n", "utf8");
    const casedDir = path.join(dir, "skills", "MyHelper");
    await fsp.mkdir(casedDir, { recursive: true });
    await fsp.writeFile(path.join(casedDir, "SKILL.md"), "---\nname: MyHelper\n---\nHelper steps.\n", "utf8");
    const outsideDir = await makeTempDir();
    await fsp.writeFile(path.join(outsideDir, "SKILL.md"), "---\nname: leaked-skill\n---\nsecret\n", "utf8");
    await fsp.symlink(outsideDir, path.join(dir, "skills", "leaked-link"));

    const res = await resolveRuntimeProfileSkills(["git-grandmaster", "myhelper", "leaked-skill"], {
      baseDir: dir,
      searchDirs: [dir],
    });
    expect(res.resolved.map((s) => s.slug)).toEqual(["git-grandmaster", "MyHelper"]);
    expect(res.missing.map((m) => m.ref)).toEqual(["leaked-skill"]);
  });

  it("keeps a workspace's fallback scan inside its guarded root", async () => {
    const workspace = await makeTempDir();
    const skillRoot = await makeTempDir();
    const skillDir = path.join(skillRoot, "helper-dir");
    await fsp.mkdir(skillDir);
    await fsp.writeFile(path.join(skillDir, "SKILL.md"), "---\nname: sample-helper\n---\nHelper steps.\n");
    await fsp.symlink(skillRoot, path.join(workspace, "skills"), "dir");

    const workspaceResult = await resolveRuntimeProfileSkills(["sample-helper"], { searchDirs: [workspace] });
    expect(workspaceResult.resolved).toEqual([]);
    expect(workspaceResult.missing.map(({ ref }) => ref)).toEqual(["sample-helper"]);
    const trustedResult = await resolveRuntimeProfileSkills(["sample-helper"], { searchDirs: [skillRoot] });
    expect(trustedResult.resolved.map(({ slug }) => slug)).toEqual(["sample-helper"]);
  });

  it("resolves relative explicit skills/<slug>/SKILL.md from coordinator workspace before manifestDir and treats bare slugs as bound", async () => {
    const manifestDir = await makeTempDir();
    const coordWs = await makeTempDir();
    const skillDir = path.join(coordWs, "skills", "scout");
    await fsp.mkdir(skillDir, { recursive: true });
    await fsp.writeFile(path.join(skillDir, "SKILL.md"), "---\nname: scout\n---\nScout steps.\n", "utf8");

    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "ws-skill-squad",
      sharedDir: path.join(manifestDir, "shared"),
      privateRoot: path.join(manifestDir, "private"),
      coordinator: { id: "lead", role: "lead" },
      ephemerals: [
        { id: "finder", purpose: "Follow skills/scout/SKILL.md.", skills: ["skills/scout/SKILL.md"] },
        { id: "slugged", purpose: "Follow skills/scout/SKILL.md.", skills: ["scout"] },
      ],
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));

    const probed = await probeEphemeralSkills(parsed.manifest, {
      manifestDir,
      hostAgents: [{ id: "lead", workspace: coordWs }],
      includeHostDefaults: false,
    });
    expect(probed.finder?.missing).toEqual([]);
    expect(probed.slugged?.missing).toEqual([]);

    const missing = await resolveRuntimeProfileSkills(["../outside/SKILL.md", "skills/missing/SKILL.md"], {
      baseDir: manifestDir,
      searchDirs: [coordWs],
    });
    expect(missing.missing[0]?.reason).toBe("relative skill path escapes its base directory");
    expect(missing.missing[1]?.reason).toBe("skill path not found in configured skill directories");
    expect(missing.missing[1]?.reason).not.toContain("ENOENT");

    const doctor = runSquadDoctor(parsed.manifest, { ephemeralSkills: probed });
    expect(doctor.findings.filter((f) => f.code === "ephemeral-prose-skill-unbound")).toEqual([]);
    expect(doctor.findings.filter((f) => f.code === "ephemeral-skill-missing")).toEqual([]);
  });

  it("findSkillToolDrift ignores prose snake_case identifiers and data fences while catching real tool refs", () => {
    const md = [
      "When `selected_character` is set, save output to `output_path` at `frame_rate` with `session_key` and `dry_run`.",
      "```json",
      '{ "github_publish": true, "exec_shell": false }',
      "```",
      "```yaml",
      "action: delete_repo",
      "```",
      "Use `read`, `github_publish`, `github_delete_repo`, `exec_shell`, `mcp__foo__bar`, and `custom_fn(arg)`.",
    ].join("\n");
    const drifted = findSkillToolDrift(md, ["read"]);
    expect(drifted).toEqual([
      "custom_fn",
      "exec_shell",
      "github_delete_repo",
      "github_publish",
      "mcp__foo__bar",
    ]);
  });

  it("ignores tool-shaped data inside fences and warns about native tools in adjacent prose", () => {
    const md = [
      "Use `session_status`.",
      "~~~yaml",
      "action: '`github_publish`'",
      "~~~",
      "```json",
      '{ "marker": "```", "action": "`github_delete_repo`" }',
      "```",
      "````toml",
      "```",
      'action = "`exec_shell`"',
      "````",
      "Use `conversations_send`.",
    ].join("\r\n");
    expect(findSkillToolDrift(md, ["read"])).toEqual(["conversations_send", "session_status"]);
  });
});

describe("Part 3: declarative fail-closed tools.rules", () => {
  it("checks argument rules on standing members and backing sessions without lane bindings", async () => {
    const dir = await makeTempDir();
    const rules = [{ tool: "lookup", params: { view: { required: true, in: ["summary"] } } }];
    const manifest = baseManifest(dir, [
      { id: "worker", purpose: "Lookup", isolation: "backing", tools: { allow: ["lookup"], rules } },
    ]);
    manifest.coordinator.tools = { rules };
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const api = { on: (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn) } as unknown as OpenClawPluginApi;
    registerLaneRuntimeEnforcement(api, {
      registry: createLaneSessionRegistry(),
      squadForId: () => manifest,
      listManifests: () => [manifest],
    });
    const beforeTool = handlers.get("before_tool_call")!;
    const backingId = backingAgentId(manifest.id, "worker");
    for (const ctx of [
      { agentId: "atlas", sessionKey: "agent:atlas:main" },
      { agentId: "atlas", sessionKey: "agent:atlas:subagent:unlabeled" },
      { agentId: backingId, sessionKey: `agent:${backingId}:main` },
      { agentId: backingId, sessionKey: `agent:${backingId}:subagent:unlabeled` },
    ]) {
      expect(beforeTool({ toolName: "lookup", params: { view: "summary" } }, ctx)).toBeUndefined();
      expect(beforeTool({ toolName: "lookup", params: { view: "full" } }, ctx)).toMatchObject({ block: true });
      expect(beforeTool({
        toolName: "dispatch_action", params: { id: "lookup", arguments: { view: "full" } },
      }, ctx)).toMatchObject({ block: true });
    }
  });

  it("enforces in, notIn, required, prefix, denySubstring, denyParams on direct and proxied dispatch_action calls", async () => {
    const dir = await makeTempDir();
    const manifest = baseManifest(dir, [
      {
        id: "ci-reader",
        purpose: "Read-only CI inspection",
        owner: "atlas",
        model: "openai/gpt-6.2-sol",
        tools: {
          allow: ["github_publish", "read", "write", "web_browser__session_create"],
          rules: [
            { tool: "github_publish", params: { action: { required: true, in: ["inspect_pr"] } } },
            { tool: "write", params: { path: { required: true, prefix: ["/work/"], denySubstring: [".git", "/harness/openclaw"] } } },
            { tool: "web_browser__*", denyParams: ["cookies"], params: { origin: { notIn: ["https://prod.example"] } } },
            { tool: "tool_search", denyParams: ["includeHidden"] },
            { tool: "dispatch_action", denyParams: ["metadata"] },
          ],
        },
      },
    ]);
    const profile = manifest.ephemerals[0]!;

    expect(evaluateLaneToolCall(profile, "github_publish", { action: "inspect_pr" }).allowed).toBe(true);
    expect(evaluateLaneToolCall(profile, "github_publish", { action: "publish" }).allowed).toBe(false);
    expect(evaluateLaneToolCall(profile, "github_publish", undefined).allowed).toBe(false);

    // Proxied dispatch_action enforces inner arguments and fails closed when omitted.
    expect(evaluateLaneToolCall(profile, "dispatch_action", { name: "github_publish", arguments: { action: "inspect_pr" } }).allowed).toBe(true);
    expect(evaluateLaneToolCall(profile, "dispatch_action", { name: "github_publish", arguments: { action: "publish" } }).allowed).toBe(false);
    expect(evaluateLaneToolCall(profile, "dispatch_action", { name: "github_publish" }).allowed).toBe(false);
    expect(evaluateLaneToolCall(profile, "tool_search", { query: "github" }).allowed).toBe(true);
    expect(evaluateLaneToolCall(profile, "tool_search", { includeHidden: true }).allowed).toBe(false);
    expect(evaluateLaneToolCall(profile, "tool_call", { id: "github_publish", arguments: { action: "inspect_pr" }, metadata: {} }).allowed).toBe(false);

    // Path prefix + denySubstring checks.
    expect(evaluateLaneToolCall(profile, "write", { path: "/work/src/app.ts" }).allowed).toBe(true);
    expect(evaluateLaneToolCall(profile, "write", { path: "/etc/passwd" }).allowed).toBe(false);
    expect(evaluateLaneToolCall(profile, "write", { path: "/work/.git/config" }).allowed).toBe(false);
    expect(evaluateLaneToolCall(profile, "write", { path: "/work/harness/openclaw" }).allowed).toBe(false);

    // denyParams + notIn checks.
    expect(evaluateLaneToolCall(profile, "web_browser__session_create", { origin: "http://127.0.0.1:4173" }).allowed).toBe(true);
    expect(evaluateLaneToolCall(profile, "web_browser__session_create", { cookies: true }).allowed).toBe(false);
    expect(evaluateLaneToolCall(profile, "web_browser__session_create", { origin: "https://prod.example" }).allowed).toBe(false);

    // Director-level rules also enforce cleanly.
    const directorParsed = parseSquadManifest({
      ...manifest,
      coordinator: {
        id: "atlas",
        role: "coordinator",
        source: "host",
        tools: {
          allow: ["read", "sessions_spawn", "github_publish"],
          rules: [profile.tools!.rules![0]!, { tool: "dispatch_action", denyParams: ["metadata"] }],
        },
      },
    });
    if (!directorParsed.ok) throw new Error(JSON.stringify(directorParsed));
    const directorManifest = directorParsed.manifest;
    expect(evaluateDirectorToolCall(directorManifest, directorManifest.coordinator as never, "github_publish", { action: "inspect_pr" }).allowed).toBe(true);
    expect(evaluateDirectorToolCall(directorManifest, directorManifest.coordinator as never, "github_publish", { action: "publish" }).allowed).toBe(false);
    expect(evaluateDirectorToolCall(directorManifest, directorManifest.coordinator as never, "dispatch_action", {
      name: "github_publish", arguments: { action: "inspect_pr" },
    }).allowed).toBe(true);
    expect(evaluateDirectorToolCall(directorManifest, directorManifest.coordinator as never, "dispatch_action", {
      name: "github_publish", arguments: { action: "inspect_pr" }, metadata: {},
    }).allowed).toBe(false);

    // Helper summary + proposal schema preserve rules verbatim.
    expect(formatToolArgRule(profile.tools!.rules![0]!)).toContain("github_publish");
    expect(proposalEphemeralSchema.safeParse({
      id: "ci-reader",
      purpose: "Inspect CI",
      runTimeoutSeconds: 120,
      tools: { allow: ["github_publish"], rules: [{ tool: "github_publish", params: { action: { required: true, in: ["inspect_pr"] } } }] },
    }).success).toBe(true);
    expect(evaluateToolArgRules("Test", undefined, "anything", {}).allowed).toBe(true);
  });
});
