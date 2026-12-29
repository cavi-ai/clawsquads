import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildMemberTemplatePackage, MEMBER_SKILL_BUNDLE } from "../../src/templates/template-package.js";
import {
  MEMBER_SKILL_NAME,
  MEMBER_SKILL_PATH,
  renderMemberSkill,
  skillFrontmatterName,
  writeMemberSkill,
} from "../../src/profiles/member/member-skill.js";
import {
  parseSquadManifest,
  type SquadManifest,
} from "../../src/manifest/squad-manifest.js";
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
    projects: [{ id: "site", name: "Website", path: "/srv/projects/site" }],
    ...overrides,
  });
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.manifest;
}

describe("renderMemberSkill", () => {
  it("names the skill and carries a description of 40+ characters", () => {
    const m = manifest();
    const text = renderMemberSkill(m, member(m, "scribe"));
    expect(skillFrontmatterName(text)).toBe("clawsquads-member");
    const description = /^description: (.+)$/m.exec(text)?.[1] ?? "";
    expect(description.length).toBeGreaterThanOrEqual(40);
  });

  it("tells a specialist who the coordinator is and omits the coordinator section", () => {
    const m = manifest();
    const text = renderMemberSkill(m, member(m, "scribe"));
    expect(text).toContain("You are `scribe`, the specialist of the `squad-alpha` squad, working as writer.");
    expect(text).toContain("You own the `docs` domain.");
    expect(text).toContain("The coordinator is `chief` (planner).");
    expect(text).toContain("- `scribe` (you) — specialist, writer, domain: docs");
    expect(text).toContain("- `chief` — coordinator, planner");
    expect(text).not.toContain("## As coordinator");
  });

  it("gives the coordinator the decomposition and delegation section", () => {
    const m = manifest();
    const text = renderMemberSkill(m, member(m, "chief"));
    expect(text).toContain("the coordinator of the `squad-alpha` squad");
    expect(text).toContain("## As coordinator");
    expect(text).toContain("Decompose a goal into member cards");
    expect(text).toContain("Prefer delegation");
  });

  it("tells the coordinator, and only the coordinator, to submit workflows with squad_workflow_propose", () => {
    const m = manifest();
    const coordinator = renderMemberSkill(m, member(m, "chief"));
    expect(coordinator).toContain("`squad_workflow_propose`");
    expect(coordinator).toContain("`squad_workflow_run`");
    expect(coordinator).toContain('"saved" means the workflow is live and ready to run with `squad_workflow_run`, "pending" means an approval request showing the changes was sent directly in OpenClaw.');
    expect(coordinator).toContain("To change a saved workflow, submit it again under the same id: the new one replaces it. You cannot delete a workflow.");
    expect(coordinator).toContain("`openclaw clawsquads workflow remove`");
    expect(renderMemberSkill(m, member(m, "scribe"))).not.toContain("squad_workflow_propose");
  });

  it("tells every member of a squad with lanes how to start one, and says nothing about lanes in a squad without", () => {
    const m = manifest({ ephemerals: [{ id: "scout", purpose: "Survey one source before a deep read" }] });
    for (const id of ["chief", "scribe"]) {
      const text = renderMemberSkill(m, member(m, id));
      expect(text).toContain("## Lanes");
      expect(text).toContain("- `scout`: Survey one source before a deep read");
      expect(text).toContain('Start a lane with `sessions_spawn`: `label: "eph:<lane id>"` and a `task` you write yourself.');
    }
    const none = manifest();
    expect(renderMemberSkill(none, member(none, "chief"))).not.toContain("## Lanes");
  });

  it("covers handoff tools, shared memory, projects, and the live roster", () => {
    const m = manifest();
    const text = renderMemberSkill(m, member(m, "scribe"));
    for (const needle of [
      "`squad_roster`",
      "`squad_assign`",
      "`squad_card_status`",
      'corpus: "all"',
      "`squad_handoff`",
      "`site` (Website): `/srv/projects/site`",
      "<project>/.agents/skills",
    ]) {
      expect(text).toContain(needle);
    }
  });

  it("gives one rule for shared files whatever the sandbox, naming no path of its own, and says when there are no projects", () => {
    const rule = "- How files are shared is decided each turn: read the `## Squad context` block in your system prompt.";
    for (const sandbox of [{ enabled: false }, { enabled: true, backend: "docker" }, { enabled: true, backend: "openshell" }]) {
      const m = manifest({ sandbox, projects: undefined });
      const text = renderMemberSkill(m, member(m, "scribe"));
      expect(text).toContain(rule);
      expect(text).toContain("A `Shared folder:` line names the folder");
      expect(text).toContain("A `Workboard handoff:` line means there is no shared folder");
      expect(text).not.toContain(m.sharedDir);
      expect(text).not.toContain(`\`${m.sharedMount}\``);
      expect(text).toContain("declares no projects");
    }
  });
});

describe("template package", () => {
  it("bundles the member skill as a Template skill", () => {
    const m = manifest();
    const pkg = buildMemberTemplatePackage(m, member(m, "scribe"));
    const skill = pkg.files.find((file) => file.path === `${MEMBER_SKILL_BUNDLE}/SKILL.md`);
    expect(skill && "contents" in skill ? skill.contents : undefined).toBe(
      renderMemberSkill(m, member(m, "scribe")),
    );
    const template = pkg.files.find((file) => file.path === "CLAW.md");
    const frontmatter = JSON.parse(/^---\n([\s\S]*?)\n---\n/.exec((template as { contents: string }).contents)![1]);
    expect(frontmatter.skills).toEqual([{ path: MEMBER_SKILL_BUNDLE }]);
    expect(MEMBER_SKILL_PATH).toBe(`${MEMBER_SKILL_BUNDLE}/SKILL.md`);
  });
});

describe("writeMemberSkill", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "member-skill-"));
  });
  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("creates the file, reports unchanged on a rerun, and rewrites its own stale copy", async () => {
    const m = manifest();
    const first = renderMemberSkill(m, member(m, "scribe"));
    expect((await writeMemberSkill(dir, first)).state).toBe("created");
    expect((await writeMemberSkill(dir, first)).state).toBe("unchanged");
    const m2 = manifest({ specialists: [{ id: "scribe", role: "writer" }, { id: "dev", role: "builder" }] });
    const second = renderMemberSkill(m2, member(m2, "scribe"));
    expect((await writeMemberSkill(dir, second)).state).toBe("updated");
    expect(await fs.readFile(path.join(dir, MEMBER_SKILL_PATH), "utf8")).toBe(second);
  });

  it("refuses a SKILL.md that is not ours and leaves it untouched", async () => {
    const target = path.join(dir, MEMBER_SKILL_PATH);
    await fs.mkdir(path.dirname(target), { recursive: true });
    const foreign = "---\nname: something-else\ndescription: not ours at all, a different skill entirely\n---\nbody\n";
    await fs.writeFile(target, foreign);
    const m = manifest();
    const outcome = await writeMemberSkill(dir, renderMemberSkill(m, member(m, "scribe")));
    expect(outcome.state).toBe("refused");
    expect(await fs.readFile(target, "utf8")).toBe(foreign);
  });

  it("touches no other file in the workspace", async () => {
    await fs.writeFile(path.join(dir, "AGENTS.md"), "mine");
    const m = manifest();
    await writeMemberSkill(dir, renderMemberSkill(m, member(m, "scribe")));
    expect(await fs.readFile(path.join(dir, "AGENTS.md"), "utf8")).toBe("mine");
    expect((await fs.readdir(dir)).sort()).toEqual(["AGENTS.md", "skills"]);
  });

  it("refuses a skill directory that is a symlink out of the workspace", async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "member-skill-outside-"));
    try {
      await fs.mkdir(path.join(dir, "skills"), { recursive: true });
      await fs.symlink(outside, path.join(dir, "skills", MEMBER_SKILL_NAME));
      const m = manifest();
      const outcome = await writeMemberSkill(dir, renderMemberSkill(m, member(m, "scribe")));
      expect(outcome.state).toBe("refused");
      expect(await fs.readdir(outside)).toEqual([]);
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });
});
