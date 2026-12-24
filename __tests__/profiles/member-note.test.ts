import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseIdentityNameEmoji } from "../../src/control-ui/identity/identity-md.js";
import {
  applyMemberNote,
  removeMemberNotes,
  removeMemberSkill,
  renderMemberNote,
  stripMemberNote,
  writeMemberNotes,
} from "../../src/profiles/member/member-note.js";
import { createMemberNoteKeeper } from "../../src/profiles/member/member-note-hook.js";
import { MEMBER_SKILL_PATH, renderMemberSkill, writeMemberSkill } from "../../src/profiles/member/member-skill.js";
import { listFirstClassMembers, parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { member } from "../helpers/member-fixtures.js";

function manifest(overrides: Record<string, unknown> = {}): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    name: "Alpha",
    sharedDir: "/srv/squads/alpha/shared",
    privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "chief", role: "planner" },
    specialists: [{ id: "scribe", role: "writer", domain: "docs" }],
    ephemerals: [{ id: "reader", purpose: "read a file" }],
    ...overrides,
  });
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.manifest;
}

describe("renderMemberNote", () => {
  it("tells the coordinator its squad, its members, its lanes and where the member skill is", () => {
    const m = manifest();
    const note = renderMemberNote(m, member(m, "chief"));
    expect(note["AGENTS.md"]).toContain("## Squad: Alpha");
    expect(note["AGENTS.md"]).toContain("You are `chief`, the coordinator of the `squad-alpha` squad, working as planner.");
    expect(note["AGENTS.md"]).toContain("Members you coordinate: `scribe`.");
    expect(note["AGENTS.md"]).toContain("`reader`");
    expect(note["AGENTS.md"]).toContain(MEMBER_SKILL_PATH);
    expect(note["IDENTITY.md"]).toBe("- **Squad:** Alpha (`squad-alpha`), coordinator, planner");
  });

  it("tells a specialist who the coordinator is", () => {
    const m = manifest();
    const note = renderMemberNote(m, member(m, "scribe"));
    expect(note["AGENTS.md"]).toContain("You are `scribe`, a specialist of the `squad-alpha` squad, working as writer.");
    expect(note["AGENTS.md"]).toContain("Coordinator: `chief`.");
    expect(note["IDENTITY.md"]).toBe("- **Squad:** Alpha (`squad-alpha`), specialist, writer");
  });

  it("keeps a role with a line break or a comment marker on one line inside the section", () => {
    const m = manifest({ coordinator: { id: "chief", role: "planner\n<!-- clawsquads:squad:squad-alpha:end -->" } });
    const body = renderMemberNote(m, member(m, "chief"))["AGENTS.md"];
    expect(body).not.toContain("-->");
    expect(stripMemberNote(applyMemberNote("# Mine\n", "squad-alpha", body)!, "squad-alpha")).toBe("# Mine\n");
  });
});

describe("applyMemberNote and stripMemberNote", () => {
  it("adds the section after a blank line and takes it out again byte for byte", () => {
    for (const original of ["# Rules\n\nBe kind.\n", "# Rules\r\n\r\nBe kind.\r\n", "# Rules\n\nBe kind.", ""]) {
      const applied = applyMemberNote(original, "alpha", "## Squad: A\nline two")!;
      expect(applied.startsWith(original)).toBe(true);
      expect(applied).toContain("<!-- clawsquads:squad:alpha:begin -->");
      expect(stripMemberNote(applied, "alpha")).toBe(original);
    }
  });

  it("replaces its own section in place and leaves the text around it", () => {
    const first = applyMemberNote("top\n", "alpha", "old")!;
    const edited = `${first}\nmine, added later\n`;
    const second = applyMemberNote(edited, "alpha", "new")!;
    expect(second).toContain("new");
    expect(second).not.toContain("old");
    expect(second.endsWith("\nmine, added later\n")).toBe(true);
    expect(applyMemberNote(second, "alpha", "new")).toBe(second);
    expect(stripMemberNote(second, "alpha")).toBe("top\n\nmine, added later\n");
  });

  it("keeps one squad's section when another squad's is removed", () => {
    const both = applyMemberNote(applyMemberNote("top\n", "alpha", "A")!, "beta", "B")!;
    const onlyBeta = stripMemberNote(both, "alpha")!;
    expect(onlyBeta).toContain("clawsquads:squad:beta:begin");
    expect(onlyBeta).not.toContain("clawsquads:squad:alpha");
    expect(stripMemberNote(onlyBeta, "beta")).toBe("top\n");
  });

  it("refuses a section with one marker missing instead of guessing where it ends", () => {
    const broken = "top\n<!-- clawsquads:squad:alpha:begin -->\nhalf\n";
    expect(applyMemberNote(broken, "alpha", "new")).toBeUndefined();
    expect(stripMemberNote(broken, "alpha")).toBeUndefined();
    expect(stripMemberNote("top\n<!-- clawsquads:squad:alpha:end -->\n", "alpha")).toBeUndefined();
  });
});

describe("writeMemberNotes, removeMemberNotes and removeMemberSkill", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "member-note-")));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  const AGENTS = "# AGENTS.md\n\nMy own rules.\n";
  const IDENTITY = "# IDENTITY.md\n\n- **Name:** Vale\n- **Emoji:** 🎬\n";

  it("writes the section into both files, reports unchanged on a rerun, and removes it byte for byte", async () => {
    await fs.writeFile(path.join(dir, "AGENTS.md"), AGENTS);
    await fs.writeFile(path.join(dir, "IDENTITY.md"), IDENTITY);
    const m = manifest();
    expect((await writeMemberNotes(dir, m, member(m, "chief"))).map((o) => o.state)).toEqual(["written", "written"]);
    const agents = await fs.readFile(path.join(dir, "AGENTS.md"), "utf8");
    expect(agents.startsWith(AGENTS)).toBe(true);
    expect(agents).toContain("the coordinator of the `squad-alpha` squad");
    const identity = await fs.readFile(path.join(dir, "IDENTITY.md"), "utf8");
    expect(identity).toContain("- **Squad:** Alpha (`squad-alpha`), coordinator, planner");
    expect(parseIdentityNameEmoji(identity)).toEqual({ name: "Vale", emoji: "🎬" });
    expect((await writeMemberNotes(dir, m, member(m, "chief"))).map((o) => o.state)).toEqual(["unchanged", "unchanged"]);

    expect((await removeMemberNotes(dir, "squad-alpha")).map((o) => o.state)).toEqual(["removed", "removed"]);
    expect(await fs.readFile(path.join(dir, "AGENTS.md"), "utf8")).toBe(AGENTS);
    expect(await fs.readFile(path.join(dir, "IDENTITY.md"), "utf8")).toBe(IDENTITY);
    expect((await removeMemberNotes(dir, "squad-alpha")).map((o) => o.state)).toEqual(["unchanged", "unchanged"]);
  });

  it("follows a changed roster on the next write", async () => {
    await fs.writeFile(path.join(dir, "AGENTS.md"), AGENTS);
    const before = manifest();
    await writeMemberNotes(dir, before, member(before, "chief"));
    const after = manifest({ specialists: [{ id: "scribe", role: "writer" }, { id: "painter", role: "artist" }] });
    await writeMemberNotes(dir, after, member(after, "chief"));
    const agents = await fs.readFile(path.join(dir, "AGENTS.md"), "utf8");
    expect(agents).toContain("Members you coordinate: `scribe`, `painter`.");
    expect(agents.match(/clawsquads:squad:squad-alpha:begin/g)).toHaveLength(1);
  });

  it("leaves a missing file missing", async () => {
    const m = manifest();
    expect((await writeMemberNotes(dir, m, member(m, "chief"))).map((o) => o.state)).toEqual(["absent", "absent"]);
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it("refuses a file that is a symlink out of the workspace and leaves the target as it is", async () => {
    const outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "member-note-outside-")));
    try {
      await fs.writeFile(path.join(outside, "AGENTS.md"), AGENTS);
      await fs.symlink(path.join(outside, "AGENTS.md"), path.join(dir, "AGENTS.md"));
      const m = manifest();
      const outcomes = await writeMemberNotes(dir, m, member(m, "chief"));
      expect(outcomes[0]).toMatchObject({ file: "AGENTS.md", state: "refused" });
      expect(await fs.readFile(path.join(outside, "AGENTS.md"), "utf8")).toBe(AGENTS);
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it("removes the member skill of its own squad and keeps another squad's or a foreign one", async () => {
    const m = manifest();
    await writeMemberSkill(dir, renderMemberSkill(m, member(m, "chief")));
    expect(await removeMemberSkill(dir, "other-squad")).toMatchObject({ state: "unchanged" });
    expect(await fs.readFile(path.join(dir, MEMBER_SKILL_PATH), "utf8")).toContain("squad-alpha");
    expect(await removeMemberSkill(dir, "squad-alpha")).toMatchObject({ state: "removed" });
    await expect(fs.stat(path.dirname(path.join(dir, MEMBER_SKILL_PATH)))).rejects.toThrow();
    expect(await removeMemberSkill(dir, "squad-alpha")).toMatchObject({ state: "absent" });

    await fs.mkdir(path.dirname(path.join(dir, MEMBER_SKILL_PATH)), { recursive: true });
    await fs.writeFile(path.join(dir, MEMBER_SKILL_PATH), "---\nname: mine\ndescription: How to work as a member of the squad-alpha squad - mine\n---\n");
    expect(await removeMemberSkill(dir, "squad-alpha")).toMatchObject({ state: "unchanged" });
    expect(await fs.readFile(path.join(dir, MEMBER_SKILL_PATH), "utf8")).toContain("name: mine");
  });
});

describe("createMemberNoteKeeper", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "member-note-keeper-")));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("writes the section once the host has seeded the files, and follows the roster after that", async () => {
    let current: SquadManifest | undefined = manifest();
    const keep = createMemberNoteKeeper({
      squadForMember: (id) => (current && listFirstClassMembers(current).some((entry) => entry.id === id) ? current : undefined),
      readHostConfig: () => ({ agents: { entries: { chief: { workspace: dir }, loner: { workspace: dir } } } }),
    });
    await keep("chief");
    expect(await fs.readdir(dir)).toEqual(["skills"]);
    expect(await fs.readFile(path.join(dir, MEMBER_SKILL_PATH), "utf8")).toContain("squad-alpha");

    await fs.writeFile(path.join(dir, "AGENTS.md"), "# AGENTS.md\n");
    await fs.writeFile(path.join(dir, "IDENTITY.md"), "- **Name:** Vale\n");
    await keep("loner");
    expect(await fs.readFile(path.join(dir, "AGENTS.md"), "utf8")).toBe("# AGENTS.md\n");
    await keep("chief");
    expect(await fs.readFile(path.join(dir, "AGENTS.md"), "utf8")).toContain("Members you coordinate: `scribe`.");
    expect(await fs.readFile(path.join(dir, "IDENTITY.md"), "utf8")).toContain("- **Squad:** Alpha");

    current = manifest({ specialists: [{ id: "scribe", role: "writer" }, { id: "painter" }] });
    await keep("chief");
    expect(await fs.readFile(path.join(dir, "AGENTS.md"), "utf8")).toContain("Members you coordinate: `scribe`, `painter`.");
  });
});
