import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { runGuardAllow, type GuardAllowDeps } from "../../src/control-ui/guard-allow.js";
import { runOpenShellAllow } from "../../src/control-ui/panel/panel-actions/openshell-actions.js";
import { createRecordingGuard } from "../../src/host/openshell/guard-record.js";
import { writeManifestAtomic } from "../../src/manifest/manifest-write.js";
import { ALLOW_ONCE_WAIT_MS, registerOpenShellRetry, type OpenShellRetryDeps } from "../../src/host/openshell/openshell-retry.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

const SESSION = "agent:dev:card-1";
const REFUSED = { member: "dev", sandbox: "sb-dev", sessionKey: SESSION, binary: "/usr/bin/curl", host: "api.example.com", port: 443, at: 9_000, reason: "transparent_tcp_policy_denied" };
const OPENED = ["policy", "update", "sb-dev", "--binary", "/usr/bin/curl", "--add-endpoint", "api.example.com:443:read-only:rest:enforce", "--wait"];

type Reply = { params?: Record<string, unknown>; block?: boolean; blockReason?: string } | undefined;
type Hook = (event: unknown, ctx: unknown) => Promise<Reply>;
type After = (event: unknown, ctx: unknown) => Promise<void>;

function hookOf(deps: OpenShellRetryDeps) {
  let hook: Hook = async () => undefined;
  let after: After = async () => {};
  let start: After = async () => {};
  let options: unknown;
  const api = {
    on: (name: string, handler: Hook | After, opts: unknown) => {
      if (name === "before_tool_call") [hook, options] = [handler as Hook, opts];
      if (name === "after_tool_call") after = handler as After;
      if (name === "session_start") start = handler as After;
    },
  } as unknown as OpenClawPluginApi;
  const retry = registerOpenShellRetry(api, deps);
  return { hook, after, start, options, retry };
}

const liveSandbox = { agentId: "dev", sessionKey: SESSION, sandbox: REFUSED.sandbox, policyHash: "baseline", appliedAt: 10_000 };
const restoredPolicy = { state: "applied" as const };

/** The hook over a squad on disk, a real ledger and the tab's own allow action; only the openshell binary is stood in for. */
async function setup(opts: { execError?: string } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-ask-"));
  roots.push(root);
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "os-squad",
    sharedDir: path.join(root, "shared"),
    privateRoot: path.join(root, "private"),
    coordinator: { id: "lead", role: "coordinator" },
    specialists: [{ id: "dev", role: "builder", domain: "code", openshellPolicy: { presets: ["github"] } }],
    sandbox: { enabled: true, backend: "openshell" },
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  const manifestPath = path.join(root, "squad.json");
  await writeManifestAtomic(manifestPath, parsed.manifest);
  const registry = createStaticRegistry([{ id: "os-squad", path: manifestPath, manifest: parsed.manifest }]);
  const ledger = openLedger(path.join(root, "ledger.sqlite"));
  ledger.recordGuardDenials([REFUSED]);
  const execCalls: string[][] = [];
  const allowDeps = {
    registry,
    ledger,
    readHostConfig: () => ({}),
    run: async () => ({ code: 0, stderr: "", stdout: JSON.stringify({ containers: [{ containerName: "sb-dev", backendId: "openshell", sessionKey: SESSION, running: true }] }) }),
    exec: async (_file: string, argv: string[]) => {
      if (opts.execError) throw new Error(opts.execError);
      execCalls.push(argv);
      return { stdout: argv.includes("get") ? JSON.stringify({ policy: { version: 1 } }) : "", stderr: "" };
    },
    writeManifest: writeManifestAtomic,
    expireLive: () => {},
  } as unknown as GuardAllowDeps;
  const clock = { now: 10_000 };
  const warnings: string[] = [];
  const runtime = { sandbox: REFUSED.sandbox, perSession: true };
  const restores: string[] = [];
  const { hook, after, start, options, retry } = hookOf({
    squadForMember: (member) => registry.byMember(member)?.manifest ?? undefined,
    ledger,
    hasSessionSandbox: () => runtime.perSession,
    enforcement: {
      session: (member, key) => [{ ...liveSandbox, sandbox: runtime.sandbox }, { ...liveSandbox, sessionKey: "agent:dev:card-2" }]
        .find(entry => entry.agentId === member && entry.sessionKey === key),
      ensureBefore: async (_member, session) => {
        restores.push(session);
        return restoredPolicy;
      },
    },
    allow: (manifest, args) => runGuardAllow(allowDeps, manifest, args),
    now: () => clock.now,
    logger: { warn: (message) => warnings.push(message) },
  });
  const call = (command: string, over: { toolKind?: string; sessionKey?: string; direct?: boolean; params?: Record<string, unknown> } = {}) =>
    hook(
      { toolName: "exec", toolKind: over.toolKind, runId: over.direct ? undefined : "run-1", toolCallId: "exec-1", params: { command, timeout: 30, ...over.params } },
      { agentId: "dev", sessionKey: over.sessionKey ?? SESSION },
    );
  const finish = (toolCallId = "exec-1", runId = "run-1") => after({ toolName: "exec", toolCallId, runId }, { sessionKey: SESSION });
  const decisions = () => ledger.listGuardDenials(["dev"], 0).map((row) => row.decision);
  const written = async () => JSON.parse(await fs.readFile(manifestPath, "utf8")) as { specialists: Array<{ openshellPolicy?: { allowEndpoints?: unknown[] } }> };
  const tab = (denialId: string) => runOpenShellAllow({ ...allowDeps, manifestPath, queueGuardRetry: retry.queue },
    parsed.manifest, { ...REFUSED, scope: "once", denialId });
  return { ledger, execCalls, warnings, clock, options, call, decisions, written, finish, restores, runtime, retry, tab, start };
}

describe("Guard single retries", () => {
  const command = "curl https://api.example.com/private";
  const attempt = { command, startedAt: 8900, endedAt: 9100, policyHash: "baseline" };
  const events = [{ ...REFUSED, allowable: true }];

  it("leaves denied commands to the host without replacing the command or prompting for a policy change", async () => {
    const t = await setup();
    expect(t.retry.observe(events, attempt)).toBe(true);
    expect(await t.call(command)).toBeUndefined();
    expect(await t.call(command)).toBeUndefined();
    expect(t.execCalls).toEqual([]);
    expect(t.decisions()).toEqual([undefined]);
    expect((await t.written()).specialists[0]?.openshellPolicy?.allowEndpoints).toBeUndefined();
  });

  it("expires a queued retry without requesting another decision", async () => {
    const t = await setup();
    const denial = t.ledger.listGuardDenials(["dev"], 0)[0]!;
    expect(t.retry.observe(events, attempt)).toBe(true);
    expect(t.retry.queue(denial)).toBe(true);
    t.clock.now += ALLOW_ONCE_WAIT_MS + 1;
    expect(await t.call(command)).toBeUndefined();
    expect(t.execCalls).toEqual([]);
  });

  it("reports a failed explicit grant and restores the original policy", async () => {
    const t = await setup({ execError: "unavailable" });
    expect(t.retry.observe(events, attempt)).toBe(true);
    expect(t.retry.queue(t.ledger.listGuardDenials(["dev"], 0)[0]!)).toBe(true);
    expect(await t.call(command)).toMatchObject({ block: true, blockReason: expect.stringContaining("unavailable") });
    expect(t.decisions()).toEqual([undefined]);
    expect(t.restores).toEqual([SESSION]);
  });

  it("defers the tab approval until that exact foreground retry and restores after its completion", async () => {
    const t = await setup();
    const read = createRecordingGuard({ read: async () => ({ events, sandboxes: 1 }), ledger: t.ledger,
      now: () => t.clock.now, retryStatus: t.retry.status });
    expect(t.retry.observe(events, attempt)).toBe(true);
    const row = (await read(["dev"])).events[0]!;
    expect(row.retry).toBe("available");
    expect(JSON.stringify(row)).not.toContain("/private");
    expect(await t.tab("stale")).toMatchObject({ ok: false });
    expect(await t.tab(row.denialId!)).toEqual({ ok: true, scope: "once", queued: true });
    expect((await read(["dev"])).events[0]?.retry).toBe("queued");
    expect(await t.tab(row.denialId!)).toMatchObject({ ok: false });
    await t.call(command + "/other");
    expect(await t.call(command, { toolKind: "code_mode_exec" })).toBeUndefined();
    expect(await t.call(command, { direct: true })).toBeUndefined();
    await t.call(command, { params: { background: true } });
    await t.call(command, { sessionKey: "agent:dev:card-2" });
    expect(t.execCalls).toEqual([]);
    expect(t.decisions()).toEqual([undefined]);
    expect(await t.call(command)).toMatchObject({ params: { host: "sandbox", elevated: false } });
    expect(t.execCalls).toEqual([OPENED]);
    await t.finish();
    expect(t.restores).toEqual([SESSION]);
    expect(t.decisions()).toEqual(["allowed-once"]);
    expect(await t.call(command)).toBeUndefined();
    expect(t.execCalls).toHaveLength(1);
  });

  it("drops queued grants and observed commands when a session key is reused", async () => {
    const t = await setup();
    const denial = t.ledger.listGuardDenials(["dev"], 0)[0]!;
    expect(t.retry.observe(events, attempt)).toBe(true);
    expect(t.retry.queue(denial)).toBe(true);
    await t.start({ sessionKey: SESSION }, {});
    expect(t.retry.status(denial)).toBeUndefined();
    expect(t.retry.queue(denial)).toBe(false);
    expect(await t.call(command)).toBeUndefined();
    expect(t.execCalls).toEqual([]);
  });

  it("does not turn historical log entries, unrelated commands or changed sandboxes into retry grants", async () => {
    const t = await setup();
    const denial = t.ledger.listGuardDenials(["dev"], 0)[0]!;
    expect(t.retry.observe(events, { ...attempt, startedAt: 9001 })).toBe(false);
    expect(t.retry.observe(events, { ...attempt, command: "curl https://other.example" })).toBe(false);
    expect(t.retry.queue(denial)).toBe(false);
    expect(t.retry.observe(events, attempt)).toBe(true);
    t.runtime.perSession = false;
    expect(t.retry.queue(denial)).toBe(false);
    t.runtime.perSession = true;
    t.runtime.sandbox = "sb-new";
    expect(t.retry.queue(denial)).toBe(false);
    expect(t.execCalls).toEqual([]);
  });
});
