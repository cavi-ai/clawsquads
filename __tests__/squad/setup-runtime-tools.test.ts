import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isToolAllowed, resolveSandboxRuntimeStatusAsync } from "openclaw/plugin-sdk/sandbox";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { runSquadDoctor } from "../../src/squad/health/squad-doctor.js";
import { execUp } from "../../src/squad/lifecycle/squad-up-exec.js";
import { applyMemberConfigPatch, buildMemberConfigPatch, removeMemberConfigPatch, type ConfigAgentEntry, type HostConfigDraft } from "../../src/squad/squad-config-patch.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { WORKBOARD_WORKER_TOOLS } from "../../src/squad/squad-tools.js";

let root: string;
beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-tools-")));
});
afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function squad() {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "studio",
    sharedDir: path.join(root, "shared"),
    privateRoot: path.join(root, "private"),
    coordinator: { id: "lead", role: "planner", source: "host" },
    specialists: [],
    sandbox: { enabled: false },
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

describe("standing member tool policy", () => {
  const attachedIds = new Set(["lead"]);
  const patch = buildMemberConfigPatch([{ kind: "attach", agentId: "lead", tier: "coordinator" }], {
    hostSandboxed: () => true,
  });

  it.each([{ allow: [] }, { allow: ["read"] }, { alsoAllow: ["read"] }])("keeps a single host allow shape for %j", (policy) => {
    const before = { profile: "coding", ...policy, deny: ["squad_assign"], sandbox: { tools: { ...policy, deny: ["workboard_block"] } } };
    const draft: HostConfigDraft = { agents: { entries: { lead: { tools: structuredClone(before) } } } };
    const tools = draft.agents!.entries!.lead!.tools!;
    const key = policy.allow ? "allow" : "alsoAllow";
    applyMemberConfigPatch(draft, patch, { attachedIds });
    const once = structuredClone(draft);
    applyMemberConfigPatch(draft, patch, { attachedIds });
    expect(draft).toEqual(once);
    for (const layer of [tools, tools.sandbox!.tools!]) {
      if (layer === tools.sandbox!.tools && policy.allow?.length === 0) {
        for (const tool of ["read", "exec", "squad_roster", "workboard_complete", "workboard_heartbeat"]) {
          expect(isToolAllowed(layer, tool), tool).toBe(true);
        }
        expect(isToolAllowed(layer, "workboard_block")).toBe(false);
        expect(layer.allow).toEqual([]);
      } else {
        expect(layer[key]).toEqual(expect.arrayContaining(["squad_roster", "workboard_complete", "workboard_heartbeat"]));
      }
      expect(layer).not.toHaveProperty(key === "allow" ? "alsoAllow" : "allow");
    }
    expect(tools[key]).not.toContain("squad_assign");
    expect(tools.sandbox!.tools![key]).not.toContain("workboard_block");
    removeMemberConfigPatch(draft, ["lead"], root, attachedIds);
    expect(tools).toEqual(before);
  });

  it("does not add tools matching host deny patterns", () => {
    const tools = { deny: ["SQUAD_*"], sandbox: { tools: { deny: ["workboard_*"] } } };
    const draft: HostConfigDraft = { agents: { entries: { lead: { tools } } } };
    applyMemberConfigPatch(draft, patch, { attachedIds });
    expect(tools).not.toMatchObject({ alsoAllow: expect.arrayContaining(["squad_roster"]) });
    expect(tools.sandbox.tools).not.toMatchObject({ alsoAllow: expect.arrayContaining(["workboard_complete"]) });
  });

  it("reports a local sandbox list shadowing a global grant and names only missing worker tools", () => {
    const hostConfig = {
      tools: { sandbox: { tools: { alsoAllow: [...WORKBOARD_WORKER_TOOLS] } } },
      agents: { defaults: { sandbox: { mode: "all" } }, entries: {
        lead: { tools: { sandbox: { tools: { alsoAllow: ["workboard_heartbeat"] } } } },
      } },
    };
    const warnings = runSquadDoctor(squad(), { hostConfig }).findings.filter(f => f.code === "sandbox-worker-tools");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.message).toContain("workboard_complete, workboard_block");
    expect(warnings[0]?.message).not.toContain("workboard_heartbeat");
    applyMemberConfigPatch(hostConfig, patch, { attachedIds });
    expect(runSquadDoctor(squad(), { hostConfig }).findings.some(f => f.code === "sandbox-worker-tools")).toBe(false);
    expect(hostConfig.agents.entries.lead.tools.sandbox.tools.alsoAllow.filter(t => t.startsWith("workboard_")))
      .toEqual([...WORKBOARD_WORKER_TOOLS, "workboard_attachment_add"]);
  });

  it.each([false, true])("retains inherited sandbox grants when attaching a worker (local edit: %s)", async (edited) => {
    const hostTool = "example_lookup";
    const manualTool = "example_notes";
    const lead: ConfigAgentEntry = {};
    const hostConfig = {
      tools: { sandbox: { tools: { alsoAllow: [hostTool] } } },
      agents: { defaults: { sandbox: { mode: "all" } }, entries: { lead } },
    };
    const before = structuredClone(lead);
    const toolPolicy = async () => (await resolveSandboxRuntimeStatusAsync({
      cfg: hostConfig, sessionKey: "agent:lead:card", preparedSessionEntry: null,
    })).toolPolicy;

    expect(isToolAllowed(await toolPolicy(), hostTool)).toBe(true);
    applyMemberConfigPatch(hostConfig, patch, { attachedIds });
    const attached = await toolPolicy();
    expect(isToolAllowed(attached, hostTool)).toBe(true);
    expect(isToolAllowed(attached, "workboard_complete")).toBe(true);
    if (edited) {
      const policy = lead.tools!.sandbox!.tools!;
      policy.alsoAllow = [...(policy.alsoAllow as string[]), manualTool];
    }
    removeMemberConfigPatch(hostConfig, ["lead"], root, attachedIds);
    const detached = await toolPolicy();
    expect(isToolAllowed(detached, hostTool)).toBe(true);
    expect(isToolAllowed(detached, "workboard_complete")).toBe(false);
    if (edited) expect(lead.tools?.sandbox?.tools?.alsoAllow).toEqual([hostTool, manualTool]);
    else expect(lead).toEqual(before);
  });

  it("preserves inherited denies when provisioning and reports the denied tools", () => {
    const hostConfig = {
      tools: { deny: ["squad_assign"], sandbox: { tools: { deny: ["workboard_complete"] } } },
      agents: { entries: { lead: { sandbox: { mode: "all" }, tools: { alsoAllow: ["read"], sandbox: { tools: { allow: ["read"] } } } } } },
    };
    applyMemberConfigPatch(hostConfig, patch, { attachedIds });
    const tools = hostConfig.agents.entries.lead.tools;
    expect(tools.alsoAllow).not.toContain("squad_assign");
    expect(tools.sandbox.tools.allow).not.toContain("workboard_complete");
    const warning = runSquadDoctor(squad(), { hostConfig }).findings.find(f => f.code === "sandbox-worker-tools");
    expect(warning?.message).toContain("workboard_complete");
    expect(warning?.fix).toMatch(/deny/i);
  });

  it("does not mask inherited sandbox restrictions when adding a member deny rule", () => {
    const hostConfig = {
      tools: { sandbox: { tools: { deny: ["exec"] } } },
      agents: { entries: { lead: { tools: { sandbox: { tools: { allow: ["read", "exec"] } } } } } },
    };
    const restricted = buildMemberConfigPatch([{
      kind: "attach", agentId: "lead", tier: "coordinator", tools: { allow: ["read"], deny: ["write"] },
    }], { hostSandboxed: () => true });
    const before = structuredClone(hostConfig.agents);
    applyMemberConfigPatch(hostConfig, restricted, { attachedIds });
    expect(hostConfig.agents.entries.lead.tools.sandbox.tools).toMatchObject({ deny: ["exec", "write"] });
    removeMemberConfigPatch(hostConfig, ["lead"], root, attachedIds);
    expect(hostConfig.agents).toEqual(before);
  });

  it.each([false, true])("keeps inherited sandbox denies after a local edit (reapply: %s)", (reapply) => {
    const policy: { allow: string[]; deny?: string[] } = { allow: ["read", "exec", "write", "edit"] };
    const hostConfig = {
      tools: { sandbox: { tools: { deny: ["exec"] } } },
      agents: { entries: { lead: { tools: { sandbox: { tools: policy } } } } },
    };
    const restricted = buildMemberConfigPatch([{
      kind: "attach", agentId: "lead", tier: "coordinator", tools: { allow: ["read"], deny: ["write"] },
    }], { hostSandboxed: () => true });
    applyMemberConfigPatch(hostConfig, restricted, { attachedIds });
    expect(policy.deny).toEqual(["exec", "write"]);
    policy.deny!.push("edit");
    if (reapply) {
      applyMemberConfigPatch(hostConfig, restricted, { attachedIds });
      expect(isToolAllowed(policy, "exec")).toBe(false);
      expect(policy.deny).toEqual(["exec", "edit", "write"]);
    }
    removeMemberConfigPatch(hostConfig, ["lead"], root, attachedIds);
    expect(isToolAllowed(policy, "exec")).toBe(false);
    expect(isToolAllowed(policy, "edit")).toBe(false);
    expect(isToolAllowed(policy, "write")).toBe(true);
    expect(policy.deny).toEqual(["exec", "edit"]);
  });

  it("accepts wildcard grants without adding tools to a host-owned allow list", () => {
    const hostConfig = { agents: { entries: { lead: {
      sandbox: { mode: "all" },
      tools: { allow: ["*"], sandbox: { tools: { allow: ["*"] } } },
    } } } };
    const before = structuredClone(hostConfig);
    applyMemberConfigPatch(hostConfig, patch, { attachedIds });
    expect(hostConfig).toEqual(before);
    expect(runSquadDoctor(squad(), { hostConfig }).findings.some(f => f.code === "sandbox-worker-tools")).toBe(false);
  });

  it("distinguishes a host denial from a missing sandbox grant", () => {
    const hostConfig = { agents: { entries: { lead: {
      sandbox: { mode: "all" },
      tools: { sandbox: { tools: { allow: [...WORKBOARD_WORKER_TOOLS], deny: ["workboard_complete"] } } },
    } } } };
    const warning = runSquadDoctor(squad(), { hostConfig }).findings.find(f => f.code === "sandbox-worker-tools");
    expect(warning?.message).toContain("workboard_complete");
    expect(warning?.message).not.toContain("workboard_heartbeat");
    expect(warning?.fix).toMatch(/deny/i);
  });
});

describe("host coordinator workspace materialization", () => {
  async function up(workspace: string, skills?: string[]) {
    const parsed = parseSquadManifest({
      schemaVersion: 1,
      id: "studio",
      sharedDir: path.join(root, "shared"),
      privateRoot: path.join(root, "private"),
      coordinator: { id: "lead", role: "planner", source: "host", ...(skills ? { skills } : {}) },
      specialists: [],
      sandbox: { enabled: false },
    });
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const manifest = parsed.manifest;
    const manifestPath = path.join(root, "squad.json");
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    const draft = { agents: { entries: { lead: { workspace } } } };
    const ledger = openLedger(path.join(root, "ledger.sqlite"));
    try {
      const { result } = await execUp(manifestPath, manifest, {
        registry: createSquadRegistry({ squadsDir: root, extraManifestPaths: () => [manifestPath] }),
        readHostConfig: () => draft,
        runClawCommand: async ([command, action, key]) => {
          if (command === "agents" && action === "list") return { code: 0, stdout: JSON.stringify([{ id: "lead", workspace }]), stderr: "" };
          if (command === "config" && action === "get" && key === "agents.entries") return { code: 0, stdout: JSON.stringify(draft.agents.entries), stderr: "" };
          throw new Error("Unexpected host call");
        },
        mutateConfig: (async (params: { mutate: (draft: never, ctx: never) => unknown }) => {
          await params.mutate(draft as never, {} as never);
          return { changed: true };
        }) as never,
        canWriteBindAllowlist: async () => false,
        ledger,
        logger: { info: () => {} },
      });
      return result;
    } finally {
      ledger.close();
    }
  }

  it("writes zero files into a host workspace when no member skills or persona are declared", async () => {
    const workspace = path.join(root, "workspace");
    await fs.mkdir(workspace);
    await fs.writeFile(path.join(workspace, "AGENTS.md"), "# Lead\n", "utf8");
    await fs.writeFile(path.join(workspace, "IDENTITY.md"), "- **Name:** Lead\n", "utf8");
    const result = await up(workspace);
    expect(result.skillsWritten).toEqual([]);
    expect(result.skillsSkipped).toEqual([]);
    expect(await fs.readdir(workspace)).toEqual(["AGENTS.md", "IDENTITY.md"]);
    expect(await fs.readFile(path.join(workspace, "AGENTS.md"), "utf8")).toBe("# Lead\n");
    expect(await fs.readFile(path.join(workspace, "IDENTITY.md"), "utf8")).toBe("- **Name:** Lead\n");
  });

  it("materializes declared member skills idempotently without writing clawsquads-member", async () => {
    const workspace = path.join(root, "workspace");
    await fs.mkdir(workspace);
    const skillDir = path.join(root, "src-skills", "lead-qa");
    await fs.mkdir(skillDir, { recursive: true });
    const content = "---\nname: lead-qa\ndescription: Verify deliverables\n---\nCheck.\n";
    await fs.writeFile(path.join(skillDir, "SKILL.md"), content, "utf8");

    expect((await up(workspace, ["src-skills/lead-qa"])).skillsWritten).toEqual(["lead"]);
    expect(await fs.readFile(path.join(workspace, "skills", "lead-qa", "SKILL.md"), "utf8")).toBe(content);
    await expect(fs.stat(path.join(workspace, "skills", "clawsquads-member"))).rejects.toMatchObject({ code: "ENOENT" });
    expect((await up(workspace, ["src-skills/lead-qa"])).skillsWritten).toEqual([]);
  });

  it("refuses a linked skill target and reports a missing host workspace when skills are declared", async () => {
    const skillDir = path.join(root, "src-skills", "lead-qa");
    await fs.mkdir(skillDir, { recursive: true });
    await fs.writeFile(path.join(skillDir, "SKILL.md"), "---\nname: lead-qa\ndescription: Verify\n---\nCheck.\n", "utf8");

    const workspace = path.join(root, "workspace");
    const target = path.join(workspace, "skills", "lead-qa", "SKILL.md");
    const original = path.join(root, "original");
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(original, "Local content");
    await fs.symlink(original, target);
    const linked = await up(workspace, ["src-skills/lead-qa"]);
    expect(linked.skillsSkipped).toContainEqual({ id: "lead:src-skills/lead-qa", reason: expect.stringMatching(/could not materialize/i) });
    expect(linked.skillsWritten).not.toContain("lead");
    expect(await fs.readFile(original, "utf8")).toBe("Local content");

    const missing = path.join(root, "missing");
    const missingResult = await up(missing, ["src-skills/lead-qa"]);
    expect(missingResult.skillsSkipped).toContainEqual({ id: "lead", reason: expect.stringMatching(/workspace/i) });
    expect(missingResult.skillsWritten).not.toContain("lead");
    await expect(fs.stat(missing)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
