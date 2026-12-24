// What the CLI tests share: the CLI with its output captured, a squad on disk, canned hosts and ledger rows.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ClawsquadsCliDeps } from "../../src/cli.js";
import type { ClawsquadsPluginConfig } from "../../src/config.js";
import { type Ledger, openLedger, type LedgerRun, type LedgerStampInput } from "../../src/ledger/store.js";
import type { ClawCommandResult, ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { cliHarness } from "./cli-harness.js";

/** The CLI with its `--json` output captured apart from the log, and a host runner that answers nothing. */
export function buildCli(pluginConfig: ClawsquadsPluginConfig = {}, deps: Partial<ClawsquadsCliDeps> = {}) {
  // --json goes to stdout as one document; the logger is stderr behind a "[plugins]" prefix, so a
  // machine consumer must never have to read it. Captured separately to prove the split.
  const stdout: string[] = [];
  const cli = cliHarness(
    {
      writeJson: (value) => stdout.push(JSON.stringify(value, null, 2)),
      // A caller that names no runClawCommand gets a fast, fixed non-answer, never the real CLI.
      runClawCommand: async () => ({ code: 1, stdout: "", stderr: "stub" }),
      ...deps,
    },
    pluginConfig,
    deps.mutateConfig ? {} : undefined,
  );
  return { actions: cli.actions, logged: cli.logs, stdout, output: () => cli.logs.join("\n"), run: cli.run };
}

export const roots: string[] = [];

export async function tempRoot(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-cli-")));
  roots.push(root);
  return root;
}

export async function writeManifest(root: string, extra: Record<string, unknown> = {}): Promise<string> {
  const manifestPath = path.join(root, "squad.json");
  await fs.writeFile(
    manifestPath,
    JSON.stringify({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: path.join(root, "shared"),
      privateRoot: path.join(root, "private"),
      coordinator: { id: "member-one", role: "planner" },
      specialists: [{ id: "member-two", role: "builder", domain: "delivery" }],
      ...extra,
    }),
  );
  return manifestPath;
}

export const ok = (stdout: string): ClawCommandResult => ({ code: 0, stdout, stderr: "" });

export async function tempLedger(root: string): Promise<Ledger> {
  return openLedger(path.join(root, "ledger.sqlite"));
}

export function mkLedgerRun(overrides: Partial<LedgerRun> = {}): LedgerRun {
  return { cardId: "card-1", member: "member-one", status: "completed", tokens: 100, sampledAt: 1_000, ...overrides };
}

export function mkLedgerStamp(overrides: Partial<LedgerStampInput> = {}): LedgerStampInput {
  return { member: "member-one", at: 1_000, skills: [{ name: "s1", sha256: "x" }], ...overrides };
}

/** The members of two squads a doctor run reads side by side. */
export const alpha = {
  coordinator: { id: "atlas", role: "planner", identity: { emoji: "🧭" } },
  specialists: [
    { id: "vale", role: "builder", domain: "delivery", identity: { emoji: "🔨" } },
    { id: "rue", role: "reviewer", domain: "review", identity: { emoji: "🔍" } },
  ],
};

export const beta = {
  coordinator: { id: "bolt", identity: { emoji: "🧭" } },
  specialists: [
    { id: "nix", role: "builder", domain: "delivery", identity: { emoji: "🔨" } },
    { id: "ode", role: "reviewer", domain: "review", identity: { emoji: "🔍" } },
  ],
};

/** A host with no agents and one available model. */
export const host: ClawCommandRunner = async (args) => {
  if (args[0] === "agents") return { code: 0, stdout: "[]", stderr: "" };
  if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [{ key: "acme/one", available: true }] }), stderr: "" };
  if (args[0] === "config" && args[1] === "get" && args[2] === "agents.entries") return { code: 0, stdout: "{}", stderr: "" };
  if (args[0] === "config" && args[1] === "get" && args[2] === "plugins.entries.clawsquads.hooks") return { code: 0, stdout: '{"allowConversationAccess":true}', stderr: "" };
  return { code: 1, stdout: "", stderr: `unexpected ${args.join(" ")}` };
};

/** A host that lists these agents and no models. */
export const hostWithAgents = (agents: string[]): ClawCommandRunner => async (args) => {
  if (args[0] === "agents") return { code: 0, stdout: JSON.stringify(agents.map((id) => ({ id }))), stderr: "" };
  if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [] }), stderr: "" };
  if (args[0] === "config" && args[1] === "get" && args[2] === "agents.entries") return { code: 0, stdout: "{}", stderr: "" };
  if (args[0] === "config" && args[1] === "get" && args[2] === "plugins.entries.clawsquads.hooks") return { code: 0, stdout: '{"allowConversationAccess":true}', stderr: "" };
  return { code: 1, stdout: "", stderr: "unexpected" };
};
