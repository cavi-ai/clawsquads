import { describe, expect, it } from "vitest";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { instantiatePreset } from "../../src/templates/presets.js";
import { privateStudio } from "../helpers/private-studio.js";
import { applyBackingConfig } from "../../src/profiles/ephemeral/ephemeral-backing.js";
import { applyMemberConfigPatch, type ConfigAgentEntry } from "../../src/squad/squad-config-patch.js";
import { buildSquadPlan } from "../../src/squad/lifecycle/squad-plan.js";
import { enforceLocalRoutes } from "../../src/squad/routing/model-routing.js";
import { resolveProvisioning, resolveSquadPolicy } from "../../src/squad/lifecycle/squad-provisioning.js";
import { squadReadiness } from "../../src/squad/health/squad-readiness.js";

async function studio() {
  const raw = instantiatePreset(await privateStudio(), {
    squadId: "studio", sharedDir: "/srv/studio/shared", privateRoot: "/srv/studio/private",
  });
  const parsed = parseSquadManifest(raw);
  if (!parsed.ok) throw new Error(parsed.errors.join(", "));
  const manifest = parsed.manifest;
  manifest.modelRouting = "prefer-local";
  manifest.specialists[0]!.model = "local/audio";
  const entries: Record<string, ConfigAgentEntry> = {};
  const config = {
    agents: { entries, defaults: { model: "local/base", sandbox: { backend: "openshell" } } },
    plugins: { entries: { openshell: { enabled: true } } },
  };
  const plan = resolveProvisioning(manifest, buildSquadPlan(manifest), config);
  const compare = () => squadReadiness(resolveSquadPolicy(manifest, config));
  function apply() {
    for (const backing of plan.backings) entries[backing.agentId] = { workspace: backing.workspace };
    applyBackingConfig(config, plan.backings, { sandbox: manifest.sandbox, hostDefaultBackend: plan.defaultBackend });
    applyMemberConfigPatch(config, plan.patch);
  }
  return { manifest, plan, compare, entries, config, apply };
}

describe("squad readiness", () => {
  it("initializes the model once and leaves OpenClaw selections and fallbacks intact on reapply", async () => {
    const { manifest, config, entries, plan, apply } = await studio();
    const id = "studio-audio";
    expect(plan.patch.agents.entries[id]?.model).toBe("local/audio");
    apply();
    expect(entries[id]?.model).toBe("local/audio");
    for (const model of ["provider/changed", { primary: "provider/new", fallbacks: ["provider/backup"] }, undefined]) {
      entries[id]!.model = structuredClone(model);
      const again = resolveProvisioning(manifest, buildSquadPlan(manifest), config);
      expect(again.patch.agents.entries[id]).not.toHaveProperty("model");
      applyMemberConfigPatch(config, again.patch);
      expect(entries[id]!.model).toEqual(model);
    }
  });

  it("keeps a primary chosen after the plan was built", async () => {
    const { entries, apply } = await studio();
    entries["studio-audio"] = { model: "provider/new" };
    apply();
    expect(entries["studio-audio"]!.model).toBe("provider/new");
  });

  it("uses the same planned grants in setup and the live panel, with private profiles on their own rows", async () => {
    const { plan, compare, apply, config } = await studio();
    const before = structuredClone(config);
    const preview = squadReadiness(plan);
    expect(preview).toEqual(compare());
    expect(config).toEqual(before);
    expect(preview.rows.map(row => row.state)).toEqual(Array(7).fill("Pending"));
    expect(preview.rows[1]!.cells.map(cell => cell.planned)).toEqual([
      "local/audio", "OpenShell · session", "Team index", expect.stringMatching(/^\+\d+ grants$/), "studio-mixer, studio-sound-notes",
    ]);
    expect(preview.rows[5]!.cells[2].planned).toBe("Private notes");
    expect(preview.rows[5]!.cells[3].details).toEqual(["read", "write", "memory_search", "memory_get"]);
    apply();
    const after = compare();
    expect(after.rows.map(row => row.state)).toEqual(Array(7).fill("Matches"));
    expect(after.rows.map(row => row.cells)).toEqual(preview.rows.map(row => row.cells));
    expect(JSON.stringify(after)).not.toContain("/srv/");
  });

  it("distinguishes role and child routes, an unsafe sandbox, missing grants and a widened delegation list", async () => {
    const { compare, entries, apply } = await studio();
    apply();
    const audio = entries["studio-audio"]!;
    audio.model = "remote/other";
    audio.sandbox!.scope = "agent";
    audio.memory!.search!.extraPaths = [];
    audio.tools!.sandbox!.tools!.deny = ["squad_assign"];
    audio.subagents!.allowAgents = ["*"];
    entries["studio-mixer"]!.subagents!.model = "remote/child";
    const rows = compare().rows;
    expect(rows[1]!.state).toBe("Review");
    expect(rows[1]!.cells.map(cell => cell.issue)).toEqual([
      "Now remote/other", "Now OpenShell · agent", "Folder missing", "Sandbox · Denied squad_assign", "Now *",
    ]);
    expect(rows[2]!.cells[0].issue).toBe("Spawn remote/child");
  });

  it("never treats a missing snapshot, a wrong owner workspace or an unsafe search policy as verified", async () => {
    const { manifest, entries, plan, compare, apply } = await studio();
    expect(squadReadiness(resolveSquadPolicy(manifest, undefined)).rows.every(row => row.state === "Unknown")).toBe(true);
    apply();
    entries[plan.backings[0]!.agentId]!.workspace = "/srv/wrong-owner";
    entries[plan.backings[1]!.agentId]!.memory!.search!.extraPaths = ["/srv/other-index"];
    const result = compare();
    expect(result.rows[5]!.cells[2].issue).toBe("Wrong workspace");
    expect(result.rows[6]!.cells[2].issue).toContain("extraPaths");
    expect(JSON.stringify(result)).not.toContain("/srv/");
  });

  it("evaluates local-only routing against the writer's policy, including backing and utility settings", async () => {
    const { manifest, entries, config, compare, apply, plan } = await studio();
    manifest.modelRouting = "local-only";
    for (const member of [manifest.coordinator, ...manifest.specialists, ...manifest.ephemerals]) member.model = "local/studio";
    Object.assign(config.agents.defaults, { subagents: { model: "cloud/default" } });
    expect(compare().rows.every(row => row.state === "Pending")).toBe(true);
    apply();
    enforceLocalRoutes(config, manifest);
    expect(compare().rows.every(row => row.state === "Matches")).toBe(true);
    entries[plan.backings[0]!.agentId]!.utilityModel = "cloud/utility";
    entries["studio-editor"]!.model = { primary: "local/studio", fallbacks: ["cloud/default"] };
    const rows = compare().rows;
    expect(rows.filter(row => row.state === "Review").map(row => row.id)).toEqual(["studio-editor", "studio-sound-notes"]);
  });

  it("keeps host isolation and distinguishes shared profiles without an independent agent", async () => {
    const { manifest, entries, compare, apply } = await studio();
    apply();
    manifest.coordinator.source = "host";
    entries["studio-producer"]!.sandbox!.mode = "off";
    entries["studio-producer"]!.subagents!.allowAgents = [];
    manifest.ephemerals.push({ id: "quick-check", purpose: "Review a brief" });
    manifest.ephemerals.push({ id: "edit-check", purpose: "Review a cut", domain: "edit" });
    const { rows } = compare();
    expect(rows[0]!.cells[1]).toMatchObject({ planned: "Off" });
    expect(rows[0]!.cells[4].issue).toContain("studio-video");
    expect(rows.at(-2)).toMatchObject({ id: "quick-check", state: "Caller" });
    expect(rows.at(-2)!.cells[0].planned).toBe("Varies by caller");
    expect(rows.at(-1)!.cells[0].planned).toBe("local/base");
  });
});
