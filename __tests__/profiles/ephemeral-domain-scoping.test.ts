import { describe, expect, it } from "vitest";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { applyBackingConfig, backingIdsForMember, listEphemeralBackings } from "../../src/profiles/ephemeral/ephemeral-backing.js";
import { profilesForCaller } from "../../src/profiles/ephemeral/ephemeral-profile.js";
import { backingOwnerIssue, decideSpawn } from "../../src/profiles/ephemeral/ephemeral-spawn-hook.js";
import { buildMemberConfigPatch } from "../../src/squad/squad-config-patch.js";
import { buildSquadPlan } from "../../src/squad/lifecycle/squad-plan.js";
import { validateWorkflowProposal } from "../../src/workflow/workflow-proposals.js";

function buildManifest() {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "studio",
    sharedDir: "/srv/studio/shared",
    privateRoot: "/srv/studio/private",
    coordinator: { id: "lead", role: "director" },
    specialists: [
      { id: "audio-dir", role: "audio director", domain: "audio" },
      { id: "visual-dir", role: "visual director", domain: "visuals" },
      { id: "generalist", role: "helper" },
    ],
    ephemerals: [
      { id: "mixer", purpose: "Mix stems", domain: "audio", isolation: "backing", tools: { allow: ["read"] } },
      { id: "colorist", purpose: "Grade frames", domain: "visuals", isolation: "backing", tools: { allow: ["read"] } },
      { id: "helper", purpose: "Shared utility", isolation: "backing", tools: { allow: ["read"] } },
      { id: "owned-audio", purpose: "Private audio lane", domain: "audio", owner: "audio-dir", isolation: "backing", tools: { allow: ["read"] } },
    ],
    sandbox: { enabled: true, backend: "openshell" },
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

describe("ephemeral domain scoping", () => {
  it("keeps domain optional and omits it when absent", () => {
    const manifest = buildManifest();
    expect(manifest.ephemerals.find((e) => e.id === "mixer")?.domain).toBe("audio");
    expect(manifest.ephemerals.find((e) => e.id === "helper")?.domain).toBeUndefined();
    expect("domain" in manifest.ephemerals.find((e) => e.id === "helper")!).toBe(false);
  });

  it("scopes subagents.allowAgents by owner and domain in config patches", () => {
    const manifest = buildManifest();
    const backings = listEphemeralBackings(manifest);
    expect(backingIdsForMember(backings, { agentId: "lead", tier: "coordinator" })).toEqual([
      "studio-eph-colorist",
      "studio-eph-helper",
      "studio-eph-mixer",
    ]);
    expect(backingIdsForMember(backings, { agentId: "audio-dir", tier: "specialist", domain: "audio" })).toEqual([
      "studio-eph-helper",
      "studio-eph-mixer",
      "studio-eph-owned-audio",
    ]);
    expect(backingIdsForMember(backings, { agentId: "visual-dir", tier: "specialist", domain: "visuals" })).toEqual([
      "studio-eph-colorist",
      "studio-eph-helper",
    ]);
    expect(backingIdsForMember(backings, { agentId: "generalist", tier: "specialist" })).toEqual([
      "studio-eph-helper",
    ]);

    const actions = buildSquadPlan(manifest).actions.filter((a) => a.kind === "agent" || a.kind === "template" || a.kind === "attach");
    const patch = buildMemberConfigPatch(actions, { backings });
    expect(patch.agents.entries["audio-dir"]?.subagents?.allowAgents).toEqual([
      "studio-eph-helper",
      "studio-eph-mixer",
      "studio-eph-owned-audio",
    ]);
    expect(patch.agents.entries["visual-dir"]?.subagents?.allowAgents).toEqual([
      "studio-eph-colorist",
      "studio-eph-helper",
    ]);
    expect(patch.agents.entries["generalist"]?.subagents?.allowAgents).toEqual(["studio-eph-helper"]);
  });

  it("allows matching domain and unscoped spawns, and blocks cross-domain specialist spawns", () => {
    const manifest = buildManifest();
    expect(decideSpawn(manifest, { label: "eph:mixer", task: "Mix" }, "lead").kind).toBe("apply");
    expect(decideSpawn(manifest, { label: "eph:mixer", task: "Mix" }, "audio-dir").kind).toBe("apply");
    expect(decideSpawn(manifest, { label: "eph:helper", task: "Help" }, "audio-dir").kind).toBe("apply");
    expect(decideSpawn(manifest, { label: "eph:helper", task: "Help" }, "generalist").kind).toBe("apply");

    const cross = decideSpawn(manifest, { label: "eph:mixer", task: "Mix" }, "visual-dir");
    expect(cross.kind).toBe("block");
    if (cross.kind === "block") expect(cross.reason).toContain("domain");

    const unscoped = decideSpawn(manifest, { label: "eph:colorist", task: "Grade" }, "generalist");
    expect(unscoped.kind).toBe("block");
    if (unscoped.kind === "block") expect(unscoped.reason).toContain("visuals");
  });

  it("applies the same domain restriction to direct backing targets, the roster, and workflows", () => {
    const manifest = buildManifest();
    expect(backingOwnerIssue([manifest], "studio-eph-mixer", "visual-dir")).toContain("audio domain");
    expect(backingOwnerIssue([manifest], "studio-eph-mixer", "external")).toContain("audio domain");
    expect(backingOwnerIssue([manifest], "studio-eph-mixer", "audio-dir")).toContain("workspace");
    const mixer = listEphemeralBackings(manifest).find(({ ephemeralId }) => ephemeralId === "mixer")!;
    const cfg = { agents: { entries: { [mixer.agentId]: { workspace: mixer.workspace } } } };
    applyBackingConfig(cfg, [mixer], { sandbox: manifest.sandbox });
    expect(backingOwnerIssue([manifest], "studio-eph-mixer", "audio-dir", cfg)).toBeUndefined();
    expect(decideSpawn(manifest, { label: "eph:mixer" }, "external").kind).toBe("block");
    expect(profilesForCaller(manifest, "visual-dir").map(({ id }) => id)).toEqual(["colorist", "helper"]);

    const workflow = { id: "mix", name: "Mix", steps: [{ id: "mix", title: "Mix", runner: "visual-dir", ephemeral: "mixer" }] };
    expect(validateWorkflowProposal(manifest, workflow)).toMatchObject({ ok: false, errors: [expect.stringContaining("audio domain")] });
    expect(parseSquadManifest({ ...manifest, workflows: [workflow] })).toMatchObject({ ok: false, errors: [expect.stringContaining("audio domain")] });
    const ephemerals = manifest.ephemerals.map((profile) => profile.id === "owned-audio" ? { ...profile, domain: "visuals" } : profile);
    expect(parseSquadManifest({ ...manifest, ephemerals })).toMatchObject({ ok: false, errors: [expect.stringContaining("profile's owner")] });
  });
});
