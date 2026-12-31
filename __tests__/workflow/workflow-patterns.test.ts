import { describe, expect, it } from "vitest";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { computeWaves } from "../../src/squad/squad-workflow.js";
import { openShellHandoffIssues } from "../../src/workflow/artifacts.js";
import { bindRoleSlots, recommendWorkflowPatterns, renderWorkflowMermaid } from "../../src/workflow/workflow-patterns.js";

function fullSquad(): SquadManifest {
  const r = parseSquadManifest({
    schemaVersion: 1,
    id: "full-crew",
    sharedDir: "/srv/full/shared",
    privateRoot: "/srv/full/private",
    coordinator: { id: "atlas", role: "coordinator" },
    specialists: [
      { id: "brick", role: "builder", domain: "delivery" },
      { id: "hawk", role: "reviewer", domain: "review" },
      { id: "scout", role: "researcher", domain: "research" },
      { id: "sage", role: "librarian", domain: "library" },
    ],
  });
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.manifest;
}

describe("recommendWorkflowPatterns", () => {
  it("supplies every OpenShell input from a direct parent", () => {
    const squad = { ...fullSquad(), sandbox: { enabled: true, backend: "openshell" as const } };
    const errors = recommendWorkflowPatterns(squad).flatMap(({ workflow }) =>
      openShellHandoffIssues(squad, workflow).map(({ message }) => workflow.id + " " + message));
    expect(errors).toEqual([]);
  });

  it("keeps reviews automatic in every recommended workflow", () => {
    const patterns = recommendWorkflowPatterns(fullSquad());
    expect(patterns.flatMap(({ workflow }) => workflow.steps.filter(step => step.approval))).toEqual([]);
    for (const { workflow } of patterns) {
      const parents = new Set(workflow.steps.flatMap(step => step.needs ?? []));
      expect(workflow.steps.filter(step => !parents.has(step.id) && !step.check), workflow.id).toEqual([]);
    }
  });

  it("recommends clip-ingest-synthesize and creative/delivery patterns bound to real members", () => {
    const recs = recommendWorkflowPatterns(fullSquad());
    const ids = recs.map((r) => r.patternId);
    expect(ids).toContain("clip-ingest-synthesize");
    expect(ids).toContain("plan-build-review");
    expect(ids).toContain("mcp-creative-pipeline");
    expect(ids).toContain("multimodal-media-production");

    const media = recs.find((r) => r.patternId === "multimodal-media-production")!;
    expect(media.score).toBe(100);
    expect(media.workflow.steps.find((s) => s.id === "brief")?.outputs).toEqual(["/srv/full/shared/media/brief.json"]);
    expect(media.workflow.steps.find((s) => s.id === "review-master")?.check).toBeTruthy();
    const waves = computeWaves(media.workflow.steps);
    const wave3 = waves.find((wave) => wave.includes("assemble-master"));
    expect(wave3).toEqual(expect.arrayContaining(["assemble-master", "meme-cutdowns"]));
    expect(media.workflow.steps.find((s) => s.id === "technical-qa")?.needs).toEqual([
      "brief",
      "assemble-master",
      "meme-cutdowns",
    ]);
    expect(media.workflow.steps.find((s) => s.id === "review-master")?.needs).toEqual(["brief", "assemble-master", "meme-cutdowns", "technical-qa"]);
    expect(media.workflow.steps.find((s) => s.id === "release-pack")?.needs).toEqual(["assemble-master", "meme-cutdowns", "review-master"]);

    const clip = recs.find((r) => r.patternId === "clip-ingest-synthesize")!;
    expect(clip.score).toBe(100);
    expect(clip.workflow.steps.find((s) => s.id === "ingest")?.runner).toBe("sage");
    expect(clip.workflow.steps.find((s) => s.id === "cross-check")?.runner).toBe("scout");
    expect(clip.workflow.steps.find((s) => s.id === "synthesize")?.runner).toBe("atlas");
  });

  it("omits librarian-required patterns when squad has no librarian", () => {
    const r = parseSquadManifest({
      schemaVersion: 1,
      id: "tiny",
      sharedDir: "/srv/tiny/shared",
      privateRoot: "/srv/tiny/private",
      coordinator: { id: "lead", role: "coordinator" },
      specialists: [{ id: "dev", role: "builder", domain: "delivery" }],
    });
    if (!r.ok) throw new Error(r.errors.join("; "));
    const ids = recommendWorkflowPatterns(r.manifest).map((rec) => rec.patternId);
    expect(ids).not.toContain("clip-ingest-synthesize");
  });

  it("uses the configured shared folder for artifact paths", () => {
    const manifest = { ...fullSquad(), sharedMount: "/team", sandbox: { enabled: true } };
    const briefPath = (squad: SquadManifest) => recommendWorkflowPatterns(squad)
      .find((candidate) => candidate.patternId === "multimodal-media-production")?.workflow.steps[0]?.outputs?.[0];
    expect(briefPath(manifest)).toBe("/team/media/brief.json");
    expect(briefPath({ ...manifest, sandbox: { enabled: false } })).toBe("/srv/full/shared/media/brief.json");
  });
});

describe("renderWorkflowMermaid", () => {
  it("renders approval steps as diamond gates connected ahead of the step", () => {
    const recs = recommendWorkflowPatterns(fullSquad());
    const pbr = recs.find((r) => r.patternId === "plan-build-review")!;
    pbr.workflow.steps.find(step => step.id === "sign-off")!.approval = { prompt: "Approve final sign-off and publish?" };
    const mermaid = renderWorkflowMermaid(pbr.workflow);
    expect(mermaid).toContain("flowchart LR");
    expect(mermaid).toContain('approve_sign-off{"Approve final sign-off and publish?"}');
    expect(mermaid).toContain("review --> approve_sign-off");
    expect(mermaid).toContain("approve_sign-off --> sign-off");
  });
});

describe("bindRoleSlots", () => {
  it("fills a slot no role text names from a member's skill, a member with no slot yet first", () => {
    const r = parseSquadManifest({
      schemaVersion: 1,
      id: "duo",
      sharedDir: "/srv/duo/shared",
      privateRoot: "/srv/duo/private",
      coordinator: { id: "atlas" },
      specialists: [
        { id: "brick", role: "builder" },
        { id: "quill", role: "writer" },
      ],
    });
    if (!r.ok) throw new Error(r.errors.join("; "));
    expect(bindRoleSlots(r.manifest).has("reviewer")).toBe(false);
    expect(recommendWorkflowPatterns(r.manifest).some((rec) => rec.patternId === "plan-build-review")).toBe(false);

    const slots = bindRoleSlots(r.manifest, { brick: ["pr-review"], quill: ["qa-checklist", "preview-builder"] });
    expect(slots.get("builder")).toEqual({ member: "brick" });
    expect(slots.get("reviewer")).toEqual({ member: "quill", skill: "qa-checklist" });

    const rec = recommendWorkflowPatterns(r.manifest, { quill: ["qa-checklist"] }).find((entry) => entry.patternId === "plan-build-review")!;
    expect(rec.skillSlots).toEqual([{ slot: "reviewer", member: "quill", skill: "qa-checklist" }]);
    expect(rec.workflow.steps.find((step) => step.id === "review")?.runner).toBe("quill");
  });
});
