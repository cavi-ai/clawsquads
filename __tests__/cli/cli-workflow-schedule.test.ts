// `clawsquads workflow schedule|unschedule`: a squad workflow on the host's own Automations.
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";

import { workflowScheduleKey, workflowStartArgs } from "../../src/cli/commands/cmd-workflow-schedule.js";
import { workflowStartRequest } from "../../src/cli/commands/cmd-workflow-runs.js";
import { openclawCliArgv, type ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { cliHarness } from "../helpers/cli-harness.js";

const OPENCLAW_BIN = path.resolve(__dirname, "..", "..", "node_modules", ".bin", "openclaw");
const KEY = "clawsquads:workflow:ds-squad:weekly";
const roots: string[] = [];
afterEach(async () => {
  process.exitCode = undefined;
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

type Job = { id: string; declarationKey?: string; name?: string; enabled?: boolean };
const ok = (stdout = ""): ClawCommandResult => ({ code: 0, stdout, stderr: "" });

/** The host's automations as the CLI answers for them: add keeps one job per declaration key. */
function hostAutomations(jobs: Job[] = [], refuse: Partial<Record<"add" | "list" | "rm", string>> = {}) {
  const calls: string[][] = [];
  const run = async (args: string[]): Promise<ClawCommandResult> => {
    calls.push(args);
    const verb = args[1] as "add" | "list" | "rm";
    if (args[0] !== "automations") return { code: 1, stdout: "", stderr: `unexpected ${args.join(" ")}` };
    if (refuse[verb]) return { code: 1, stdout: "", stderr: `[plugins] loaded\n${refuse[verb]}` };
    if (verb === "list") return ok(`state notice\n${JSON.stringify({ jobs })}`);
    if (verb === "add") {
      const declarationKey = args[args.indexOf("--declaration-key") + 1];
      const kept = jobs.find((job) => job.declarationKey === declarationKey);
      const job = kept ?? { id: `job-${jobs.length + 1}`, declarationKey, enabled: true };
      job.name = args[args.indexOf("--name") + 1];
      if (!kept) jobs.push(job);
      if (args.includes("--disabled")) job.enabled = false;
      return ok(JSON.stringify({ job: { ...job, enabled: job.enabled !== false } }));
    }
    jobs.splice(jobs.findIndex((job) => job.id === args[2]), 1);
    return ok("{}");
  };
  return { run, calls, jobs };
}

async function setup(host = hostAutomations(), cliArgv?: (args: readonly string[]) => string[] | undefined, hostConfig?: Record<string, unknown>) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "cli-wf-schedule-")));
  roots.push(root);
  const squadsDir = path.join(root, "squads");
  const manifestPath = path.join(squadsDir, "ds-squad", "squad.json");
  await fs.mkdir(path.dirname(manifestPath), { recursive: true });
  await fs.writeFile(
    manifestPath,
    JSON.stringify({
      schemaVersion: 1,
      id: "ds-squad",
      sharedDir: path.join(root, "shared"),
      privateRoot: path.join(root, "private"),
      coordinator: { id: "ds-lead", role: "coordinator" },
      specialists: [],
      workflows: [{ id: "weekly", name: "Weekly report", steps: [{ id: "pull", title: "Pull the numbers", runner: "ds-lead" }] }],
    }),
  );
  const out: unknown[] = [];
  const cli = cliHarness({ writeJson: (value) => out.push(value), registry: createSquadRegistry({ squadsDir }), runClawCommand: host.run, ...(cliArgv ? { cliArgv } : {}) }, { squadsDir }, hostConfig);
  return { cli, out, host };
}

const startCommand = JSON.stringify([process.execPath, process.argv[1], "clawsquads", "workflow", "run", "--squad", "ds-squad", "--workflow", "weekly", "--engine", "workboard"]);

describe("workflow schedule", () => {
  it("delegates the scheduled Workboard run to the gateway's scoped start method", () => {
    expect(workflowStartRequest("ds-squad", "weekly")).toEqual([
      "clawsquads.workflow.start", { json: true, timeout: "120000" }, { squadId: "ds-squad", workflowId: "weekly" },
      { progress: false, scopes: ["operator.write"] },
    ]);
  });

  it("saves one host automation whose command starts the workflow on the board", async () => {
    const { cli, out, host } = await setup();
    await cli.run("clawsquads workflow schedule", { squad: "ds-squad", workflow: "weekly", cron: "0 9 * * 1-5", tz: "America/New_York", json: true });
    expect(host.calls).toEqual([
      [
        "automations", "add",
        "--name", "ClawSquads: weekly in ds-squad",
        "--description", "Starts workflow weekly of squad ds-squad on the board.",
        "--declaration-key", KEY,
        "--command-argv", startCommand,
        "--no-deliver", "--json",
        "--cron", "0 9 * * 1-5", "--tz", "America/New_York",
      ],
    ]);
    expect(out).toEqual([
      { ok: true, squad: "ds-squad", workflowId: "weekly", declarationKey: KEY, schedule: "cron 0 9 * * 1-5 (America/New_York)", enabled: true, automationId: "job-1" },
    ]);
    expect(workflowScheduleKey("ds-squad", "weekly")).toBe(KEY);
    expect(workflowStartArgs("ds-squad", "weekly").slice(0, 3)).toEqual(["clawsquads", "workflow", "run"]);
  });

  it("scheduling again keeps the one automation and gives it the new time", async () => {
    const { cli, out, host } = await setup(hostAutomations([{ id: "job-7", declarationKey: KEY }, { id: "job-8", declarationKey: "backup:git" }]));
    await cli.run("clawsquads workflow schedule", { squad: "ds-squad", workflow: "weekly", every: "6h", json: true });
    expect(host.calls[0]!.slice(-2)).toEqual(["--every", "6h"]);
    expect(host.jobs.map((job) => job.id)).toEqual(["job-7", "job-8"]);
    expect(out).toEqual([expect.objectContaining({ ok: true, schedule: "every 6h", automationId: "job-7" })]);
  });

  it("takes one start at a time, and saves a schedule switched off", async () => {
    const { cli, out, host } = await setup();
    await cli.run("clawsquads workflow schedule", { squad: "ds-squad", workflow: "weekly", at: "2027-01-04T09:00:00", tz: "Europe/Lisbon", disabled: true, json: true });
    expect(host.calls[0]!.slice(-5)).toEqual(["--at", "2027-01-04T09:00:00", "--tz", "Europe/Lisbon", "--disabled"]);
    expect(out).toEqual([expect.objectContaining({ ok: true, schedule: "once at 2027-01-04T09:00:00 (Europe/Lisbon)", enabled: false })]);
  });

  it("says an automation that was switched off stays off, and how to switch it on", async () => {
    const { cli, out } = await setup(hostAutomations([{ id: "job-7", declarationKey: KEY, enabled: false }]));
    await cli.run("clawsquads workflow schedule", { squad: "ds-squad", workflow: "weekly", every: "2h", json: true });
    expect(out).toEqual([expect.objectContaining({ ok: true, schedule: "every 2h", enabled: false, automationId: "job-7" })]);
    await cli.run("clawsquads workflow schedule", { squad: "ds-squad", workflow: "weekly", every: "2h" });
    expect(cli.logs.slice(0, 2)).toEqual([
      "scheduled weekly of ds-squad: every 2h, switched off (automation job-7)",
      "It was switched off before and stays off. Switch it on with: openclaw automations enable job-7",
    ]);
  });

  it("says what was scheduled in plain lines without --json", async () => {
    const { cli, out } = await setup();
    await cli.run("clawsquads workflow schedule", { squad: "ds-squad", workflow: "weekly", cron: "0 9 * * 1" });
    expect(cli.logs).toEqual([
      "scheduled weekly of ds-squad: cron 0 9 * * 1 (automation job-1)",
      "Each start puts the workflow's steps on the board with no model call. Edit or pause it in the host's Automations.",
    ]);
    expect(out).toEqual([]);
  });

  it("refuses a time it cannot read as one schedule, before it calls the host", async () => {
    const { cli, out, host } = await setup();
    await cli.run("clawsquads workflow schedule", { squad: "ds-squad", workflow: "weekly", json: true });
    await cli.run("clawsquads workflow schedule", { squad: "ds-squad", workflow: "weekly", cron: "0 9 * * 1", every: "6h", json: true });
    await cli.run("clawsquads workflow schedule", { squad: "ds-squad", workflow: "weekly", every: "6h", tz: "UTC", json: true });
    await cli.run("clawsquads workflow schedule", { squad: "ds-squad", workflow: "weekly", cron: "0 9 * * 1", tz: "   ", json: true });
    await cli.run("clawsquads workflow schedule", { squad: "ds-squad", workflow: "weekly", every: "6h", cron: " ", json: true });
    const once = { ok: false, errors: ["pass exactly one of --cron <expr>, --every <duration> or --at <when>"] };
    expect(out).toEqual([
      once,
      once,
      { ok: false, errors: ["--tz goes with --cron or --at"] },
      { ok: false, errors: ["--tz must not be blank"] },
      { ok: false, errors: ["--cron must not be blank"] },
    ]);
    expect(host.calls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it("refuses a squad or a workflow that is not there", async () => {
    const { cli, out, host } = await setup();
    await cli.run("clawsquads workflow schedule", { squad: "nope", workflow: "weekly", every: "6h", json: true });
    await cli.run("clawsquads workflow schedule", { squad: "ds-squad", workflow: "monthly", every: "6h", json: true });
    expect(out).toEqual([
      { ok: false, errors: ['no squad "nope" in the squads home (squads: ds-squad)'] },
      { ok: false, errors: ['no workflow "monthly" in squad ds-squad'] },
    ]);
    expect(host.calls).toEqual([]);
  });

  it("passes on the host's reason when it does not save the automation", async () => {
    const { cli, out, host } = await setup(hostAutomations([], { add: "missing scope: operator.admin" }));
    await cli.run("clawsquads workflow schedule", { squad: "ds-squad", workflow: "weekly", every: "6h", json: true });
    expect(out).toEqual([{ ok: false, errors: ["the host did not schedule weekly: missing scope: operator.admin"] }]);
    expect(host.calls).toHaveLength(1);
    expect(process.exitCode).toBe(1);
  });

  it("refuses when it cannot tell which CLI to run", async () => {
    const { cli, out, host } = await setup(hostAutomations(), () => undefined);
    await cli.run("clawsquads workflow schedule", { squad: "ds-squad", workflow: "weekly", every: "6h", json: true });
    expect(out).toEqual([{ ok: false, errors: ["cannot locate the OpenClaw CLI entry to schedule (process.argv[1] is empty)"] }]);
    expect(host.calls).toEqual([]);
  });

  it("refuses to schedule a workflow whose runner was deleted from the host agent config", async () => {
    const { cli, out, host } = await setup(hostAutomations(), undefined, { agents: { entries: { other: {} } } });
    await cli.run("clawsquads workflow schedule", { squad: "ds-squad", workflow: "weekly", every: "6h", json: true });
    expect(out).toEqual([
      {
        ok: false,
        errors: [expect.stringContaining('step pull: Agent "ds-lead" is no longer configured in OpenClaw')],
      },
    ]);
    expect(host.calls).toEqual([]);
    expect(process.exitCode).toBe(1);
  });
});

describe("openclawCliArgv", () => {
  it("runs the same entry with the caller's profile", () => {
    expect(openclawCliArgv(["workboard", "list"], ["node", "/opt/oc/openclaw.mjs", "--profile", "rig", "clawsquads"], "/usr/bin/node")).toEqual([
      "/usr/bin/node", "/opt/oc/openclaw.mjs", "--profile", "rig", "workboard", "list",
    ]);
    expect(openclawCliArgv(["x"], ["node", "/opt/oc/openclaw.mjs", "--profile=lab"], "/usr/bin/node")).toEqual(["/usr/bin/node", "/opt/oc/openclaw.mjs", "--profile", "lab", "x"]);
    expect(openclawCliArgv(["x"], ["node", "/opt/oc/openclaw.mjs"], "/usr/bin/node")).toEqual(["/usr/bin/node", "/opt/oc/openclaw.mjs", "x"]);
    expect(openclawCliArgv(["x"], ["node"], "/usr/bin/node")).toBeUndefined();
  });
});

describe("workflow unschedule", () => {
  it("removes the workflow's automation and leaves every other one", async () => {
    const { cli, out, host } = await setup(hostAutomations([{ id: "job-7", declarationKey: KEY }, { id: "job-8", declarationKey: "clawsquads:workflow:ds-squad:monthly" }, { id: "job-9" }]));
    await cli.run("clawsquads workflow unschedule", { squad: "ds-squad", workflow: "weekly", json: true });
    expect(host.calls).toEqual([["automations", "list", "--all", "--json"], ["automations", "rm", "job-7"]]);
    expect(host.jobs.map((job) => job.id)).toEqual(["job-8", "job-9"]);
    expect(out).toEqual([{ ok: true, squad: "ds-squad", workflowId: "weekly", removed: ["job-7"] }]);
  });

  it("says so when the workflow has no schedule, also for a workflow the squad no longer has", async () => {
    const { cli, out, host } = await setup(hostAutomations([{ id: "job-9" }]));
    await cli.run("clawsquads workflow unschedule", { squad: "ds-squad", workflow: "retired", json: true });
    await cli.run("clawsquads workflow unschedule", { squad: "ds-squad", workflow: "retired" });
    expect(out).toEqual([{ ok: true, squad: "ds-squad", workflowId: "retired", removed: [] }]);
    expect(cli.logs).toEqual(["retired in ds-squad has no schedule"]);
    expect(host.calls.every((call) => call[1] === "list")).toBe(true);
  });

  it("passes on the host's reason when the list or the removal fails", async () => {
    const down = await setup(hostAutomations([{ id: "job-7", declarationKey: KEY }], { list: "gateway closed" }));
    await down.cli.run("clawsquads workflow unschedule", { squad: "ds-squad", workflow: "weekly", json: true });
    expect(down.out).toEqual([{ ok: false, errors: ["the host did not list its automations: gateway closed"] }]);
    const held = await setup(hostAutomations([{ id: "job-7", declarationKey: KEY }], { rm: "missing scope: operator.admin" }));
    await held.cli.run("clawsquads workflow unschedule", { squad: "ds-squad", workflow: "weekly", json: true });
    expect(held.out).toEqual([{ ok: false, errors: ["the host did not remove automation job-7: missing scope: operator.admin"] }]);
    expect(held.host.jobs).toHaveLength(1);
  });
});

describe("the host's automations CLI", () => {
  it("has every command and flag that schedule and unschedule send", async () => {
    const { cli, host } = await setup(hostAutomations([{ id: "job-7", declarationKey: KEY }]));
    await cli.run("clawsquads workflow schedule", { squad: "ds-squad", workflow: "weekly", cron: "0 9 * * 1", tz: "UTC", disabled: true, json: true });
    await cli.run("clawsquads workflow schedule", { squad: "ds-squad", workflow: "weekly", every: "6h", json: true });
    await cli.run("clawsquads workflow schedule", { squad: "ds-squad", workflow: "weekly", at: "2027-01-04T09:00:00Z", json: true });
    await cli.run("clawsquads workflow unschedule", { squad: "ds-squad", workflow: "weekly", json: true });
    const sent = new Map<string, Set<string>>();
    for (const [, verb, ...rest] of host.calls) {
      const flags = sent.get(verb!) ?? new Set<string>();
      for (const arg of rest) if (arg.startsWith("--")) flags.add(arg);
      sent.set(verb!, flags);
    }
    expect([...sent.keys()].sort()).toEqual(["add", "list", "rm"]);
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "cli-wf-schedule-host-")));
    roots.push(root);
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "NODE_ENV" && !key.startsWith("VITEST")));
    for (const [verb, flags] of sent) {
      const { stdout } = await promisify(execFile)(OPENCLAW_BIN, ["automations", verb, "--help"], {
        env: { ...env, OPENCLAW_STATE_DIR: root, OPENCLAW_CONFIG_PATH: path.join(root, "openclaw.json") },
      });
      expect(stdout, verb).toMatch(/^Usage: openclaw \S+ /m);
      for (const flag of flags) expect(stdout, `${verb} ${flag}`).toMatch(new RegExp(`^\\s+${flag}(\\s|$)`, "m"));
      if (verb === "rm") expect(stdout).toMatch(/^Usage: .* <id>$/m);
    }
  }, 120_000);
});
