import { describe, expect, it } from "vitest";

import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { buildBoardUpsert } from "../../src/workboard/board-spec.js";

function manifest(extra: Record<string, unknown> = {}): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/srv/squads/alpha/shared",
    privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "member-one", role: "planner" },
    ...extra,
  });
  if (!result.ok) throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  return result.manifest;
}

describe("buildBoardUpsert", () => {
  it("uses the manifest's name when present", () => {
    expect(buildBoardUpsert(manifest({ name: "Alpha Squad" }), "squad-alpha")).toEqual({
      id: "squad-alpha",
      name: "Alpha Squad",
      orchestration: { defaultAssignee: "member-one" },
      defaultWorkspace: { kind: "dir", path: "/srv/squads/alpha/shared" },
    });
  });

  it("falls back to the squad id when the manifest has no name", () => {
    expect(buildBoardUpsert(manifest(), "squad-alpha")).toEqual({
      id: "squad-alpha",
      name: "squad-alpha",
      orchestration: { defaultAssignee: "member-one" },
      defaultWorkspace: { kind: "dir", path: "/srv/squads/alpha/shared" },
    });
  });

  it("uses the passed boardId, not the manifest id, when the two differ", () => {
    expect(buildBoardUpsert(manifest({ name: "Alpha Squad" }), "other-board")).toEqual({
      id: "other-board",
      name: "Alpha Squad",
      orchestration: { defaultAssignee: "member-one" },
      defaultWorkspace: { kind: "dir", path: "/srv/squads/alpha/shared" },
    });
  });

  it("assigns unassigned cards to the coordinator", () => {
    expect(buildBoardUpsert(manifest({ name: "Alpha Squad" }), "squad-alpha")).toEqual({
      id: "squad-alpha",
      name: "Alpha Squad",
      orchestration: { defaultAssignee: "member-one" },
      defaultWorkspace: { kind: "dir", path: "/srv/squads/alpha/shared" },
    });
  });

  it("runs unassigned cards in the squad's only project folder", () => {
    const spec = buildBoardUpsert(manifest({ projects: [{ id: "site", path: "/work/site" }] }), "squad-alpha");
    expect(spec.defaultWorkspace).toEqual({ kind: "dir", path: "/work/site" });
  });

  it("keeps the shared dir when the squad has two or more projects", () => {
    const spec = buildBoardUpsert(
      manifest({ projects: [{ id: "site", path: "/work/site" }, { id: "api", path: "/work/api" }] }),
      "squad-alpha",
    );
    expect(spec.defaultWorkspace).toEqual({ kind: "dir", path: "/srv/squads/alpha/shared" });
  });
});
