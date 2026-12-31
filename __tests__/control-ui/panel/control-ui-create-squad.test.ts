import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { openclawCliRunner, type ClawCommandRunner } from "../../../src/runners/claws-add-runner.js";
import { createSquad } from "../../../src/squad/lifecycle/create-squad.js";
import { buildSquadPlan } from "../../../src/squad/lifecycle/squad-plan.js";
import { checkProvisioning, resolveProvisioning } from "../../../src/squad/lifecycle/squad-provisioning.js";
import { createSquadRegistry } from "../../../src/squad/squad-registry.js";
import { applyManifestEdit } from "../../../src/manifest/manifest-write.js";
import { parseSquadManifest } from "../../../src/manifest/squad-manifest.js";
import { setupModelIssue, withSetupRouting } from "../../../src/squad/routing/model-routing.js";
import { instantiatePreset, loadPreset } from "../../../src/templates/presets.js";

const roots: string[] = [];
async function tempRoot(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-create-")));
  roots.push(root);
  return root;
}
afterEach(async () => {
  while (roots.length) {
    const root = roots.pop();
    if (root) await fs.rm(root, { recursive: true, force: true });
  }
});
const host = (agents: string[]): ClawCommandRunner => async (args) => {
  if (args[0] === "agents") return { code: 0, stdout: JSON.stringify(agents.map((id) => ({ id }))), stderr: "" };
  if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [{ key: "acme/one", available: true }] }), stderr: "" };
  if (args[0] === "config" && args[1] === "get" && args[2] === "agents.entries") return { code: 0, stdout: "{}", stderr: "" };
  if (args[0] === "config" && args[1] === "get" && args[2] === "plugins.entries.clawsquads.hooks") return { code: 0, stdout: '{"allowConversationAccess":true}', stderr: "" };
  return { code: 1, stdout: "", stderr: "unexpected" };
};

describe("createSquad", () => {
  it("maps preset IDs to the installed roles and checks every selected model against host facts", async () => {
    const raw = instantiatePreset(await loadPreset("media-production"), {
      squadId: "new-crew", sharedDir: "/srv/crew/shared", privateRoot: "/srv/crew/private",
    });
    const choices = {
      coordinatorModel: "local/lead", specialistModel: "local/worker", roleModels: { voice: "local/voice" },
    };
    const catalog = ["local/lead", "local/worker", "local/voice"].map((key) => ({ key, available: true, local: true }));
    for (const mode of ["current", "prefer-local", "local-only"]) {
      const parsed = parseSquadManifest(withSetupRouting(raw, mode, undefined, choices));
      if (!parsed.ok) throw new Error(parsed.errors.join(", "));
      const manifest = parsed.manifest;
      expect(manifest.coordinator.model).toBe("local/lead");
      expect(manifest.ephemerals.find((entry) => entry.id === "new-crew-voice")?.model).toBe("local/voice");
      expect(manifest.ephemerals.find((entry) => entry.id === "new-crew-release")?.model).toBe("local/worker");
      expect(setupModelIssue(manifest, undefined, catalog, choices)).toBeUndefined();
      expect(setupModelIssue(manifest, undefined, catalog.slice(0, 2), choices)).toContain("not confirmed available");
      const remoteVoice = catalog.map((row) => ({ ...row, local: row.key !== "local/voice" }));
      expect(Boolean(setupModelIssue(manifest, undefined, remoteVoice, choices))).toBe(mode === "local-only");
    }
  });

  it("refuses unknown and invalid role choices, host changes and unconfirmed keys before writing", async () => {
    const registry = createSquadRegistry({ squadsDir: path.join(await tempRoot(), "squads") });
    const run = openclawCliRunner([]);
    const hostConfig = {
      agents: { entries: { existing: { workspace: "/srv/agent" } } },
      plugins: { entries: { clawsquads: { hooks: { allowConversationAccess: true } }, openshell: { enabled: true } } },
    };
    for (const args of [
      { roleModels: [] }, { roleModels: null }, { roleModels: { voice: 9 } }, { roleModels: { voice: " " } },
      { roleModels: { missing: "local/key" } }, { roleModels: { "studio-voice": "local/key" } },
      { coordinator: "existing", coordinatorModel: "local/key" }, { coordinator: "existing", roleModels: { lead: "local/key" } },
      { roleModels: { voice: "local/unconfirmed" } },
    ]) {
      const result = await createSquad({ registry, run, hostConfig }, { id: "studio", preset: "media-production", ...args });
      expect(result.ok).toBe(false);
      expect(registry.get("studio")).toBeUndefined();
    }
  });

  it("rejects a disabled OpenShell plugin before any CLI probe and skips the catalog for inherited models", async () => {
    const squadsDir = path.join(await tempRoot(), "squads");
    const registry = createSquadRegistry({ squadsDir });
    // Without a CLI entry, every attempted probe would produce a host-unreachable warning.
    const run = openclawCliRunner([]);
    const blocked = await createSquad({ registry, run, hostConfig: { plugins: { entries: { openshell: { enabled: false } } } } }, { id: "blocked", preset: "guarded-crew", backend: "openshell" });
    expect(blocked.ok).toBe(false);
    expect(blocked.findings.map((finding) => finding.code)).toContain("openshell-plugin-off");
    expect(blocked.findings.map((finding) => finding.code)).not.toContain("host-unreachable");
    expect(registry.get("blocked")).toBeUndefined();

    const hostConfig = {
      agents: { entries: { existing: { workspace: "/srv/agent" } } },
      plugins: { entries: { clawsquads: { hooks: { allowConversationAccess: true } }, openshell: { enabled: true } } },
    };
    const inherited = await createSquad({ registry, run, hostConfig }, { id: "inherited" });
    expect(inherited.ok).toBe(true);
    expect(inherited.findings.map((finding) => finding.code)).not.toContain("host-unreachable");
    const explicit = await createSquad({ registry, run, hostConfig }, { id: "selected", modelRouting: "local-only", localModel: "llama-cpp/tool" });
    expect(explicit.ok).toBe(false);
    expect(explicit.findings.map((finding) => finding.code)).toContain("local-routing");
    expect(explicit.findings).toContainEqual(expect.objectContaining({ code: "host-unreachable", message: expect.stringContaining("models list") }));
  });

  it("writes <squadsDir>/<id>/squad.json from the preset with the layout's directories and a name", async () => {
    const squadsDir = path.join(await tempRoot(), "squads");
    const registry = createSquadRegistry({ squadsDir });
    const result = await createSquad({ registry, run: host([]) }, { preset: "knowledge-lab", id: "lab", name: "The Lab" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.manifestPath).toBe(path.join(squadsDir, "lab", "squad.json"));
    expect(result.manifest.name).toBe("The Lab");
    expect(result.manifest.sandbox).toEqual({ enabled: false });
    expect(result.manifest.sharedDir).toBe(path.join(squadsDir, "lab", "shared"));
    expect(registry.get("lab")?.manifest?.coordinator.id).toBe("lab-lead");
  });

  it("defaults privateRoot to <squadsDir>/<id>/private even when agents.defaults.workspace is set; an explicit privateRoot still wins", async () => {
    const root = await tempRoot();
    const run: ClawCommandRunner = async (args) =>
      args[0] === "config" && args[1] === "get" && args[2] === "agents.defaults.workspace"
        ? { code: 0, stdout: JSON.stringify(path.join(root, "host-agents")), stderr: "" }
        : host([])(args);
    const registry = createSquadRegistry({ squadsDir: path.join(root, "squads") });
    const defaulted = await createSquad({ registry, run }, { id: "crew" });
    expect(defaulted.ok && defaulted.manifest.privateRoot).toBe(path.join(root, "squads", "crew", "private"));
    const explicit = await createSquad({ registry, run }, { id: "crew2", privateRoot: path.join(root, "p") });
    expect(explicit.ok && explicit.manifest.privateRoot).toBe(path.join(root, "p"));
  });

  it("keeps <squadsDir>/<id>/private when agents.defaults.workspace is unset", async () => {
    const root = await tempRoot();
    const registry = createSquadRegistry({ squadsDir: path.join(root, "squads") });
    const result = await createSquad({ registry, run: host([]) }, { id: "crew" });
    expect(result.ok && result.manifest.privateRoot).toBe(path.join(root, "squads", "crew", "private"));
  });

  it("defaults to Starter Squad and honours explicit directories", async () => {
    const root = await tempRoot();
    const registry = createSquadRegistry({ squadsDir: path.join(root, "squads") });
    const result = await createSquad({ registry, run: host([]) }, { id: "crew", sharedDir: path.join(root, "s"), privateRoot: path.join(root, "p") });
    expect(result.ok && result.manifest.privateRoot).toBe(path.join(root, "p"));
    expect(result.ok && result.manifest.sharedDir).toBe(path.join(root, "s"));
    expect(result.ok && result.manifest.coordinator).toMatchObject({ id: "crew-atlas", role: "coordinator" });
    expect(result.ok && result.manifest.specialists.map((member) => member.id)).toEqual(["crew-brick", "crew-hawk", "crew-scout"]);
    expect(result.ok && result.manifest.ephemerals).toEqual([]);
  });

  it("a preset with a coordinator the host has leads the squad with that agent and runs every step on it", async () => {
    const squadsDir = path.join(await tempRoot(), "squads");
    const registry = createSquadRegistry({ squadsDir });
    const result = await createSquad({ registry, run: host(["vale"]) }, { preset: "media-production", id: "studio", coordinator: "vale" });
    expect(result).toMatchObject({ ok: true });
    if (!result.ok) return;
    expect(result.manifest.coordinator).toMatchObject({ id: "vale", source: "host", role: "media lead" });
    const workflow = result.manifest.workflows?.find((w) => w.id === "short-form-production");
    expect(workflow?.steps.map((step) => [step.id, step.runner, step.ephemeral])).toEqual([
      ["brief", "vale", undefined],
      ["music", "vale", "studio-music"],
      ["visuals", "vale", "studio-visuals"],
      ["captions", "vale", "studio-captions"],
      ["edit-and-master", "vale", undefined],
      ["release-packet", "vale", "studio-release"],
    ]);
    expect(result.manifest.ephemerals.map((e) => e.id)).toEqual(["studio-music", "studio-voice", "studio-visuals", "studio-captions", "studio-release"]);
    expect(registry.get("studio")?.manifest?.coordinator.id).toBe("vale");
  });

  it("a preset with a coordinator the host does not have is refused and writes no manifest", async () => {
    const squadsDir = path.join(await tempRoot(), "squads");
    const registry = createSquadRegistry({ squadsDir });
    const result = await createSquad({ registry, run: host(["atlas"]) }, { preset: "media-production", id: "studio", coordinator: "vale" });
    expect(!result.ok && result.errors).toEqual(['host-member-missing coordinator.id: no host agent "vale" to attach']);
    await expect(fs.stat(path.join(squadsDir, "studio", "squad.json"))).rejects.toThrow(/ENOENT/);
  });

  it("creating the Starter Squad saves its plan-build-review workflow to squad.json", async () => {
    const squadsDir = path.join(await tempRoot(), "squads");
    const registry = createSquadRegistry({ squadsDir });
    const result = await createSquad({ registry, run: host([]) }, { preset: "starter-squad", id: "demo" });
    expect(result.ok).toBe(true);
    const saved = JSON.parse(await fs.readFile(path.join(squadsDir, "demo", "squad.json"), "utf8")) as { workflows: { id: string; steps: { runner: string }[] }[] };
    expect(saved.workflows.map((workflow) => workflow.id)).toEqual(["plan-build-review"]);
    expect(saved.workflows[0]!.steps.map((step) => step.runner)).toEqual(["demo-atlas", "demo-scout", "demo-brick", "demo-hawk", "demo-atlas"]);
    expect(registry.get("demo")?.manifest?.workflows?.[0]?.id).toBe("plan-build-review");
  });

  it("hybrid preset creation fails closed on roster lookup error and promotes coordinator: true", async () => {
    const squadsDir = path.join(await tempRoot(), "squads");
    const registry = createSquadRegistry({ squadsDir });
    const failingRoster: ClawCommandRunner = async (args) => args[0] === "agents"
      ? { code: 1, stdout: "", stderr: "agents unavailable" }
      : host([])(args);
    const failed = await createSquad(
      { registry, run: failingRoster },
      { preset: "starter-squad", id: "hybrid-fail", members: [{ id: "atlas", coordinator: true }] },
    );
    expect(failed.ok).toBe(false);
    expect(!failed.ok && failed.errors.join(" ")).toMatch(/Cannot verify the OpenClaw agents to attach/);

    const promoted = await createSquad(
      { registry, run: twoHostAgents },
      { preset: "starter-squad", id: "hybrid-ok", members: [{ id: "atlas", coordinator: true }] },
    );
    expect(promoted.ok).toBe(true);
    if (!promoted.ok) return;
    expect(promoted.manifest.coordinator.id).toBe("atlas");
    expect(promoted.manifest.coordinator.source).toBe("host");
    expect(promoted.manifest.specialists.some((s) => s.id === "atlas")).toBe(false);
    expect(promoted.manifest.workflows?.[0]?.steps[0]?.runner).toBe("atlas");
  });

  it("keeps an explicit specialist in the vacated preset slot without requiring a host roster", async () => {
    const registry = createSquadRegistry({ squadsDir: path.join(await tempRoot(), "squads") });
    const preset = await loadPreset("starter-squad");
    const id = "managed-team";
    const specialist = `${id}-${preset.coordinator.id}`;
    const run: ClawCommandRunner = async (args) => args[0] === "agents"
      ? { code: 1, stdout: "", stderr: "agents unavailable" }
      : host([])(args);
    const result = await createSquad({ registry, run }, {
      id, preset: "starter-squad", members: [
        { id: specialist, source: "agent" },
        { id: "new-lead", source: "agent", coordinator: true },
      ],
    });
    expect(result).toMatchObject({ ok: true, manifest: {
      coordinator: { id: "new-lead", source: "agent" },
      specialists: expect.arrayContaining([expect.objectContaining({ id: specialist, source: "agent" })]),
      workflows: [expect.objectContaining({ steps: expect.arrayContaining([expect.objectContaining({ runner: "new-lead" })]) })],
    } });
  });

  it("refuses a bad id, a taken id, a taken member, and a doctor error, writing nothing", async () => {
    const squadsDir = path.join(await tempRoot(), "squads");
    const registry = createSquadRegistry({ squadsDir });
    const bad = await createSquad({ registry, run: host([]) }, { id: "Not Kebab" });
    expect(bad.ok).toBe(false);
    expect(!bad.ok && bad.errors.join(" ")).toMatch(/lower-kebab/);
    expect(await createSquad({ registry, run: host([]) }, { id: "lab" })).toMatchObject({ ok: true });
    const taken = await createSquad({ registry, run: host([]) }, { id: "lab" });
    expect(!taken.ok && taken.errors.join(" ")).toMatch(/already exists/);
    const collision = await createSquad({ registry, run: host(["lab3-librarian"]) }, { id: "lab3", preset: "knowledge-lab" });
    expect(!collision.ok && collision.findings.map((f) => f.code)).toContain("id-collision");
    await expect(fs.stat(path.join(squadsDir, "lab3"))).rejects.toThrow();
  });
});

/** Two roster agents with a workspace and a roster identity, so `identity-missing` is satisfied
 * without any manifest-level identity, and `deriveDomain` has something real to kebab. */
const twoHostAgents: ClawCommandRunner = async (args) => {
  if (args[0] === "agents") {
    return {
      code: 0,
      stdout: JSON.stringify([
        { id: "atlas", workspace: "/srv/teams/marketing/workspace-marketing", identityName: "Atlas" },
        { id: "vale", workspace: "/srv/teams/support-desk", identityEmoji: "🧭" },
      ]),
      stderr: "",
    };
  }
  if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [{ key: "acme/one", available: true }] }), stderr: "" };
  if (args[0] === "config" && args[1] === "get" && args[2] === "agents.entries") return { code: 0, stdout: "{}", stderr: "" };
  if (args[0] === "config" && args[1] === "get" && args[2] === "plugins.entries.clawsquads.hooks") return { code: 0, stdout: '{"allowConversationAccess":true}', stderr: "" };
  return { code: 1, stdout: "", stderr: "unexpected" };
};

describe("createSquad: members path (host roster, no preset)", () => {
  it.each(["prefer-local", "local-only"] as const)("keeps compatible attached agents' models in %s mode", async (modelRouting) => {
    const registry = createSquadRegistry({ squadsDir: path.join(await tempRoot(), "squads") });
    const key = "llama-cpp/tool";
    const model = { primary: key, fallbacks: [] };
    const hostConfig = { agents: { entries: { atlas: {
      workspace: "/srv/atlas", model, utilityModel: model, subagents: { model }, modelPolicy: { allow: [key] },
    } } } };
    const run: ClawCommandRunner = (args) => args[0] === "models"
      ? Promise.resolve({ code: 0, stdout: JSON.stringify({ models: [{ key, local: true, available: true }] }), stderr: "" })
      : twoHostAgents(args);
    const result = await createSquad({ registry, run, hostConfig }, { id: "attached", modelRouting, members: [{ id: "atlas" }] });
    expect(result).toMatchObject({ ok: true, manifest: { modelRouting, coordinator: { id: "atlas", source: "host" } } });
    if (result.ok) expect(result.manifest.coordinator.model).toBeUndefined();
  });

  it("preserves host roles and defaults to host runtime for future managed members", async () => {
    const squadsDir = path.join(await tempRoot(), "squads");
    const registry = createSquadRegistry({ squadsDir });
    const result = await createSquad(
      { registry, run: twoHostAgents },
      { id: "roster-squad", members: [{ id: "atlas", coordinator: true }, { id: "vale" }] },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The one finding an all-host squad earns: the plugin does not own a host agent's subagent
    // policy, so the coordinator's allowlist is reported rather than written.
    expect(result.findings.map((f) => f.code)).toEqual(["coordinator-undelegated"]);
    expect(result.manifest.coordinator).toEqual({ id: "atlas", source: "host", role: "planner" });
    expect(result.manifest.specialists).toEqual([{ id: "vale", source: "host", role: "member", domain: "support-desk" }]);
    expect(result.manifest.sandbox).toEqual({ enabled: false });
    expect(result.manifest.ui).toBeUndefined();
    expect(result.manifest.sharedDir).toBe(path.join(squadsDir, "roster-squad", "shared"));
    expect(result.manifest.privateRoot).toBe(path.join(squadsDir, "roster-squad", "private"));
    expect(registry.get("roster-squad")?.manifest?.coordinator.id).toBe("atlas");
    // No apply step runs for host agents, so CREATE makes the shared folder itself.
    expect((await fs.stat(path.join(squadsDir, "roster-squad", "shared"))).isDirectory()).toBe(true);
  });

  it("requires OpenShell only once a managed member or backing joins an attached roster", async () => {
    const registry = createSquadRegistry({ squadsDir: path.join(await tempRoot(), "squads") });
    const run = openclawCliRunner([]);
    const hostConfig = {
      agents: { entries: {
        atlas: { workspace: "/srv/atlas", sandbox: { mode: "off" } },
        vale: { workspace: "/srv/vale", sandbox: { mode: "all", backend: "docker", docker: { image: "custom:1" } } },
      } },
      plugins: { entries: { openshell: { enabled: false } } },
    };
    const result = await createSquad({ registry, run, hostConfig }, {
      id: "adopted", backend: "openshell", members: [{ id: "atlas" }, { id: "vale" }],
    });
    if (!result.ok) throw new Error(result.errors.join("; "));
    const saved = registry.get("adopted")!.manifest!;
    const initial = resolveProvisioning(saved, buildSquadPlan(saved), hostConfig);
    expect(initial.baseline).toBeUndefined();
    expect(initial.patch.agents.entries.atlas?.sandbox).toBeUndefined();
    expect(initial.patch.agents.entries.vale?.sandbox).toBeUndefined();
    const runtimeOnly = applyManifestEdit(saved, {
      ...saved,
      ephemerals: [{ id: "notes", purpose: "Read notes", tools: { allow: ["read"] } }],
    }, ["atlas", "vale"]);
    if (!runtimeOnly.ok) throw new Error(runtimeOnly.errors.join("; "));
    expect(resolveProvisioning(runtimeOnly.manifest, buildSquadPlan(runtimeOnly.manifest), hostConfig).baseline).toBeUndefined();
    for (const addition of [
      { specialists: [...saved.specialists, { id: "builder", source: "agent", domain: "build" }] },
      { ephemerals: [{ id: "notes", purpose: "Read notes", isolation: "backing" as const, tools: { allow: ["read"] } }] },
    ]) {
      const edited = applyManifestEdit(saved, { ...saved, ...addition }, ["atlas", "vale"]);
      if (!edited.ok) throw new Error(edited.errors.join("; "));
      const planned = resolveProvisioning(edited.manifest, buildSquadPlan(edited.manifest), hostConfig);
      expect(planned.baseline).toBeDefined();
      expect(planned.patch.agents.entries.atlas?.sandbox).toBeUndefined();
      expect(planned.patch.agents.entries.vale?.sandbox).toBeUndefined();
      if (addition.specialists) {
        expect(planned.patch.agents.entries.builder?.sandbox).toEqual({
          mode: "all", scope: "session", workspaceAccess: "rw", backend: "openshell",
        });
      }
      await expect(checkProvisioning(planned, run, registry)).rejects.toThrow("OpenShell plugin is not enabled");
    }
  });

  it.each(["docker", "off"])("retains explicit %s for future managed members", async (backend) => {
    const registry = createSquadRegistry({ squadsDir: path.join(await tempRoot(), "squads") });
    const result = await createSquad({ registry, run: twoHostAgents }, {
      id: "adopted", backend, members: [{ id: "atlas" }],
    });
    if (!result.ok) throw new Error(result.errors.join("; "));
    const saved = registry.get("adopted")!.manifest!;
    const edited = applyManifestEdit(saved, { ...saved, specialists: [{ id: "builder", source: "agent" }] }, ["atlas"]);
    if (!edited.ok) throw new Error(edited.errors.join("; "));
    const plan = resolveProvisioning(edited.manifest, buildSquadPlan(edited.manifest), {});
    expect(plan.baseline).toBeUndefined();
    expect(plan.patch.agents.entries.builder?.sandbox).toMatchObject(
      backend === "off" ? { mode: "off" } : { mode: "all", scope: "session", backend: "docker" },
    );
  });

  it("defaults the coordinator to the first entry when no entry sets coordinator: true", async () => {
    const squadsDir = path.join(await tempRoot(), "squads");
    const registry = createSquadRegistry({ squadsDir });
    const result = await createSquad(
      { registry, run: twoHostAgents },
      { id: "roster-default-coordinator", members: [{ id: "vale" }, { id: "atlas" }] },
    );
    expect(result.ok).toBe(true);
    expect(result.ok && result.manifest.coordinator.id).toBe("vale");
    expect(result.ok && result.manifest.specialists.map((l) => l.id)).toEqual(["atlas"]);
  });

  it("a domain collision between two specialists falls back to the second specialist's agent id", async () => {
    const squadsDir = path.join(await tempRoot(), "squads");
    const registry = createSquadRegistry({ squadsDir });
    const sameDomainAgents: ClawCommandRunner = async (args) => {
      if (args[0] === "agents") {
        return {
          code: 0,
          stdout: JSON.stringify([
            { id: "atlas", workspace: "/teams/marketing", identityEmoji: "🧭" },
            { id: "vale", workspace: "/teams/marketing", identityEmoji: "🔨" },
            { id: "rue", workspace: "/teams/marketing", identityEmoji: "🔍" },
          ]),
          stderr: "",
        };
      }
      if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [] }), stderr: "" };
      if (args[0] === "config" && args[1] === "get" && args[2] === "agents.entries") return { code: 0, stdout: "{}", stderr: "" };
      if (args[0] === "config" && args[1] === "get" && args[2] === "plugins.entries.clawsquads.hooks") return { code: 0, stdout: '{"allowConversationAccess":true}', stderr: "" };
      return { code: 1, stdout: "", stderr: "unexpected" };
    };
    const result = await createSquad(
      { registry, run: sameDomainAgents },
      { id: "collision-squad", members: [{ id: "atlas", coordinator: true }, { id: "vale" }, { id: "rue" }] },
    );
    expect(result.ok).toBe(true);
    expect(result.ok && result.manifest.specialists).toEqual([
      { id: "vale", source: "host", role: "strategist", domain: "marketing" },
      { id: "rue", source: "host", role: "strategist", domain: "rue" },
    ]);
  });

  it("refuses an unknown member id, naming host-member-missing, writing nothing", async () => {
    const squadsDir = path.join(await tempRoot(), "squads");
    const registry = createSquadRegistry({ squadsDir });
    const result = await createSquad(
      { registry, run: twoHostAgents },
      { id: "roster-unknown", members: [{ id: "atlas", coordinator: true }, { id: "ghost" }] },
    );
    expect(result.ok).toBe(false);
    expect(!result.ok && result.findings.map((f) => f.code)).toContain("host-member-missing");
    await expect(fs.stat(path.join(squadsDir, "roster-unknown"))).rejects.toThrow();
  });

  it("refuses an empty members array", async () => {
    const squadsDir = path.join(await tempRoot(), "squads");
    const registry = createSquadRegistry({ squadsDir });
    const result = await createSquad({ registry, run: twoHostAgents }, { id: "roster-empty", members: [] });
    expect(result.ok).toBe(false);
    expect(!result.ok && result.errors.join(" ")).toMatch(/at least one member/);
  });

  it("refuses more than one member flagged coordinator: true", async () => {
    const squadsDir = path.join(await tempRoot(), "squads");
    const registry = createSquadRegistry({ squadsDir });
    const result = await createSquad(
      { registry, run: twoHostAgents },
      { id: "roster-two-leaders", members: [{ id: "atlas", coordinator: true }, { id: "vale", coordinator: true }] },
    );
    expect(result.ok).toBe(false);
    expect(!result.ok && result.errors.join(" ")).toMatch(/one entry may set coordinator/);
  });

  it("refuses a duplicate member id", async () => {
    const squadsDir = path.join(await tempRoot(), "squads");
    const registry = createSquadRegistry({ squadsDir });
    const result = await createSquad(
      { registry, run: twoHostAgents },
      { id: "roster-dupe", members: [{ id: "atlas", coordinator: true }, { id: "atlas" }] },
    );
    expect(result.ok).toBe(false);
    expect(!result.ok && result.errors.join(" ")).toMatch(/duplicate member id/);
  });

  it("combines a preset with host members when both are present", async () => {
    const squadsDir = path.join(await tempRoot(), "squads");
    const registry = createSquadRegistry({ squadsDir });
    const result = await createSquad(
      { registry, run: twoHostAgents },
      { id: "preset-wins", preset: "knowledge-lab", members: [{ id: "atlas" }] },
    );
    expect(result.ok).toBe(true);
    expect(result.ok && result.manifest.coordinator.source).toBe("agent");
    expect(result.ok && result.manifest.specialists.some((s) => s.id === "atlas" && s.source === "host")).toBe(true);
  });
});

describe("createSquad: two requests for the same id", () => {
  it("creates the squad once and refuses the other, keeping the manifest of the one that won", async () => {
    const squadsDir = path.join(await tempRoot(), "squads");
    const registry = createSquadRegistry({ squadsDir });
    const [first, second] = await Promise.all([
      createSquad({ registry, run: host([]) }, { id: "crew", name: "First" }),
      createSquad({ registry, run: host([]) }, { id: "crew", name: "Second" }),
    ]);
    const made = [first, second].filter((result) => result.ok);
    const refused = [first, second].filter((result) => !result.ok);
    expect(made).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(!refused[0]!.ok && refused[0]!.errors[0]).toContain("already exists");
    const saved = JSON.parse(await fs.readFile(path.join(squadsDir, "crew", "squad.json"), "utf8")) as { name: string };
    expect(made[0]!.ok && made[0]!.manifest.name).toBe(saved.name);
  });
});
