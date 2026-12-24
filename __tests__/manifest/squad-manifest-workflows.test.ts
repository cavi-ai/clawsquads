import { describe, expect, it } from "vitest";
import { listProjects, listWorkflows, parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { rosterInput as base } from "../helpers/manifest-fixtures.js";

const workflow = {
  id: "ship-feature",
  name: "Ship the feature",
  goal: "Land the workflow field end to end.",
  steps: [
    { id: "design", title: "Design the schema", runner: "atlas" },
    { id: "build", title: "Build it", runner: "vale", needs: ["design"], notes: "watch scope", priority: "high" },
  ],
};

describe("squad workflows", () => {
  it("parses a manifest with no workflows and never gains the key on round-trip", () => {
    const result = parseSquadManifest(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.manifest.workflows).toBeUndefined();
    expect(listWorkflows(result.manifest)).toEqual([]);

    const serialized = JSON.parse(JSON.stringify(result.manifest));
    expect("workflows" in serialized).toBe(false);
  });

  it("accepts a valid workflow with a step that has no needs and one that does", () => {
    const result = parseSquadManifest({ ...base, workflows: [workflow] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.manifest.workflows).toEqual([workflow]);
    expect(listWorkflows(result.manifest)).toEqual([workflow]);
  });

  it("rejects duplicate step ids within one workflow, naming the id", () => {
    const result = parseSquadManifest({
      ...base,
      workflows: [
        {
          id: "dup-steps",
          steps: [
            { id: "design", title: "Design", runner: "atlas" },
            { id: "design", title: "Design again", runner: "vale" },
          ],
        },
      ],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.includes("design") && e.includes("more than once"))).toBe(true);
  });

  it("rejects duplicate workflow ids, naming the id", () => {
    const result = parseSquadManifest({
      ...base,
      workflows: [
        { id: "release", steps: [{ id: "a", title: "A", runner: "atlas" }] },
        { id: "release", steps: [{ id: "b", title: "B", runner: "vale" }] },
      ],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.includes("release") && e.includes("more than once"))).toBe(true);
  });

  it("rejects a step id that breaks the id pattern", () => {
    const result = parseSquadManifest({
      ...base,
      workflows: [
        { id: "bad-step-id", steps: [{ id: "Bad Id!", title: "A", runner: "atlas" }] },
      ],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.startsWith("workflows.0.steps.0.id"))).toBe(true);
  });

  it("rejects more than 32 steps in one workflow", () => {
    const steps = Array.from({ length: 33 }, (_, i) => ({
      id: `step-${i}`,
      title: `Step ${i}`,
      runner: "atlas",
    }));
    const result = parseSquadManifest({ ...base, workflows: [{ id: "too-many-steps", steps }] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.startsWith("workflows.0.steps"))).toBe(true);
  });

  it("rejects more than 16 workflows", () => {
    const workflows = Array.from({ length: 17 }, (_, i) => ({
      id: `wf-${i}`,
      steps: [{ id: "a", title: "A", runner: "atlas" }],
    }));
    const result = parseSquadManifest({ ...base, workflows });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.startsWith("workflows"))).toBe(true);
  });

  it("accepts a step with no needs", () => {
    const result = parseSquadManifest({
      ...base,
      workflows: [{ id: "solo", steps: [{ id: "only", title: "Only step", runner: "atlas" }] }],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.manifest.workflows?.[0].steps[0].needs).toBeUndefined();
  });
});

describe("squad projects", () => {
  const projects = [
    { id: "web", name: "Web app", path: "/work/web" },
    { id: "api", path: "/work/api" },
  ];
  const scoped = { ...workflow, project: "web" };

  it("a manifest with no projects never gains the key, and listProjects is empty", () => {
    const result = parseSquadManifest({ ...base, workflows: [workflow] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(listProjects(result.manifest)).toEqual([]);
    const serialized = JSON.parse(JSON.stringify(result.manifest));
    expect("projects" in serialized).toBe(false);
    expect("project" in serialized.workflows[0]).toBe(false);
  });

  it("keeps a project's worktree isolation and refuses any other kind", () => {
    const isolated = parseSquadManifest({ ...base, projects: [{ id: "web", path: "/work/web", isolate: "worktree" }] });
    expect(isolated.ok && listProjects(isolated.manifest)[0]).toEqual({ id: "web", path: "/work/web", isolate: "worktree" });
    const other = parseSquadManifest({ ...base, projects: [{ id: "web", path: "/work/web", isolate: "copy" }] });
    expect(other.ok).toBe(false);
  });

  it("accepts projects and a workflow scoped to one, and round-trips both", () => {
    const result = parseSquadManifest({ ...base, projects, workflows: [scoped] });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(listProjects(result.manifest)).toEqual(projects);
    const again = parseSquadManifest(JSON.parse(JSON.stringify(result.manifest)));
    expect(again.ok && again.manifest.workflows?.[0].project).toBe("web");
  });

  it("rejects a workflow naming a project that is not in projects, at workflows.<i>.project", () => {
    const result = parseSquadManifest({ ...base, projects, workflows: [workflow, { ...workflow, id: "other", project: "ghost" }] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.startsWith("workflows.1.project") && e.includes("ghost"))).toBe(true);
  });

  it("rejects a workflow project when the manifest has no projects at all", () => {
    const result = parseSquadManifest({ ...base, workflows: [scoped] });
    expect(result.ok).toBe(false);
  });

  it("rejects a relative project path at projects.<i>.path", () => {
    const result = parseSquadManifest({ ...base, projects: [{ id: "web", path: "work/web" }] });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors.some((e) => e.startsWith("projects.0.path") && e.includes("absolute"))).toBe(true);
  });

  it("rejects a duplicate project id, a bad id, an empty path, and more than 32 projects", () => {
    const dup = parseSquadManifest({ ...base, projects: [projects[0], { ...projects[1], id: "web" }] });
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.errors.some((e) => e.includes("web") && e.includes("more than once"))).toBe(true);
    expect(parseSquadManifest({ ...base, projects: [{ id: "Bad Id", path: "/x" }] }).ok).toBe(false);
    expect(parseSquadManifest({ ...base, projects: [{ id: "web", path: "" }] }).ok).toBe(false);
    const many = Array.from({ length: 33 }, (_, i) => ({ id: `p-${i}`, path: `/work/p-${i}` }));
    expect(parseSquadManifest({ ...base, projects: many }).ok).toBe(false);
  });

  it("is strict: an unknown key on a project is refused", () => {
    expect(parseSquadManifest({ ...base, projects: [{ id: "web", path: "/x", branch: "main" }] }).ok).toBe(false);
  });
});
