import { describe, expect, it } from "vitest";

import { buildSquadCardSpec, SQUAD_CARD_TITLE_MAX } from "../../src/workboard/card-spec.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";

function manifest(): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/srv/squads/alpha/shared",
    privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "member-one", role: "planner" },
    specialists: [{ id: "member-two", role: "builder", domain: "delivery" }],
    ephemerals: [{ id: "scout", purpose: "read-only survey" }],
  });
  if (!result.ok) throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  return result.manifest;
}

describe("buildSquadCardSpec long tasks", () => {
  const build = (task: string, notes?: string) => {
    const result = buildSquadCardSpec({ manifest: manifest(), member: "member-one", task, notes });
    if (!result.ok) throw new Error(result.errors.join("; "));
    return result.spec;
  };

  it("cuts a 320-character task to a title at a space and keeps the full task in the notes", () => {
    const task = Array.from({ length: 50 }, (_, i) => `w${i}`.padEnd(6, "x")).join(" ").slice(0, 320);
    expect(task.length).toBe(320);
    const spec = build(task);
    expect(SQUAD_CARD_TITLE_MAX).toBe(180);
    expect(spec.title.length).toBeLessThanOrEqual(180);
    expect(spec.title.endsWith("…")).toBe(true);
    const head = spec.title.slice(0, -1);
    expect(task.startsWith(head)).toBe(true);
    expect(task[head.length]).toBe(" ");
    expect(spec.notes).toBe(task);
  });

  it("puts the given notes after the full task, separated by a blank line", () => {
    const task = "alpha beta ".repeat(30).trim();
    expect(build(task, "extra context").notes).toBe(`${task}\n\nextra context`);
  });

  it("cuts a 181-character task without spaces at 179 characters plus an ellipsis", () => {
    const task = "a".repeat(181);
    const spec = build(task);
    expect(spec.title).toBe(`${"a".repeat(179)}…`);
    expect(spec.notes).toBe(task);
  });

  it("leaves a 100-character task and its notes unchanged", () => {
    const task = "b".repeat(100);
    expect(build(task, "n")).toMatchObject({ title: task, notes: "n" });
    expect("notes" in build(task)).toBe(false);
  });

  it("keeps line breaks out of the title and the original text in the notes", () => {
    const spec = build("first line\n\n  second\tline", "more");
    expect(spec.title).toBe("first line second line");
    expect(spec.notes).toBe("first line\n\n  second\tline\n\nmore");
  });
});

describe("buildSquadCardSpec", () => {
  it("builds a card assigned to a standing member, on the squad's board, at normal priority", () => {
    const result = buildSquadCardSpec({ manifest: manifest(), member: "member-two", task: "triage inbox" });
    expect(result).toEqual({
      ok: true,
      spec: { title: "triage inbox", agentId: "member-two", boardId: "squad-alpha", priority: "normal" },
    });
  });

  it("carries notes, labels, an explicit board, and a priority through", () => {
    const result = buildSquadCardSpec({
      manifest: manifest(),
      member: "member-one",
      task: "  plan the release  ",
      notes: "  see the roadmap  ",
      priority: "high",
      board: "release-board",
      labels: ["ops", " release "],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.spec).toEqual({
      title: "plan the release",
      agentId: "member-one",
      boardId: "release-board",
      priority: "high",
      notes: "see the roadmap",
      labels: ["ops", "release"],
    });
  });

  const withProject = () => {
    const result = parseSquadManifest({ ...manifest(), projects: [{ id: "app", name: "App", path: "/repos/app" }] });
    if (!result.ok) throw new Error(result.errors.join("; "));
    return result.manifest;
  };

  it("carries a dir workspace that is a project folder or a folder inside one", () => {
    const result = buildSquadCardSpec({ manifest: withProject(), member: "member-one", task: "x", workspace: { kind: "dir", path: " /repos/app " } });
    expect(result.ok && result.spec.workspace).toEqual({ kind: "dir", path: "/repos/app" });
    const inside = buildSquadCardSpec({ manifest: withProject(), member: "member-one", task: "x", workspace: { kind: "dir", path: "/repos/app/packages/web" } });
    expect(inside.ok && inside.spec.workspace).toEqual({ kind: "dir", path: "/repos/app/packages/web" });
  });

  it("refuses a workspace outside the squad's projects", () => {
    const build = (workspacePath: string, m = withProject()) => buildSquadCardSpec({ manifest: m, member: "member-one", task: "x", workspace: { kind: "dir", path: workspacePath } });
    expect(build("/etc")).toMatchObject({ ok: false, errors: [expect.stringContaining("app (/repos/app)")] });
    expect(build("/repos/app/../secrets")).toMatchObject({ ok: false });
    expect(build("/repos/application")).toMatchObject({ ok: false });
    expect(build("/repos/app", manifest())).toMatchObject({ ok: false, errors: [expect.stringContaining("has no projects")] });
  });

  it("refuses a relative, over-long, or non-dir workspace", () => {
    const build = (workspace: { kind?: string; path?: string }) => buildSquadCardSpec({ manifest: manifest(), member: "member-one", task: "x", workspace });
    expect(build({ kind: "dir", path: "repos/app" })).toMatchObject({ ok: false, errors: [expect.stringContaining("absolute")] });
    expect(build({ kind: "dir", path: "" })).toMatchObject({ ok: false });
    expect(build({ kind: "dir", path: `/${"a".repeat(2000)}` })).toMatchObject({ ok: false, errors: [expect.stringContaining("2000")] });
    expect(build({ kind: "scratch", path: "/repos/app" })).toMatchObject({ ok: false, errors: [expect.stringContaining('"dir"')] });
  });

  it("omits workspace when none is given", () => {
    const result = buildSquadCardSpec({ manifest: manifest(), member: "member-one", task: "x" });
    expect(result.ok && "workspace" in result.spec).toBe(false);
  });

  it("refuses an ephemeral profile: a card needs a standing member with a workspace", () => {
    const result = buildSquadCardSpec({ manifest: manifest(), member: "scout", task: "survey" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0]).toMatch(/ephemeral/i);
    expect(result.errors[0]).toContain("member-one");
    expect(result.errors[0]).toContain("member-two");
  });

  it("refuses an id the squad does not declare, naming the real members", () => {
    const result = buildSquadCardSpec({ manifest: manifest(), member: "ghost", task: "anything" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors[0]).toContain("ghost");
    expect(result.errors[0]).toContain("member-one");
  });

  it("refuses an empty task and an unknown priority", () => {
    expect(buildSquadCardSpec({ manifest: manifest(), member: "member-one", task: "   " }).ok).toBe(false);
    const bad = buildSquadCardSpec({
      manifest: manifest(),
      member: "member-one",
      task: "x",
      priority: "asap",
    });
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.errors[0]).toMatch(/priority/i);
  });

  it("treats an empty or blank --priority as the default, not as an unknown priority", () => {
    for (const priority of ["", "   "]) {
      const result = buildSquadCardSpec({ manifest: manifest(), member: "member-one", task: "x", priority });
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.spec.priority).toBe("normal");
    }
  });

  it("refuses a board id outside Workboard's id pattern", () => {
    const bad = buildSquadCardSpec({
      manifest: manifest(),
      member: "member-one",
      task: "x",
      board: "Bad Board!",
    });
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.errors[0]).toMatch(/board/i);
  });

  it("passes parents and idempotencyKey through", () => {
    const built = buildSquadCardSpec({
      manifest: manifest(),
      member: "member-two",
      task: "t",
      parents: ["c1", "c2"],
      idempotencyKey: "clawsquads:squad-alpha:wf1:build",
    });
    expect(built.ok && built.spec.parents).toEqual(["c1", "c2"]);
    expect(built.ok && built.spec.idempotencyKey).toBe("clawsquads:squad-alpha:wf1:build");
  });

  it("refuses an idempotencyKey over 160 characters", () => {
    const built = buildSquadCardSpec({
      manifest: manifest(),
      member: "member-two",
      task: "t",
      idempotencyKey: "x".repeat(161),
    });
    expect(built.ok).toBe(false);
  });
});
