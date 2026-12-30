import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..", "..");

function readRepoFile(...segments: string[]): string {
  return fs.readFileSync(path.join(ROOT, ...segments), "utf8");
}

function parseFrontmatter(content: string): Record<string, string> {
  const match = content.match(/^---\n([\s\S]*?)\n---/);
  if (!match) return {};
  const result: Record<string, string> = {};
  for (const line of match[1]!.split("\n")) {
    const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!kv) continue;
    let value = kv[2]!.trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    result[kv[1]!] = value;
  }
  return result;
}

const CANONICAL_LINES = [
  "# Canonical principles",
  "Only how each squad applies these principles changes. The wording below is canonical and does not change.",
  "> **Successful vs optimal.** Successful: the goal is met and quality held. Optimal: successful at the lowest cost and time per unit of output for that project. Every optimal workflow is successful; not every successful one is optimal. What any workflow needs in order to succeed belongs in ClawSquads' defaults. What makes one squad cheaper or faster belongs in that squad's own workflow.",
  "> 1. **Clear orders.** One goal, one unit of output, one target number, a named decision-maker, and an explicit list of the decisions reserved for the human. No other gates.",
  "> 2. **One role per lane.** Each unit of work is owned end to end by one lane with one job and its own evidence. No handoff in the middle of a unit.",
  "> 3. **Width.** Independent units run in parallel up to the real budget, and the workflow knows that budget.",
  "> 4. **Right model per job.** Judgment, execution and writing get different models, chosen on evidence and changed one variable at a time, quality first.",
  "> 5. **The keeper.** A cheap, always-on supervisor outside the workers wakes idle work, hands over at a time or context limit, closes dead runs and logs one line per check.",
  "> 6. **Fast fixes.** Measure on a fixed cadence, fix the largest measured loss the same hour, change one thing at a time with a backup, then measure again.",
  "> 7. **Quality held.** Speed comes from width, never from a lower bar. Gates prove the effect. A person approves only where a human decision is truly needed. An uncertain action is reconciled, never replayed.",
  "> **Anti-patterns:** inventing a blocker, cutoff or approval nobody ordered; several workers on one unit; serial work that could run in parallel, or width past a limit nobody measured; one model for every job; supervising from the main chat; review loops with no end point; scripts or replays that go around the gates; stopping silently on a blocker; workflow text that no longer matches what runs.",
  "## Evidence",
  "One 8-hour high-volume form run (one form per unit) built on these principles. 39.6 units an hour sustained, peak 60, 0 replays. Its supervisor cron cost $16.62 for 33 checks, against $77.10 when the same supervision ran in the main session.",
  "## Proof vs human approval",
  "Automated proof everywhere; a human approves only the decisions the operator reserves.",
];

describe("canonical principles doc and packaging", () => {
  it("keeps the exact verbatim canonical wording in docs/principles.md", () => {
    const principlesPath = path.join(ROOT, "docs", "principles.md");
    expect(fs.existsSync(principlesPath)).toBe(true);
    const content = fs.readFileSync(principlesPath, "utf8");
    for (const line of CANONICAL_LINES) {
      expect(content).toContain(line);
    }
  });

  it("registers docs/principles.md in docs/_meta.json, docs/index.md, package.json, and runtime-surface.json", () => {
    const meta = JSON.parse(readRepoFile("docs", "_meta.json")) as { pages: Array<{ file: string; title: string }> };
    expect(meta.pages).toContainEqual({ file: "principles.md", title: "Principles" });

    const index = readRepoFile("docs", "index.md");
    expect(index).toContain("[Principles](principles.md)");

    const pkg = JSON.parse(readRepoFile("package.json")) as { files: string[] };
    expect(pkg.files).toContain("docs/principles.md");

    const surface = JSON.parse(readRepoFile("scripts", "runtime-surface.json")) as { files: string[] };
    expect(surface.files).toContain("docs/principles.md");
  });
});

describe("skill references to canonical principles and proof-vs-approval", () => {
  for (const skillName of ["build-a-team", "design-a-workflow"]) {
    it(`skills/${skillName}/SKILL.md references docs/principles.md without duplicating it and enforces operator-reserved approvals`, () => {
      const content = readRepoFile("skills", skillName, "SKILL.md");
      expect(content).toContain("../../docs/principles.md");
      expect(content).not.toContain("> **Successful vs optimal.**");
      expect(content).not.toContain("> **Anti-patterns:**");
      expect(content).toMatch(/automated proof everywhere/i);
      expect(content).toMatch(/operator explicitly reserves/i);
      expect(content).not.toContain("Add an `approval` gate on publish/risky steps");
      expect(content).not.toContain('Adds optional `approval: { prompt: "..." }` on risky, destructive, or publish steps');
      expect(content).not.toContain("independent verifier + approval gate before publish/destructive steps");
    });
  }
});

describe("skills/journal-run", () => {
  it("has valid frontmatter, references docs/principles.md, reconciles gateway usage, and defines all 4 friction axes", () => {
    const skillPath = path.join(ROOT, "skills", "journal-run", "SKILL.md");
    expect(fs.existsSync(skillPath)).toBe(true);
    const content = fs.readFileSync(skillPath, "utf8");
    const frontmatter = parseFrontmatter(content);

    expect(frontmatter.name).toBe("journal-run");
    expect(frontmatter.description?.length ?? 0).toBeGreaterThanOrEqual(40);
    expect(frontmatter.description).toMatch(/journal this run/i);
    expect(frontmatter.description).toMatch(/benchmark this run/i);

    expect(content).toContain("../../docs/principles.md");
    expect(content).not.toContain("> **Successful vs optimal.**");

    expect(content).toContain("usage.cost");
    expect(content).toContain("sessions.usage");
    expect(content).toMatch(/clawsquads ledger/i);
    expect(content).toMatch(/child-session attribution/i);
    expect(content).toMatch(/`unknown`/);

    expect(content).toContain("`layer`");
    for (const val of ["`workflow`", "`tool`", "`plugin`", "`gap`"]) {
      expect(content).toContain(val);
    }
    expect(content).toContain("`class`");
    for (const val of ["`success`", "`optimal`"]) {
      expect(content).toContain(val);
    }
    expect(content).toContain("`principle`");
    expect(content).toContain("`none`");
    expect(content).toContain("`reach`");
    for (const val of ["`one-squad`", "`every-user`"]) {
      expect(content).toContain(val);
    }
  });

  it("ships complete run-entry, benchmark-row, and owner-report templates", () => {
    const runEntry = readRepoFile("skills", "journal-run", "templates", "run-entry.md");
    for (const heading of [
      "## Result",
      "## Unit Count Reconciliation",
      "## Cost & Token Reconciliation",
      "## Orchestration",
      "## What Worked",
      "## Friction Items",
      "## Fixes Applied",
      "## Decisions Made",
    ]) {
      expect(runEntry).toContain(heading);
    }
    expect(runEntry).toContain("usage.cost");
    expect(runEntry).toContain("sessions.usage");

    const benchmarkRow = readRepoFile("skills", "journal-run", "templates", "benchmark-row.md");
    for (const column of [
      "Date",
      "Squad",
      "Workflow",
      "Duration",
      "Units",
      "Sustained Units/hr",
      "Peak Units/hr",
      "Replays",
      "Total Cost",
      "Cost/Unit",
      "Supervisor Cost",
      "Gate Pass Rate",
    ]) {
      expect(benchmarkRow).toContain(column);
    }

    const ownerReport = readRepoFile("skills", "journal-run", "templates", "owner-report.md");
    expect(ownerReport).toContain("## Sanitization Checklist");
    expect(ownerReport).toMatch(/personal filesystem paths/i);
    expect(ownerReport).toMatch(/handles/i);
    expect(ownerReport).toMatch(/email/i);
    expect(ownerReport).toMatch(/secrets/i);
    expect(ownerReport).toMatch(/company names/i);
    expect(ownerReport).toMatch(/private payloads/i);
  });
});
