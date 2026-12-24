import { describe, expect, it } from "vitest";
import { z } from "zod";
import { askModelForJson, isCompatibleReturnedModel } from "../../src/runners/ask-model.js";
import { cliCommandTimeoutMs, type ClawCommandRunner } from "../../src/runners/claws-add-runner.js";

const schema = z.object({ answer: z.string() });
const request = (prompt: string) => ({ agentId: "atlas", model: "anthropic/claude-opus-5", prompt, schema });

function host(reply: { code: number; stdout: string; stderr: string }) {
  const seen: { args: string[]; text?: string }[] = [];
  const run: ClawCommandRunner = async (args, text) => {
    seen.push({ args, text });
    return reply;
  };
  return { run, seen };
}

describe("a one-shot model prompt", () => {
  it("requires the verified provider and model in local-only mode without narrowing ordinary router support", () => {
    const key = "local/alpha";
    expect(isCompatibleReturnedModel(key, "remote/local/alpha", "local-only")).toBe(false);
    expect(isCompatibleReturnedModel(key, "remote/local/alpha")).toBe(true);
    expect(isCompatibleReturnedModel(key, "remote/local/alpha", "prefer-local")).toBe(true);
    expect(isCompatibleReturnedModel(key, "local/alpha-20261201", "local-only")).toBe(false);
    expect(isCompatibleReturnedModel(key, "local/alpha-20261201", "current")).toBe(true);
    expect(isCompatibleReturnedModel(key, key, "local-only")).toBe(true);
    expect(isCompatibleReturnedModel("local/family/alpha", "local/family/alpha", "local-only")).toBe(true);
    expect(isCompatibleReturnedModel("alpha", "alpha", "local-only")).toBe(false);
  });

  it("sends a long UTF-8 prompt through standard input", async () => {
    const prompt = "差".repeat(60_000);
    const h = host({ code: 0, stdout: JSON.stringify({ ok: true, provider: "anthropic", model: "claude-opus-5", outputs: [{ text: '{"answer":"yes"}' }] }), stderr: "" });

    expect(await askModelForJson(h.run, request(prompt))).toEqual({ ok: true, data: { answer: "yes" } });

    expect(h.seen).toHaveLength(1);
    expect(h.seen[0]!.text?.startsWith(prompt)).toBe(true);
    expect(h.seen[0]!.text).toContain("JSON");
    expect(h.seen[0]!.args).toContain("--prompt-stdin");
    expect(h.seen[0]!.args).not.toContain("--prompt");
    expect(Math.max(...h.seen[0]!.args.map((arg) => Buffer.byteLength(arg)))).toBeLessThan(4096);
  });

  it("reports a failure from the host command", async () => {
    const h = host({ code: 1, stdout: "", stderr: "model is offline" });
    expect(await askModelForJson(h.run, request("Is it ready?"))).toEqual({ ok: false, errors: ["model is offline"] });
  });

  it("allows CLI startup and shutdown around the gateway's 120 second model call", async () => {
    const h = host({ code: 1, stdout: "", stderr: "model is offline" });
    await askModelForJson(h.run, request("Is it ready?"));
    expect(cliCommandTimeoutMs(h.seen[0]!.args)).toBe(150_000);
    expect(cliCommandTimeoutMs(["infer", "model", "list"])).toBe(120_000);
  });

  it.each(['{"level":"info","msg":"ready"}\n', "model ready "])("reads a model reply after a startup notice %s", async notice => {
    const reply = { ok: true, provider: "anthropic", model: "claude-opus-5", outputs: [{ text: '{"answer":"yes"}' }] };
    const h = host({ code: 0, stdout: notice + JSON.stringify(reply, null, 2), stderr: "" });
    expect(await askModelForJson(h.run, request("Is it ready?"))).toEqual({ ok: true, data: { answer: "yes" } });
  });

  it("keeps an inference failure after a structured startup notice", async () => {
    const error = { ok: false, error: { type: "cli_error", message: "Provider unreachable." } };
    const h = host({ code: 1, stdout: '{"level":"info","msg":"ready"}\n' + JSON.stringify(error, null, 2), stderr: "" });
    expect(await askModelForJson(h.run, request("Is it ready?"))).toEqual({ ok: false, errors: ["Provider unreachable."] });
  });
});
