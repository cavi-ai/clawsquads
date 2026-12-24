import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  askAgentForJson,
  DEFAULT_ASK_LEADER_TIMEOUT_SECONDS,
  JSON_ONLY_INSTRUCTION,
  type AskLeaderDeps,
} from "../../src/runners/ask-coordinator.js";
import { cliCommandTimeoutMs, type ClawCommandResult } from "../../src/runners/claws-add-runner.js";

// `openclaw agent --json` prints the gateway envelope, not the agent's words: the reply is the
// `text` of `result.payloads[]` (host source: buildGatewayJsonResponse in openclaw's
// src/commands/agent-via-gateway.ts). Every fixture here is that envelope, because a fixture of
// bare JSON on stdout would pass against code that reads the stream directly — and that code is
// wrong against the real CLI.
const envelope = (...texts: string[]): string =>
  JSON.stringify({
    runId: "run_01",
    status: "ok",
    summary: "agent replied",
    result: { payloads: texts.map((text) => ({ text })) },
  });

const ok = (stdout: string): ClawCommandResult => ({ code: 0, stdout, stderr: "" });
const reply = (...texts: string[]): ClawCommandResult => ok(envelope(...texts));
const fail = (stdout: string, stderr = ""): ClawCommandResult => ({ code: 1, stdout, stderr });

const proposalSchema = z.object({ name: z.string(), steps: z.array(z.string()) }).strict();

function harness(result: ClawCommandResult) {
  const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValue(result);
  const deps: AskLeaderDeps = { run };
  return { deps, run };
}

describe("askAgentForJson: argv", () => {
  it("shells `agent --agent <id> --session-key clawsquads:<squad>:<purpose> --message <text> --json --timeout <seconds>` exactly", async () => {
    const { deps, run } = harness(reply('{"name":"scout","steps":["a"]}'));
    await askAgentForJson(deps, { agentId: "specialist-one", squadId: "squad-a", purpose: "design", prompt: "propose a specialist", schema: proposalSchema });

    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0]).toEqual([
      "agent",
      "--agent", "specialist-one",
      "--session-key", "clawsquads:squad-a:design",
      "--message", `propose a specialist\n\n${JSON_ONLY_INSTRUCTION}`,
      "--json",
      "--timeout", String(DEFAULT_ASK_LEADER_TIMEOUT_SECONDS),
    ]);
    expect(cliCommandTimeoutMs(run.mock.calls[0]![0])).toBe(330_000);
  });

  it("carries a caller-supplied timeout instead of the default", async () => {
    const { deps, run } = harness(reply('{"name":"scout","steps":["a"]}'));
    await askAgentForJson(deps, { agentId: "specialist-one", squadId: "squad-a", purpose: "design", prompt: "x", schema: proposalSchema, timeoutSeconds: 30 });
    expect(run.mock.calls[0]![0]).toContain("--timeout");
    expect(run.mock.calls[0]![0]).toContain("30");
    expect(cliCommandTimeoutMs(run.mock.calls[0]![0])).toBe(60_000);
  });

  it("passes the caller's prompt through verbatim, only appending the JSON-only line", async () => {
    const { deps, run } = harness(reply('{"name":"scout","steps":["a"]}'));
    await askAgentForJson(deps, { agentId: "specialist-one", squadId: "squad-a", purpose: "design", prompt: "do NOT rephrase this", schema: proposalSchema });
    const message = run.mock.calls[0]![0][6];
    expect(message).toBe(`do NOT rephrase this\n\n${JSON_ONLY_INSTRUCTION}`);
  });
});

describe("askAgentForJson: a well-formed reply", () => {
  it("validates and returns typed data plus the raw reply", async () => {
    const { deps } = harness(reply('{"name":"scout","steps":["survey","report"]}'));
    const result = await askAgentForJson(deps, { agentId: "specialist-one", squadId: "squad-a", purpose: "design", prompt: "propose", schema: proposalSchema });
    expect(result).toEqual({
      ok: true,
      data: { name: "scout", steps: ["survey", "report"] },
      raw: '{"name":"scout","steps":["survey","report"]}',
      sessionKey: "agent:specialist-one:clawsquads:squad-a:design",
    });
  });

  it("joins multi-payload replies before parsing", async () => {
    const { deps } = harness(reply("Here you go:", '{"name":"scout","steps":["survey"]}'));
    const result = await askAgentForJson(deps, { agentId: "specialist-one", squadId: "squad-a", purpose: "design", prompt: "propose", schema: proposalSchema });
    expect(result.ok).toBe(true);
    expect(result.ok && result.data).toEqual({ name: "scout", steps: ["survey"] });
  });
});

describe("askAgentForJson: the gateway envelope itself", () => {
  const request = { agentId: "lead", squadId: "garden", purpose: "design" as const, prompt: "design", schema: proposalSchema };
  const valid = '{"name":"design","steps":["write"]}';

  it.each(["gateway", "local"])("takes the %s CLI follow-up, never the proposal from the yielded turn", async mode => {
    const turn = {
      meta: { yielded: true, continuationPending: true },
      payloads: [{ text: '{"name":"draft","steps":[]}' }],
    };
    const envelope = mode === "gateway" ? { status: "ok", result: turn } : turn;
    const { deps } = harness(ok(JSON.stringify({ ...envelope, followUpPayloads: [{ text: valid }] })));
    expect(await askAgentForJson(deps, request)).toMatchObject({ ok: true, raw: valid });
  });

  it.each([
    { followUpPayloads: undefined },
    { followUpPayloads: [] },
    { followUpPayloads: [{ isError: true, text: "Follow-up failed" }] },
  ])(
    "does not recover the original draft from an unreadable follow-up (%j)", async ({ followUpPayloads }) => {
      const result = { meta: { yielded: true }, payloads: [{ text: valid }] };
      const { deps } = harness(ok(JSON.stringify({ status: "ok", result, followUpPayloads })));
      expect(await askAgentForJson(deps, request)).toMatchObject({ ok: false });
    },
  );

  it.each([
    { pendingToolCalls: [{ id: "t1", name: "list", arguments: "{}" }] },
    { terminalReply: { disposition: "silent" } },
    { stopReason: "error" },
    { stopReason: "aborted" },
  ])("rejects a draft when the host has no completed answer (%j)", async meta => {
    const { deps } = harness(ok(JSON.stringify({ status: "ok", result: { meta, payloads: [{ text: valid }] } })));
    expect(await askAgentForJson(deps, request)).toMatchObject({ ok: false });
  });

  it("uses the host's final visible answer when payloads include an earlier draft", async () => {
    const result = {
      meta: { finalAssistantVisibleText: valid },
      payloads: [{ text: '{"name":"draft","steps":[]}' }, { text: valid }],
    };
    const { deps } = harness(ok(JSON.stringify({ status: "ok", result })));
    expect(await askAgentForJson(deps, request)).toMatchObject({ ok: true, raw: valid });
  });

  it("identifies an unreadable follow-up and points back to the session before a retry", async () => {
    const result = { meta: { yielded: true }, payloads: [{ text: valid }] };
    const { deps, run } = harness({
      code: 0,
      stdout: JSON.stringify({ status: "ok", result }),
      stderr: "The follow-up finished, but its reply could not be read. It is in session agent:lead:clawsquads:garden:design.",
    });
    const reply = await askAgentForJson(deps, request);
    expect(!reply.ok && reply.errors[0]).toMatch(/follow-up.*check the session/i);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it.each([0, 1])("reports an interrupted error payload even when the CLI exits %i", async code => {
    const payloads = [
      { text: "```javascript\nconst privateProgram = await loadTools();\n```" },
      { isError: true, text: "Tool call interrupted. This run was stopped on request." },
    ];
    const { deps, run } = harness({ code, stdout: JSON.stringify({ payloads }, null, 2), stderr: "" });
    const result = await askAgentForJson(deps, request);
    expect(!result.ok && result.errors[0]).toMatch(/interrupted/i);
    expect(JSON.stringify(result)).not.toContain("privateProgram");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("reports the host's abort cause even if a draft exists", async () => {
    const meta = { aborted: true, error: { kind: "incomplete_turn", message: "Tool execution timed out" } };
    const { deps } = harness(fail(JSON.stringify({ payloads: [{ text: valid }], meta })));
    const result = await askAgentForJson(deps, request);
    expect(!result.ok && result.errors[0]).toContain("Tool execution timed out");
  });

  it("does not use a previously visible draft after an interrupted tool result", async () => {
    const payloads = [{ text: valid }, { text: "Tool call interrupted. This run was stopped on request." }];
    const { deps } = harness(ok(JSON.stringify({ payloads, meta: { finalAssistantVisibleText: valid } })));
    const result = await askAgentForJson(deps, request);
    expect(!result.ok && result.errors[0]).toMatch(/interrupted/i);
  });

  it("does not echo a failed tool program when the CLI returns a compact failure envelope", async () => {
    const payloads = [{ text: "const privateProgram = await loadTools();" }, { text: "failed", isError: true }];
    const { deps } = harness(fail(JSON.stringify({ payloads })));
    const result = await askAgentForJson(deps, request);
    expect(!result.ok && result.errors[0]).toMatch(/error/i);
    expect(JSON.stringify(result)).not.toContain("privateProgram");
  });

  it("keeps a failed turn failed even if it also contains a finished follow-up", async () => {
    const result = { meta: { yielded: true, aborted: true } };
    const { deps } = harness(ok(JSON.stringify({ result, followUpPayloads: [{ text: valid }] })));
    expect(await askAgentForJson(deps, request)).toMatchObject({ ok: false });
  });

  it("reports a stopped tool call without echoing the tool program or retrying the turn", async () => {
    const { deps, run } = harness(reply(
      "```javascript\nconst privateProgram = await loadTools();\n```",
      "```text\nTool call interrupted. This run was stopped on request. No result was recorded.\n```",
    ));
    const result = await askAgentForJson(deps, request);
    expect(result).toMatchObject({ ok: false, sessionKey: "agent:lead:clawsquads:garden:design" });
    expect(!result.ok && result.errors[0]).toMatch(/interrupted/i);
    expect(JSON.stringify(result)).not.toContain("privateProgram");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("uses the cancellation summary on a nonzero exit, not the closing brace of the CLI document", async () => {
    const { deps } = harness(fail(JSON.stringify({ status: "cancelled", summary: "Input withdrawn before turn" }, null, 2)));
    const result = await askAgentForJson(deps, request);
    expect(!result.ok && result.errors[0]).toContain("Input withdrawn before turn");
  });

  it("keeps the underlying CLI error when the gateway reports a failure", async () => {
    const { deps } = harness(fail(JSON.stringify({ status: "failed", error: { message: "Coordinator is offline" } })));
    const result = await askAgentForJson(deps, request);
    expect(!result.ok && result.errors[0]).toContain("Coordinator is offline");
  });

  it("reads a completed agent turn from the CLI's direct payload envelope", async () => {
    const { deps } = harness(ok(JSON.stringify({ payloads: [{ text: valid }] })));
    expect(await askAgentForJson(deps, request)).toMatchObject({ ok: true, raw: valid });
  });

  it("reads the final envelope after a startup notice containing braces", async () => {
    const payload = { status: "ok", result: { payloads: [{ text: valid }] } };
    const stdout = "[plugins] loaded {workboard}\n" + JSON.stringify(payload, null, 2);
    const { deps } = harness(ok(stdout));
    expect(await askAgentForJson(deps, request)).toMatchObject({ ok: true, raw: valid });
  });

  it.each([
    { status: "in_flight" },
    { status: "aborted" },
    { status: "completed", meta: { aborted: true } },
    { status: "ok", meta: { continuationPending: true } },
    { status: "ok", meta: { error: { kind: "incomplete_turn", message: "No final answer" } } },
    { status: "ok", isError: true },
  ])("rejects a partial proposal even when it matches the schema (%j)", async ({ status, meta, isError }) => {
    const { deps } = harness(ok(JSON.stringify({ status, result: { meta, payloads: [{ text: valid, isError }] } })));
    const result = await askAgentForJson(deps, request);
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty("data");
  });

  it("uses the final payload after commentary, status and reasoning on the other stream", async () => {
    const payloads = [
      { isReasoning: true, text: '{"reason":"planning"}' },
      { isStatusNotice: true, text: '{"status":"loading"}' },
      { isCommentary: true, text: '{"draft":true}' },
      { text: valid },
    ];
    const { deps } = harness({ code: 0, stdout: "[plugins] ready", stderr: JSON.stringify({ status: "ok", result: { payloads } }) });
    expect(await askAgentForJson(deps, request)).toMatchObject({ ok: true, raw: valid });
  });

  it("keeps literal markdown fences in a valid JSON value", async () => {
    const raw = JSON.stringify({ name: "code", steps: ["Review ```json\n{}\n```"] });
    const { deps } = harness(reply(raw));
    expect(await askAgentForJson(deps, request)).toMatchObject({ ok: true, data: JSON.parse(raw) });
  });

  it("never validates the envelope against the caller's schema", async () => {
    // The envelope parses as JSON and would satisfy a loose schema; reading the stream directly
    // instead of result.payloads[].text is the bug this test exists to catch.
    const envelopeShaped = z.object({ runId: z.string(), status: z.string() });
    const { deps } = harness(reply('{"runId":"nope","status":"nope"}'));
    const result = await askAgentForJson(deps, {
      agentId: "specialist-one",
      prompt: "propose",
      schema: envelopeShaped,
    });
    expect(result.ok && result.data).toEqual({ runId: "nope", status: "nope" });
  });

  it("returns ok:false when the turn produced no payload (timeout or in_flight)", async () => {
    const { deps } = harness(ok(JSON.stringify({ runId: "run_01", status: "in_flight", result: { payloads: [] } })));
    const result = await askAgentForJson(deps, { agentId: "specialist-one", squadId: "squad-a", purpose: "design", prompt: "propose", schema: proposalSchema });
    expect(result.ok).toBe(false);
    expect(result.ok || result.errors[0]).toMatch(/returned no reply/);
  });

  it("returns ok:false when stdout is not an envelope at all", async () => {
    const { deps } = harness(ok("gateway unreachable"));
    const result = await askAgentForJson(deps, { agentId: "specialist-one", squadId: "squad-a", purpose: "design", prompt: "propose", schema: proposalSchema });
    expect(result.ok).toBe(false);
    expect(result.ok || result.errors[0]).toMatch(/returned no reply/);
  });
});

describe("askAgentForJson: a reply wrapped in prose and a code fence", () => {
  it("still parses via parseJsonOutput after the fence is stripped", async () => {
    const fenced = [
      "Sure, here is my proposal:",
      "```json",
      '{"name":"scout","steps":["survey","report"]}',
      "```",
      "Let me know if you want changes.",
    ].join("\n");
    const { deps } = harness(reply(fenced));
    const result = await askAgentForJson(deps, { agentId: "specialist-one", squadId: "squad-a", purpose: "design", prompt: "propose", schema: proposalSchema });
    expect(result.ok).toBe(true);
    expect(result.ok && result.data).toEqual({ name: "scout", steps: ["survey", "report"] });
  });
});

describe("askAgentForJson: prose with no JSON at all", () => {
  it("returns ok:false instead of throwing", async () => {
    const { deps } = harness(reply("I don't think this needs a specialist."));
    const result = await askAgentForJson(deps, { agentId: "specialist-one", squadId: "squad-a", purpose: "design", prompt: "propose", schema: proposalSchema });
    expect(result.ok).toBe(false);
    expect(result.ok || result.errors[0]).toMatch(/did not reply with JSON/);
  });
});

describe("askAgentForJson: a schema mismatch", () => {
  it("returns ok:false naming the offending field", async () => {
    const { deps } = harness(reply('{"name":"scout"}'));
    const result = await askAgentForJson(deps, { agentId: "specialist-one", squadId: "squad-a", purpose: "design", prompt: "propose", schema: proposalSchema });
    expect(result.ok).toBe(false);
    expect(result.ok || result.errors.some((e) => e.startsWith("steps:"))).toBe(true);
  });

  it("never returns a silent partial object on a wrong-shape reply", async () => {
    const { deps } = harness(reply('{"name":42,"steps":"not-an-array"}'));
    const result = await askAgentForJson(deps, { agentId: "specialist-one", squadId: "squad-a", purpose: "design", prompt: "propose", schema: proposalSchema });
    expect(result.ok).toBe(false);
    expect(result).not.toHaveProperty("data");
  });
});

describe("askAgentForJson: a non-zero exit", () => {
  it("returns ok:false carrying the command error", async () => {
    const { deps } = harness(fail("", '{"message":"agent specialist-one not found"}'));
    const result = await askAgentForJson(deps, { agentId: "specialist-one", squadId: "squad-a", purpose: "design", prompt: "propose", schema: proposalSchema });
    expect(result).toEqual({ ok: false, errors: ["agent specialist-one not found"], sessionKey: "agent:specialist-one:clawsquads:squad-a:design" });
  });
});
