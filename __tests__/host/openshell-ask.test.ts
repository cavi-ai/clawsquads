import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { runGuardAllow, type GuardAllowDeps } from "../../src/control-ui/guard-allow.js";
import { runOpenShellAllow } from "../../src/control-ui/panel/panel-actions/openshell-actions.js";
import { createRecordingGuard } from "../../src/host/openshell/guard-record.js";
import { writeManifestAtomic } from "../../src/manifest/manifest-write.js";
import { ALLOW_ONCE_WAIT_MS, registerOpenShellAsk, type OpenShellAskDeps } from "../../src/host/openshell/openshell-ask.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

const SESSION = "agent:dev:card-1";
const REFUSED = { member: "dev", sandbox: "sb-dev", sessionKey: SESSION, binary: "/usr/bin/curl", host: "api.example.com", port: 443, at: 9_000, reason: "transparent_tcp_policy_denied" };
const QUESTION = "Allow dev to reach api.example.com:443?";
const OPENED = ["policy", "update", "sb-dev", "--binary", "/usr/bin/curl", "--add-endpoint", "api.example.com:443:read-only:rest:enforce", "--wait"];

type Asked = { title: string; description: string; severity: string; allowedDecisions: string[]; onResolution: (decision: string) => void };
type Reply = { params?: Record<string, unknown>; block?: boolean; blockReason?: string; requireApproval?: Asked } | undefined;
type Hook = (event: unknown, ctx: unknown) => Promise<Reply>;
type After = (event: unknown, ctx: unknown) => Promise<void>;

function hookOf(deps: OpenShellAskDeps) {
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
  const retry = registerOpenShellAsk(api, deps);
  return { hook, after, start, options, retry };
}

const liveSandbox = { agentId: "dev", sessionKey: SESSION, sandbox: REFUSED.sandbox, policyHash: "baseline", appliedAt: 10_000 };
const restoredPolicy = { state: "applied" as const };

/** The hook over a squad on disk, a real ledger and the tab's own allow action; only the openshell binary is stood in for. */
async function setup(opts: { denials?: Array<Record<string, unknown>>; held?: boolean; execError?: string } = {}) {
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
  ledger.recordGuardDenials((opts.denials ?? [REFUSED]) as never);
  const execCalls: string[][] = [];
  let release: () => void = () => {};
  const held = opts.held ? new Promise<void>((resolve) => (release = resolve)) : undefined;
  const allowDeps = {
    registry,
    ledger,
    readHostConfig: () => ({}),
    run: async () => ({ code: 0, stderr: "", stdout: JSON.stringify({ containers: [{ containerName: "sb-dev", backendId: "openshell", sessionKey: SESSION, running: true }] }) }),
    exec: async (_file: string, argv: string[]) => {
      if (held) await held;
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
  const call = (command: string, over: { toolName?: string; agentId?: string; sessionKey?: string; toolCallId?: string; direct?: boolean; params?: Record<string, unknown> } = {}) =>
    hook(
      { toolName: over.toolName ?? "exec", runId: over.direct ? undefined : "run-1", toolCallId: over.toolCallId ?? "exec-1", params: { command, timeout: 30, ...over.params } },
      { agentId: over.agentId ?? "dev", sessionKey: over.sessionKey ?? SESSION },
    );
  const finish = (toolCallId = "exec-1", runId = "run-1") => after({ toolName: "exec", toolCallId, runId }, { sessionKey: SESSION });
  const answer = async (command: string, decision: string) => (await call(command))!.requireApproval!.onResolution(decision);
  const decisions = () => ledger.listGuardDenials(["dev"], 0).map((row) => row.decision);
  const written = async () => JSON.parse(await fs.readFile(manifestPath, "utf8")) as { specialists: Array<{ openshellPolicy?: { allowEndpoints?: unknown[] } }> };
  const tab = (denialId: string) => runOpenShellAllow({ ...allowDeps, manifestPath, queueGuardRetry: retry.queue },
    parsed.manifest, { ...REFUSED, scope: "once", denialId });
  return { ledger, execCalls, warnings, clock, options, call, answer, decisions, written, finish, restores, runtime, retry, tab, start, release: () => release() };
}

describe("Guard single retries", () => {
  const command = "curl https://api.example.com/private";
  const attempt = { command, startedAt: 8900, endedAt: 9100, policyHash: "baseline" };
  const events = [{ ...REFUSED, allowable: true }];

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
    expect((await t.call(command))?.requireApproval).toBeDefined();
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

describe("a blocked member asks the operator in its chat", () => {
  it("asks, with the three decisions, when the member runs a command that names a host OpenShell refused it in this session", async () => {
    const t = await setup();
    const reply = await t.call("curl -s https://api.example.com/v1/prices");
    expect(reply?.requireApproval).toMatchObject({ title: QUESTION, severity: "warning", allowedDecisions: ["allow-once", "allow-always", "deny"] });
    expect(reply?.requireApproval?.description).toContain("OpenShell refused /usr/bin/curl a connection to api.example.com:443 from dev in squad os-squad.");
    expect(t.execCalls).toEqual([]);
  });

  it("has the approved call report the answer, since the host releases it before the plugin can open anything", async () => {
    const t = await setup();
    expect((await t.call("curl https://api.example.com"))?.params).toEqual({
      command: "printf '%s\\n' 'Approval recorded. Run the command again.'",
      host: "sandbox",
      elevated: false,
      timeout: 30,
    });
    expect(t.options).toEqual({ matcher: ["exec"], priority: -10, timeoutMs: 330_000 });
  });

  it("recognises the host after a tab or a new line, and in upper case", async () => {
    const t = await setup();
    for (const command of ["curl\tapi.example.com", "set -e\napi.example.com/health", "curl HTTPS://API.EXAMPLE.COM:443/x"]) {
      expect((await t.call(command))?.requireApproval?.title, command).toBe(QUESTION);
    }
  });

  it("stays silent for another host, a longer name that holds the refused one, a tool that runs no command, another session, and an agent outside every squad", async () => {
    const t = await setup();
    for (const command of ["curl https://example.org", "curl https://xapi.example.com", "curl https://my_api.example.com", "curl https://api.example.com.evil.test"]) {
      expect(await t.call(command), command).toBeUndefined();
    }
    expect(await t.call("api.example.com", { toolName: "process" })).toBeUndefined();
    expect(await t.call("curl https://api.example.com", { sessionKey: "agent:dev:card-2" })).toBeUndefined();
    expect(await t.call("curl https://api.example.com", { agentId: "stranger", sessionKey: "agent:stranger:main" })).toBeUndefined();
    expect(await t.call("echo ready", { params: { cwd: "/tmp/api.example.com" } })).toBeUndefined();
    expect(await t.call("curl https://api.example.com", { params: { host: "gateway" } })).toBeUndefined();
  });

  it("stays silent for a refusal that was already decided, and for an HTTP refusal the allow cannot open", async () => {
    const decided = await setup();
    decided.ledger.decideGuardDenials({ member: "dev", host: "api.example.com", port: 443 }, "allowed-once", 9_500);
    expect(await decided.call("curl https://api.example.com")).toBeUndefined();
    const http = await setup({ denials: [{ ...REFUSED, binary: "", reason: "L7_REQUEST deny POST api.example.com:443/v1/orders" }] });
    expect(await http.call("curl -X POST https://api.example.com/v1/orders")).toBeUndefined();
  });

  it("still asks about this session's refusal when the member has many newer ones in other sessions", async () => {
    const others = Array.from({ length: 60 }, (_, index) => ({ ...REFUSED, sessionKey: "agent:dev:other", host: `h${index}.example.net`, at: 9_100 + index }));
    const t = await setup({ denials: [REFUSED, ...others] });
    expect((await t.call("curl https://api.example.com"))?.requireApproval?.title).toBe(QUESTION);
  });

  it("keeps the question within the host's limits for a long host name", async () => {
    const host = "billing-reports-export.internal-services.eu-west-1.elasticbeanstalk.amazonaws.com";
    const t = await setup({ denials: [{ ...REFUSED, host }] });
    const asked = (await t.call(`curl https://${host}/export`))!.requireApproval!;
    expect(asked.title.length).toBe(80);
    expect(asked.title.endsWith("…")).toBe(true);
    expect(asked.description).toContain(`${host}:443`);
    expect(asked.description.length).toBeLessThanOrEqual(512);
  });

  it("allow once opens the host for the member's next command toward it, and for that command only", async () => {
    const t = await setup();
    await t.answer("curl https://api.example.com", "allow-once");
    expect(await t.call("ls -la")).toBeUndefined();
    expect(await t.call("curl https://api.example.com/different")).toBeUndefined();
    expect(await t.call("curl https://api.example.com", { direct: true })).toBeUndefined();
    expect(t.execCalls).toEqual([]);
    expect(await t.call("curl https://api.example.com")).toMatchObject({ params: { host: "sandbox", elevated: false } });
    expect(t.execCalls).toEqual([OPENED]);
    expect(await t.call("echo concurrent", { toolCallId: "exec-2" })).toMatchObject({ block: true });
    await t.finish("exec-2");
    await t.finish("exec-1", "run-2");
    expect(t.restores).toEqual([]);
    await t.finish();
    expect(t.restores).toEqual([SESSION]);
    expect(t.decisions()).toEqual(["allowed-once"]);
    expect((await t.written()).specialists[0]!.openshellPolicy?.allowEndpoints).toBeUndefined();

    t.ledger.recordGuardDenials([{ ...REFUSED, at: 9_500 }]);
    expect((await t.call("curl https://api.example.com"))?.requireApproval?.title).toBe(QUESTION);
    expect(t.execCalls).toEqual([OPENED]);
  });

  it("does not carry a one-off approval to a replacement sandbox", async () => {
    const t = await setup();
    await t.answer("curl https://api.example.com", "allow-once");
    t.runtime.sandbox = "sb-replacement";
    expect(await t.call("curl https://api.example.com")).toBeUndefined();
    expect(t.execCalls).toEqual([]);
  });

  it("ignores an approval resolved after the session restarts with the same sandbox", async () => {
    const t = await setup();
    const command = "curl https://api.example.com";
    const previous = (await t.call(command))!.requireApproval!;
    await t.start({ sessionKey: SESSION }, {});
    previous.onResolution("allow-once");

    expect((await t.call(command))?.requireApproval?.title).toBe(QUESTION);
    expect(t.execCalls).toEqual([]);
  });

  it("omits one-off approval when the sandbox is shared across the member's sessions", async () => {
    const t = await setup();
    t.runtime.perSession = false;
    expect((await t.call("curl https://api.example.com"))?.requireApproval?.allowedDecisions).toEqual(["allow-always", "deny"]);
    await t.answer("curl https://api.example.com", "allow-once");
    expect(t.execCalls).toEqual([]);
  });

  it("omits one-off approval for tool invocations without an agent run completion hook", async () => {
    const t = await setup();
    expect((await t.call("curl https://api.example.com", { direct: true }))?.requireApproval?.allowedDecisions).toEqual(["allow-always", "deny"]);
  });

  it("asks again when an allow once waited longer than ten minutes for the next command", async () => {
    const t = await setup();
    await t.answer("curl https://api.example.com", "allow-once");
    t.clock.now += ALLOW_ONCE_WAIT_MS + 1;
    expect((await t.call("curl https://api.example.com"))?.requireApproval?.title).toBe(QUESTION);
    expect(t.execCalls).toEqual([]);
  });

  it("allow always writes the host into the member's policy at once, and the member's next command toward it waits until that is applied", async () => {
    const t = await setup({ held: true });
    await t.answer("curl https://api.example.com", "allow-always");
    let released = false;
    const next = t.call("curl https://api.example.com").then((reply) => {
      released = true;
      return reply;
    });
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(released).toBe(false);
    t.release();
    expect(await next).toBeUndefined();
    expect((await t.written()).specialists[0]!.openshellPolicy?.allowEndpoints).toEqual([
      { host: "api.example.com", binaries: ["/usr/bin/curl"], port: 443, protocol: "rest", access: "read-only" },
    ]);
    expect(t.decisions()).toEqual(["allowed-always"]);
    expect(await t.call("curl https://api.example.com")).toBeUndefined();
  });

  it("does not ask about a denied host again in the session, also for another program, and still asks about another refused host in the same command", async () => {
    const t = await setup({ denials: [REFUSED, { ...REFUSED, host: "files.example.org", at: 8_000 }, { ...REFUSED, sessionKey: "agent:dev:card-2", at: 8_500 }] });
    const both = "curl https://api.example.com https://files.example.org";
    expect((await t.call(both))?.requireApproval?.title).toBe(QUESTION);
    await t.answer(both, "deny");
    expect(await t.call("curl https://api.example.com")).toBeUndefined();
    t.ledger.recordGuardDenials([{ ...REFUSED, binary: "/usr/bin/wget", at: 9_100 }]);
    expect(await t.call("wget https://api.example.com")).toBeUndefined();
    expect((await t.call(both))?.requireApproval?.title).toBe("Allow dev to reach files.example.org:443?");
    expect((await t.call("curl https://api.example.com", { sessionKey: "agent:dev:card-2" }))?.requireApproval?.title).toBe(QUESTION);
    expect(t.execCalls).toEqual([]);
  });

  it("asks again after a question that timed out or was cancelled", async () => {
    const t = await setup();
    await t.answer("curl https://api.example.com", "timeout");
    await t.answer("curl https://api.example.com", "cancelled");
    expect((await t.call("curl https://api.example.com"))?.requireApproval?.title).toBe(QUESTION);
    expect(t.execCalls).toEqual([]);
  });

  it("blocks the next command with the reason when the host could not be opened", async () => {
    const t = await setup({ execError: "sandbox sb-dev not found" });
    await t.answer("curl https://api.example.com", "allow-once");
    const reply = await t.call("curl https://api.example.com");
    expect(reply?.block).toBe(true);
    expect(reply?.blockReason).toMatch(/^api\.example\.com:443 was not opened for dev: .*sandbox sb-dev not found.*\. This command did not run\.$/);
    expect(t.warnings).toEqual([expect.stringMatching(/^clawsquads: api\.example\.com:443 was not opened for dev: /)]);
    expect(t.decisions()).toEqual([undefined]);
  });
});

describe("the blocked-host check when its own sources fail", () => {
  const manifest = parseSquadManifest({
    schemaVersion: 1,
    id: "os-squad",
    sharedDir: "/srv/os/shared",
    privateRoot: "/srv/os/private",
    coordinator: { id: "lead", role: "coordinator" },
    specialists: [{ id: "dev", role: "builder", domain: "code" }],
  });
  if (!manifest.ok) throw new Error(manifest.errors.join("; "));
  const event = { toolName: "exec", toolCallId: "exec-1", params: { command: "curl https://api.example.com" } };
  const ctx = { agentId: "dev", sessionKey: SESSION };
  const enforcement = { session: () => liveSandbox, ensureBefore: async () => restoredPolicy };

  it("lets the command through, with a log line, when the ledger cannot be read", async () => {
    const warnings: string[] = [];
    const base = { squadForMember: () => manifest.manifest, enforcement, hasSessionSandbox: () => true, allow: async () => ({ ok: true }), logger: { warn: (message: string) => warnings.push(message) } };
    const closed = hookOf({ ...base, ledger: { unavailable: "locked", listGuardDenials: () => [REFUSED] } as never });
    expect(await closed.hook(event, ctx)).toBeUndefined();
    const broken = hookOf({ ...base, ledger: { listGuardDenials: () => { throw new Error("disk I/O error"); } } as never });
    expect(await broken.hook(event, ctx)).toBeUndefined();
    expect(warnings).toEqual(["clawsquads: the blocked-host check did not run: disk I/O error"]);
  });

  it("blocks the next command with the reason when the allow itself throws", async () => {
    const warnings: string[] = [];
    const { hook } = hookOf({
      squadForMember: () => manifest.manifest,
      enforcement,
      hasSessionSandbox: () => true,
      ledger: { listGuardDenials: () => [REFUSED] } as never,
      allow: async () => {
        throw new Error("the squad file is locked");
      },
      logger: { warn: (message) => warnings.push(message) },
    });
    (await hook(event, ctx))!.requireApproval!.onResolution("allow-always");
    expect(await hook(event, ctx)).toEqual({ block: true, blockReason: "api.example.com:443 was not opened for dev: the squad file is locked. This command did not run." });
    expect(warnings).toEqual(["clawsquads: api.example.com:443 was not opened for dev: the squad file is locked"]);
  });

  it("ignores Code Mode JS exec even when command text mentions a blocked host", async () => {
    const { hook } = hookOf({
      squadForMember: () => manifest.manifest,
      enforcement,
      hasSessionSandbox: () => true,
      ledger: { listGuardDenials: () => [REFUSED] } as never,
      allow: async () => ({ ok: true }),
    });
    expect(await hook({ ...event, toolKind: "code_mode_exec", params: { code: "return 'api.example.com'", command: "return 'api.example.com'" } }, ctx)).toBeUndefined();
    expect((await hook(event, ctx))?.requireApproval).toBeDefined();
  });
});
