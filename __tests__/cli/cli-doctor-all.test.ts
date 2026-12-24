import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { currentBuildInfo } from "../../src/build-info.js";
import type { ClawsquadsCliDeps } from "../../src/cli.js";
import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { cliHarness } from "../helpers/cli-harness.js";
import { alpha, beta } from "../helpers/cli-fixtures.js";

const roots: string[] = [];
afterEach(async () => {
  process.exitCode = undefined;
  while (roots.length) {
    const root = roots.pop();
    if (root) await fs.rm(root, { recursive: true, force: true });
  }
});

async function tmp(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-doctor-all-")));
  roots.push(root);
  return root;
}

/** A squads home holding `squad-alpha`, which the method approves, and whatever `extra` adds. */
async function squadsHome(extra: Record<string, Record<string, unknown>> = {}): Promise<string> {
  const root = await tmp();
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

const BUILD = currentBuildInfo();
const CONSENT = "plugins.entries.clawsquads.hooks.allowConversationAccess";
const consented = { plugins: { entries: { clawsquads: { hooks: { allowConversationAccess: true } } } } };
type Answer = { code: number; stdout: string; stderr: string };

/** The host CLI: what each squad's context reads, the plugin list and the gateway's squad status. */
function host(over: { plugins?: Record<string, boolean | undefined>; pluginList?: Answer; gateway?: Answer; hooks?: string } = {}): ClawCommandRunner {
  const plugins = Object.entries({ workboard: true, lobster: true, ...over.plugins }).filter(([, enabled]) => typeof enabled === "boolean");
  return async (args) => {
    if (args[0] === "agents") return { code: 0, stdout: "[]", stderr: "" };
    if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [{ key: "acme/one", available: true }] }), stderr: "" };
    if (args[0] === "config" && args[1] === "get" && args[2] === "agents.entries") return { code: 0, stdout: "{}", stderr: "" };
    if (args[0] === "config" && args[1] === "get" && args[2] === "plugins.entries.clawsquads.hooks") return { code: 0, stdout: over.hooks ?? '{"allowConversationAccess":true}', stderr: "" };
    if (args[0] === "plugins" && args[1] === "list") {
      return over.pluginList ?? { code: 0, stdout: JSON.stringify({ plugins: plugins.map(([id, enabled]) => ({ id, enabled, status: enabled ? "loaded" : "disabled" })) }), stderr: "" };
    }
    if (args[0] === "gateway" && args[1] === "call" && args[2] === "clawsquads.squad.status") {
      return over.gateway ?? { code: 0, stdout: JSON.stringify({ squad: null, squads: [], build: BUILD }), stderr: "" };
    }
    return { code: 1, stdout: "", stderr: `unexpected ${args.join(" ")}` };
  };
}

const noWrite: NonNullable<ClawsquadsCliDeps["mutateConfig"]> = async () => {
  throw new Error("doctor wrote the config without --fix");
};

describe("clawsquads doctor --all", () => {
  it("checks the install and every squad in one run", async () => {
    const squadsDir = await squadsHome({ "squad-beta": beta });
    const out: unknown[] = [];
    const cli = cliHarness({ writeJson: (value) => out.push(value), runClawCommand: host({ plugins: { workboard: false } }), mutateConfig: noWrite }, { squadsDir }, consented);
    await cli.run("clawsquads doctor", { all: true, json: true, only: ["clawsquads/hooks-consent", "clawsquads/plugin-workboard", "clawsquads/coordinator-role"] });
    expect(out).toEqual([
      {
        ok: false,
        checksRun: 3,
        checksSkipped: expect.any(Number),
        squads: 2,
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
          {
            checkId: "clawsquads/plugin-workboard",
            severity: "warning",
            source: "clawsquads",
            target: "install",
            message: "the workboard plugin is off, so squads cannot hand out cards, run workflows or record tasks",
            fixHint: "clawsquads doctor --all --fix, or openclaw plugins enable workboard; then restart the gateway",
            details: { state: "off" },
          },
        ],
        fixes: [],
        build: expect.objectContaining({ version: expect.any(String) }),
      },
    ]);
    expect(process.exitCode).toBe(1);
  });

  it("prints one aligned table, the worst first, each fix under its finding, then a summary", async () => {
    const squadsDir = await squadsHome({ "squad-beta": beta });
    const cli = cliHarness({ writeJson: () => {}, runClawCommand: host({ plugins: { workboard: false } }), mutateConfig: noWrite }, { squadsDir });
    await cli.run("clawsquads doctor", { all: true, only: ["clawsquads/hooks-consent", "clawsquads/plugin-workboard", "clawsquads/coordinator-role"] });
    expect(cli.logs).toEqual([
      "Severity  Check                        Where       Finding",
      "error     clawsquads/coordinator-role  squad-beta  the coordinator has no role",
      "          fix: set coordinator.role, e.g. \"planner\"",
      "warning   clawsquads/hooks-consent     install     plugins.entries.clawsquads.hooks.allowConversationAccess is not set, so the host will not run this plugin's Workshop and skill hooks",
      "          fix: clawsquads doctor --all --fix, or openclaw config set plugins.entries.clawsquads.hooks.allowConversationAccess true",
      "warning   clawsquads/plugin-workboard  install     the workboard plugin is off, so squads cannot hand out cards, run workflows or record tasks",
      "          fix: clawsquads doctor --all --fix, or openclaw plugins enable workboard; then restart the gateway",
      "doctor --all: 3 check(s) run over the install and 2 squad(s): 1 error(s), 2 warning(s)",
    ]);
  });

  it("reports the consent flag once for the install, not once per squad", async () => {
    const squadsDir = await squadsHome({ "squad-beta": beta });
    const out: Array<{ findings: Array<{ checkId: string; target?: string }> }> = [];
    const cli = cliHarness({ writeJson: (value) => out.push(value as (typeof out)[number]), runClawCommand: host({ hooks: "{}" }), mutateConfig: noWrite }, { squadsDir });
    await cli.run("clawsquads doctor", { all: true, json: true });
    const consent = out[0]!.findings.filter((finding) => finding.checkId.includes("hooks-consent"));
    expect(consent).toEqual([expect.objectContaining({ checkId: "clawsquads/hooks-consent", target: "install" })]);
    expect(out[0]!.findings.some((finding) => finding.target === "squad-beta")).toBe(true);
  });

  it("--fix sets the config keys the findings name, reports each change and leaves the rest of the config alone", async () => {
    const squadsDir = await squadsHome();
    const hostConfig = { plugins: { entries: { clawsquads: { enabled: true } } }, gateway: { port: 19000 } };
    const draft = JSON.parse(JSON.stringify(hostConfig)) as Record<string, unknown>;
    let writes = 0;
    const out: unknown[] = [];
    const cli = cliHarness(
      {
        writeJson: (value) => out.push(value),
        runClawCommand: host({ plugins: { workboard: false, lobster: false } }),
        mutateConfig: async (params) => {
          writes += 1;
          await params.mutate(draft as never, {} as never);
          return { changed: true } as never;
        },
      },
      { squadsDir },
      hostConfig,
    );
    const only = ["clawsquads/hooks-consent", "clawsquads/plugin-workboard", "clawsquads/plugin-lobster"];
    await cli.run("clawsquads doctor", { all: true, fix: true, json: true, only });
    expect(draft).toEqual({
      plugins: { entries: { clawsquads: { enabled: true, hooks: { allowConversationAccess: true } }, workboard: { enabled: true }, lobster: { enabled: true } } },
      gateway: { port: 19000 },
    });
    expect(writes).toBe(1);
    expect(hostConfig).toEqual({ plugins: { entries: { clawsquads: { enabled: true } } }, gateway: { port: 19000 } });
    expect(out[0]).toMatchObject({
      ok: true,
      checksRun: 3,
      findings: [],
      fixes: [
        { checkId: "clawsquads/hooks-consent", changes: [`Set ${CONSENT} to true: the host runs this plugin's Workshop and skill hooks`] },
        { checkId: "clawsquads/plugin-workboard", changes: ["Set plugins.entries.workboard.enabled to true: squads hand out cards and run workflows through Workboard; restart the gateway to load it"] },
        { checkId: "clawsquads/plugin-lobster", changes: ["Set plugins.entries.lobster.enabled to true: members granted the lobster tool run pipelines through Lobster; restart the gateway to load it"] },
      ],
    });
    expect(process.exitCode).toBeUndefined();
  });

  it("--fix respects conversation consent and plugin restrictions in the current config", async () => {
    const squadsDir = await squadsHome();
    const out: unknown[] = [];
    const cfg = { plugins: { deny: ["workboard"], entries: { clawsquads: { hooks: { allowConversationAccess: false } } } } };
    const only = ["clawsquads/hooks-consent", "clawsquads/plugin-workboard"];
    await cliHarness({
      writeJson: (value) => out.push(value),
      runClawCommand: host({ plugins: { workboard: false } }),
      mutateConfig: noWrite,
    }, { squadsDir }, cfg).run("clawsquads doctor", { all: true, fix: true, json: true, only });
    expect(out[0]).toMatchObject({
      fixes: [],
      findings: [
        { checkId: "clawsquads/hooks-consent", message: expect.stringContaining("does not grant access") },
        { checkId: "clawsquads/plugin-workboard", message: expect.stringContaining("plugins.deny") },
      ],
    });

    const draft = structuredClone(cfg);
    await cliHarness({
      writeJson: (value) => out.push(value),
      runClawCommand: host({ plugins: { workboard: false } }),
      mutateConfig: async (params) => {
        await params.mutate(draft as never, {} as never);
        return { changed: false } as never;
      },
    }, { squadsDir }).run("clawsquads doctor", { all: true, fix: true, json: true, only });
    expect(out[1]).toMatchObject({ fixes: [], findings: [{ checkId: only[0] }, { checkId: only[1] }] });
    expect(draft).toEqual(cfg);
  });

  it("--fix prints each change and counts it in the summary, and repairs only the checks that ran", async () => {
    const squadsDir = await squadsHome();
    const draft: Record<string, unknown> = {};
    const cli = cliHarness(
      {
        writeJson: () => {},
        runClawCommand: host({ plugins: { workboard: false, lobster: false } }),
        mutateConfig: async (params) => {
          await params.mutate(draft as never, {} as never);
          return { changed: true } as never;
        },
      },
      { squadsDir },
    );
    await cli.run("clawsquads doctor", { all: true, fix: true, only: ["clawsquads/plugin-workboard"] });
    expect(cli.logs).toEqual([
      "fixed clawsquads/plugin-workboard: Set plugins.entries.workboard.enabled to true: squads hand out cards and run workflows through Workboard; restart the gateway to load it",
      "doctor --all: 1 check(s) run over the install and 1 squad(s): 0 error(s), 0 warning(s), 1 fixed",
    ]);
    expect(draft).toEqual({ plugins: { entries: { workboard: { enabled: true } } } });
  });

  it("lists install findings before squad findings of the same severity", async () => {
    const squadsDir = await squadsHome();
    const out: Array<{ findings: Array<{ checkId: string; target?: string }> }> = [];
    const cli = cliHarness({ writeJson: (value) => out.push(value as (typeof out)[number]), runClawCommand: host({ plugins: { workboard: false } }), mutateConfig: noWrite }, { squadsDir });
    await cli.run("clawsquads doctor", { all: true, json: true, only: ["clawsquads/no-profile", "clawsquads/plugin-workboard"] });
    expect(out[0]!.findings.map((finding) => `${finding.checkId} ${finding.target}`)).toEqual(["clawsquads/plugin-workboard install", "clawsquads/no-profile squad-alpha"]);
  });

  it("takes the per-squad consent check id as the install check", async () => {
    const squadsDir = await squadsHome({ "squad-beta": beta });
    const out: unknown[] = [];
    const cli = cliHarness({ writeJson: (value) => out.push(value), runClawCommand: host({ hooks: "{}" }), mutateConfig: noWrite }, { squadsDir });
    await cli.run("clawsquads doctor", { all: true, json: true, only: ["clawsquads/hooks-consent-missing"] });
    expect(out[0]).toMatchObject({ ok: true, checksRun: 1, findings: [{ checkId: "clawsquads/hooks-consent", severity: "warning", target: "install" }] });
    expect((out[0] as { findings: unknown[] }).findings).toHaveLength(1);
    await cli.run("clawsquads doctor", { all: true, json: true, skip: ["clawsquads/hooks-consent-missing"], severityMin: "info" });
    expect((out[1] as { findings: Array<{ checkId: string }> }).findings.filter((finding) => finding.checkId.includes("hooks-consent"))).toEqual([]);
  });

  it("reports a blocked squad brief once, as the install check, under either check id", async () => {
    const squadsDir = await squadsHome({ "squad-beta": beta });
    const out: unknown[] = [];
    const blocked = { plugins: { entries: { clawsquads: { hooks: { allowConversationAccess: true, allowPromptModification: false } } } } };
    const cli = cliHarness(
      { writeJson: (value) => out.push(value), runClawCommand: host({ hooks: '{"allowConversationAccess":true,"allowPromptModification":false}' }), mutateConfig: noWrite },
      { squadsDir },
      blocked,
    );
    await cli.run("clawsquads doctor", { all: true, json: true, only: ["clawsquads/prompt-brief-blocked"] });
    expect(out[0]).toMatchObject({ ok: true, checksRun: 1, findings: [{ checkId: "clawsquads/prompt-brief", severity: "warning", target: "install" }] });
    await cli.run("clawsquads doctor", { all: true, json: true, severityMin: "info" });
    expect((out[1] as { findings: Array<{ checkId: string }> }).findings.filter((finding) => finding.checkId.includes("prompt-brief"))).toHaveLength(1);
  });

  it("--fix does not claim a plugin that is not installed, or one it could not check", async () => {
    const squadsDir = await squadsHome();
    let writes = 0;
    const mutateConfig: NonNullable<ClawsquadsCliDeps["mutateConfig"]> = async () => {
      writes += 1;
      return { changed: true } as never;
    };
    const out: unknown[] = [];
    const writeJson = (value: unknown) => out.push(value);
    const only = ["clawsquads/plugin-lobster"];
    await cliHarness({ writeJson, runClawCommand: host({ plugins: { lobster: undefined } }), mutateConfig }, { squadsDir }).run("clawsquads doctor", { all: true, fix: true, json: true, only });
    expect(out[0]).toMatchObject({
      ok: true,
      fixes: [],
      findings: [{ checkId: "clawsquads/plugin-lobster", message: "the lobster plugin is not installed on this host, so the 1 member granted the lobster tool cannot run pipelines", fixHint: "install the lobster plugin, then restart the gateway" }],
    });
    const unread = host({ pluginList: { code: 1, stdout: "", stderr: "config is invalid" } });
    await cliHarness({ writeJson, runClawCommand: unread, mutateConfig }, { squadsDir }).run("clawsquads doctor", { all: true, fix: true, json: true, only });
    expect(out[1]).toMatchObject({ ok: true, fixes: [], findings: [{ checkId: "clawsquads/plugin-lobster", message: expect.stringContaining("could not be read") }] });
    expect(writes).toBe(0);
  });

  it("warns about a gateway that runs another build and only notes one that does not answer", async () => {
    const squadsDir = await squadsHome();
    const out: Array<{ ok: boolean; findings: Array<{ checkId: string; severity: string; message: string; fixHint?: string }> }> = [];
    const writeJson = (value: unknown) => out.push(value as (typeof out)[number]);
    const only = ["clawsquads/gateway-build"];
    const other = { ...BUILD, commit: "11112222", builtAt: "2026-12-20T08:00:00.000Z" };
    const stale = host({ gateway: { code: 0, stdout: JSON.stringify({ squad: null, squads: [], build: other }), stderr: "" } });
    await cliHarness({ writeJson, runClawCommand: stale, mutateConfig: noWrite }, { squadsDir }).run("clawsquads doctor", { all: true, json: true, only });
    expect(out[0]).toMatchObject({ ok: true, findings: [{ checkId: "clawsquads/gateway-build", severity: "warning", fixHint: "restart the gateway to load the installed build" }] });
    expect(out[0]!.findings[0]!.message).toContain("11112222");
    expect(process.exitCode).toBeUndefined();
    const down = host({ gateway: { code: 1, stdout: "", stderr: "gateway closed (1006)" } });
    const cli = cliHarness({ writeJson, runClawCommand: down, mutateConfig: noWrite }, { squadsDir });
    await cli.run("clawsquads doctor", { all: true, json: true, only });
    expect(out[1]).toMatchObject({ ok: true, findings: [] });
    await cli.run("clawsquads doctor", { all: true, json: true, only, severityMin: "info" });
    expect(out[2]).toMatchObject({ ok: true, findings: [{ checkId: "clawsquads/gateway-build", severity: "info" }] });
    expect(out[2]!.findings[0]!.message).toContain("gateway closed (1006)");
    expect(process.exitCode).toBeUndefined();
  });

  it("reports a ledger that does not open", async () => {
    const squadsDir = await squadsHome();
    const blocker = path.join(await tmp(), "blocker");
    await fs.writeFile(blocker, "a file where the ledger's directory should be");
    const ledgerPath = path.join(blocker, "ledger.sqlite");
    const out: unknown[] = [];
    const cli = cliHarness({ writeJson: (value) => out.push(value), runClawCommand: host(), mutateConfig: noWrite }, { squadsDir, ledgerPath }, consented);
    await cli.run("clawsquads doctor", { all: true, json: true, only: ["clawsquads/ledger-open"] });
    expect(out[0]).toMatchObject({ ok: true, findings: [{ checkId: "clawsquads/ledger-open", severity: "warning", target: "install", path: ledgerPath }] });
  });

  it("warnings alone are only counted below --severity-min error, and do not fail the run", async () => {
    const squadsDir = await squadsHome();
    const cli = cliHarness({ writeJson: () => {}, runClawCommand: host(), mutateConfig: noWrite }, { squadsDir });
    await cli.run("clawsquads doctor", { all: true, severityMin: "error" });
    expect(cli.logs).toEqual([expect.stringMatching(/^doctor --all: \d+ check\(s\) run over the install and 1 squad\(s\): 0 error\(s\), [1-9]\d* warning\(s\)$/)]);
    expect(process.exitCode).toBeUndefined();
  });

  it("rejects --fix without --all, --all with one squad named, and an unknown --severity-min", async () => {
    const squadsDir = await squadsHome();
    const cli = cliHarness({ writeJson: () => {}, runClawCommand: host(), mutateConfig: noWrite }, { squadsDir });
    await expect(cli.run("clawsquads doctor", { fix: true })).rejects.toThrow("--fix needs --all");
    await expect(cli.run("clawsquads doctor", { all: true, squad: "squad-alpha" })).rejects.toThrow("--all checks every squad: leave out --squad and --manifest");
    await expect(cli.run("clawsquads doctor", { all: true, manifest: path.join(squadsDir, "squad-alpha", "squad.json") })).rejects.toThrow("--all checks every squad");
    await expect(cli.run("clawsquads doctor", { all: true, severityMin: "loud" })).rejects.toThrow("Invalid --severity-min: loud");
  });
});
