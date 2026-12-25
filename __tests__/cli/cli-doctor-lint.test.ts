import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { cliHarness } from "../helpers/cli-harness.js";
import { alpha, beta, host } from "../helpers/cli-fixtures.js";

const roots: string[] = [];
afterEach(async () => {
  process.exitCode = undefined;
  while (roots.length) {
    const root = roots.pop();
    if (root) await fs.rm(root, { recursive: true, force: true });
  }
});

const solo = {
  coordinator: { id: "lark", role: "planner", identity: { emoji: "🧭" } },
  specialists: [{ id: "moss", role: "builder", domain: "delivery", identity: { emoji: "🔨" } }],
};

/** A squads home holding `squad-alpha`, which the method approves, and whatever `extra` adds. */
async function squadsHome(extra: Record<string, Record<string, unknown>> = {}): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-doctor-lint-")));
  roots.push(root);
  for (const [id, manifest] of Object.entries({ "squad-alpha": alpha, ...extra })) {
    const dir = path.join(root, id);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, "squad.json"),
      JSON.stringify({ schemaVersion: 1, id, sharedDir: path.join(dir, "shared"), privateRoot: path.join(dir, "private"), ...manifest }),
    );
  }
  return root;
}

describe("clawsquads doctor --lint", () => {
  it("checks every squad in the home and prints findings in the host's lint shape", async () => {
    const squadsDir = await squadsHome({ "squad-beta": beta });
    const out: unknown[] = [];
    const cli = cliHarness({ writeJson: (value) => out.push(value), runClawCommand: host }, { squadsDir });
    await cli.run("clawsquads doctor", { lint: true, json: true, only: ["clawsquads/coordinator-role"] });
    expect(out).toEqual([
      {
        ok: false,
        checksRun: 1,
        checksSkipped: expect.any(Number),
        findings: [
          {
            checkId: "clawsquads/coordinator-role",
            severity: "error",
            message: "the coordinator has no role",
            source: "clawsquads",
            path: path.join(squadsDir, "squad-beta", "squad.json"),
            target: "squad-beta",
            fixHint: 'set coordinator.role, e.g. "planner"',
            details: { field: "coordinator.role" },
          },
        ],
        build: expect.objectContaining({ version: expect.any(String) }),
      },
    ]);
    expect(process.exitCode).toBe(1);
  });

  it("human mode prints one line per finding and a summary", async () => {
    const squadsDir = await squadsHome({ "squad-beta": beta });
    const cli = cliHarness({ writeJson: () => {}, runClawCommand: host }, { squadsDir });
    await cli.run("clawsquads doctor", { lint: true, only: ["clawsquads/coordinator-role"] });
    expect(cli.logs).toEqual([
      'error clawsquads/coordinator-role squad-beta: the coordinator has no role (set coordinator.role, e.g. "planner")',
      "doctor --lint: 1 check(s) run over 2 squad(s), 1 finding(s)",
    ]);
  });

  it.each(["single", "lint", "all"])("checks bound skills relative to the manifest in %s mode", async (mode) => {
    const squadsDir = await squadsHome({
      "squad-alpha": {
        ...alpha,
        ephemerals: [
          { id: "scout", purpose: "Survey", skills: ["skills/local/SKILL.md", "skills/missing/SKILL.md"] },
        ],
      },
    });
    const manifest = path.join(squadsDir, "squad-alpha", "squad.json");
    const localSkill = path.join(path.dirname(manifest), "skills", "local");
    await fs.mkdir(localSkill, { recursive: true });
    await fs.writeFile(path.join(localSkill, "SKILL.md"), "Inspect the workspace.");
    const out: unknown[] = [];
    const cli = cliHarness({ writeJson: (value) => out.push(value), runClawCommand: host }, { squadsDir });
    if (mode === "single") {
      await expect(cli.run("clawsquads doctor", { manifest, json: true })).rejects.toThrow(/doctor: \d+ error/);
    } else {
      await cli.run("clawsquads doctor", {
        [mode]: true, json: true, only: ["clawsquads/ephemeral-skill-missing"],
        ...(mode === "lint" ? { manifest } : {}),
      });
    }
    const result = out[0] as { findings: { code?: string; checkId?: string; message: string }[] };
    const missing = result.findings.filter((finding) =>
      finding.code === "ephemeral-skill-missing" || finding.checkId === "clawsquads/ephemeral-skill-missing",
    );
    expect(missing.map((finding) => finding.message)).toEqual([expect.stringContaining("skills/missing/SKILL.md")]);
    expect(missing[0]!.message).not.toContain("skills/local/SKILL.md");
  });

  it("a warning fails the run at the default threshold and passes at --severity-min error", async () => {
    const squadsDir = await squadsHome({ "squad-solo": solo });
    const out: unknown[] = [];
    const cli = cliHarness({ writeJson: (value) => out.push(value), runClawCommand: host }, { squadsDir });
    const only = ["clawsquads/specialist-count"];
    await cli.run("clawsquads doctor", { lint: true, json: true, squad: "squad-solo", only });
    expect(out[0]).toMatchObject({
      ok: false,
      findings: [{ checkId: "clawsquads/specialist-count", severity: "warning", target: "squad-solo" }],
    });
    expect(process.exitCode).toBe(1);
    process.exitCode = undefined;
    await cli.run("clawsquads doctor", { lint: true, json: true, squad: "squad-solo", only, severityMin: "error" });
    expect(out[1]).toMatchObject({ ok: true, checksRun: 1, findings: [] });
    expect(process.exitCode).toBeUndefined();
  });

  it("rejects an unknown --severity-min", async () => {
    const squadsDir = await squadsHome();
    const cli = cliHarness({ writeJson: () => {}, runClawCommand: host }, { squadsDir });
    await expect(cli.run("clawsquads doctor", { lint: true, severityMin: "loud" })).rejects.toThrow("Invalid --severity-min: loud");
  });

  it.each(["all", "squad", "manifest"])("an unparsed manifest is an error finding when selected by %s", async (selection) => {
    const squadsDir = await squadsHome();
    await fs.mkdir(path.join(squadsDir, "squad-bad"), { recursive: true });
    const manifest = path.join(squadsDir, "squad-bad", "squad.json");
    await fs.writeFile(manifest, "{ not json");
    const target = selection === "squad" ? { squad: "squad-bad" } : selection === "manifest" ? { manifest } : {};
    const out: unknown[] = [];
    const cli = cliHarness({ writeJson: (value) => out.push(value), runClawCommand: host }, { squadsDir });
    await cli.run("clawsquads doctor", { ...target, lint: true, json: true, only: ["clawsquads/manifest-readable"] });
    expect(out[0]).toMatchObject({
      ok: false,
      checksRun: 1,
      findings: [
        {
          checkId: "clawsquads/manifest-readable",
          severity: "error",
          target: "squad-bad",
          path: manifest,
        },
      ],
    });
    expect(process.exitCode).toBe(1);
  });
});
