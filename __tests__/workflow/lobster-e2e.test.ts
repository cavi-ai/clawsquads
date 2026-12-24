// Real end-to-end integration test exercising the genuine `@clawdbot/lobster/core` runtime
// (no mocked Lobster runner) against a real local HTTP `/tools/invoke` server.
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { parseSquadManifest, type SquadManifest, type SquadWorkflow } from "../../src/manifest/squad-manifest.js";
import {
  resolveGatewayInvokeConfigAsync,
  resumeSquadLobsterWorkflow,
  runSquadLobsterWorkflow,
} from "../../src/workflow/lobster/lobster-runner.js";

type RecordedInvoke = {
  auth: string | undefined;
  tool: string;
  action: string;
  sessionKey?: string;
  args: Record<string, unknown>;
};

const dirs: string[] = [];
const servers: http.Server[] = [];

afterEach(async () => {
  while (servers.length) {
    const s = servers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  while (dirs.length) {
    const d = dirs.pop()!;
    await fs.rm(d, { recursive: true, force: true });
  }
});

async function startInvokeServer(opts: {
  expectedToken: string;
  failStep?: string;
}): Promise<{ url: string; calls: RecordedInvoke[] }> {
  const calls: RecordedInvoke[] = [];
  let seq = 0;
  const server = http.createServer(async (req, res) => {
    if (req.method !== "POST" || req.url !== "/tools/invoke") {
      res.writeHead(404).end("not found");
      return;
    }
    const auth = req.headers.authorization;
    if (auth !== `Bearer ${opts.expectedToken}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: { message: "unauthorized" } }));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      tool: string;
      action: string;
      sessionKey?: string;
      args: Record<string, unknown>;
    };
    calls.push({ auth, tool: body.tool, action: body.action, sessionKey: body.sessionKey, args: body.args });

    if (body.tool === "squad_assign") {
      if (opts.failStep && body.args.step === opts.failStep) {
        res.writeHead(400, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error: { message: `refused step ${opts.failStep}` } }));
        return;
      }
      seq += 1;
      const cardId = `card-${String(body.args.step)}-${seq}`;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          result: {
            content: [{ type: "text", text: `Created card ${cardId}` }],
            details: { card: { cardId, agentId: body.args.member, title: body.args.task } },
          },
        }),
      );
      return;
    }

    if (body.tool === "squad_card_status") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: true,
          result: {
            content: [{ type: "text", text: `Card ${String(body.args.cardId)}: done` }],
            details: { card: { cardId: body.args.cardId, status: "done" } },
          },
        }),
      );
      return;
    }

    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: false, error: { message: `unexpected tool ${body.tool}` } }));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("failed to bind loopback port");
  return { url: `http://127.0.0.1:${addr.port}`, calls };
}

async function makeFixture(): Promise<{ manifest: SquadManifest; workflow: SquadWorkflow; stateDir: string }> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-lobster-e2e-"));
  dirs.push(root);
  const stateDir = path.join(root, "lobster-state");
  await fs.mkdir(stateDir, { recursive: true });
  const workflow: SquadWorkflow = {
    id: "launch-reel",
    steps: [
      { id: "brief", title: "Draft brief", runner: "director" },
      { id: "script", title: "Label user's $brief.json.details.card.cardId as $20", runner: "writer", needs: ["brief"] },
      { id: "cut", title: "Assemble rough cut", runner: "editor", needs: ["brief"] },
      {
        id: "publish",
        title: "Publish launch reel",
        runner: "director",
        needs: ["script", "cut"],
        approval: { prompt: "Approve final reel publication?" },
      },
    ],
  };
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "studio",
    sharedDir: path.join(root, "shared"),
    privateRoot: path.join(root, "private"),
    coordinator: { id: "director" },
    specialists: [
      { id: "writer", domain: "copy" },
      { id: "editor", domain: "video" },
    ],
    workflows: [workflow],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return { manifest: parsed.manifest, workflow: parsed.manifest.workflows![0]!, stateDir };
}

describe("Lobster E2E (real @clawdbot/lobster/core runtime)", () => {
  it("runs a 3-wave DAG with special chars, pauses at approval gate, and resumes with propagated parent ids", async () => {
    const token = "test-lobster-token-123";
    const { url, calls } = await startInvokeServer({ expectedToken: token });
    const { manifest, workflow, stateDir } = await makeFixture();

    const first = await runSquadLobsterWorkflow({
      manifest,
      workflow,
      gatewayUrl: url,
      gatewayToken: token,
      stateDir,
    });

    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.status).toBe("needs_approval");
    expect(first.requiresApproval?.prompt).toBe("Approve final reel publication?");
    expect(first.requiresApproval?.resumeToken).toBeTruthy();
    expect(path.dirname(first.pipelinePath)).toBe(path.join(stateDir, "pipelines"));

    const assignBefore = calls.filter((c) => c.tool === "squad_assign");
    expect(assignBefore.map((c) => c.args.step).sort()).toEqual(["brief", "cut", "script"]);
    for (const c of assignBefore) {
      expect(c.sessionKey).toBe("agent:director:clawsquads:studio:wf:launch-reel");
      expect(c.auth).toBe(`Bearer ${token}`);
    }

    const briefCall = assignBefore.find((c) => c.args.step === "brief")!;
    const scriptCall = assignBefore.find((c) => c.args.step === "script")!;
    const cutCall = assignBefore.find((c) => c.args.step === "cut")!;
    expect(briefCall.args.parents).toEqual([]);
    expect(scriptCall.args.task).toBe("Label user's $brief.json.details.card.cardId as $20");
    expect(scriptCall.args.parents).toEqual(["card-brief-1"]);
    expect(cutCall.args.parents).toEqual(["card-brief-1"]);

    // Wave 3 (publish) must NOT have run yet while paused at approve_publish.
    expect(calls.some((c) => c.args.step === "publish")).toBe(false);

    const resumed = await resumeSquadLobsterWorkflow({
      manifest,
      token: first.requiresApproval!.resumeToken,
      approve: true,
      gatewayUrl: url,
      gatewayToken: token,
      stateDir,
    });

    expect(resumed.ok).toBe(true);
    if (!resumed.ok) return;
    expect(resumed.status).toBe("ok");

    const publishCall = calls.find((c) => c.tool === "squad_assign" && c.args.step === "publish");
    expect(publishCall).toBeDefined();
    const expectedScriptId = `card-script-${assignBefore.findIndex((c) => c.args.step === "script") + 1}`;
    const expectedCutId = `card-cut-${assignBefore.findIndex((c) => c.args.step === "cut") + 1}`;
    expect([...(publishCall!.args.parents as string[])].sort()).toEqual([expectedCutId, expectedScriptId].sort());

    const statusCalls = calls.filter((c) => c.tool === "squad_card_status");
    expect(statusCalls).toHaveLength(4);
    expect(statusCalls.map((c) => String(c.args.cardId)).sort()).toEqual([
      "card-brief-1",
      expectedCutId,
      "card-publish-4",
      expectedScriptId,
    ].sort());
  });

  it("cancels a paused approval checkpoint without invoking the gated step", async () => {
    const token = "test-cancel-token";
    const { url, calls } = await startInvokeServer({ expectedToken: token });
    const { manifest, workflow, stateDir } = await makeFixture();

    const first = await runSquadLobsterWorkflow({
      manifest,
      workflow,
      gatewayUrl: url,
      gatewayToken: token,
      stateDir,
    });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.status).toBe("needs_approval");

    const cancelled = await resumeSquadLobsterWorkflow({
      manifest,
      token: first.requiresApproval!.resumeToken,
      cancel: true,
      gatewayUrl: url,
      gatewayToken: token,
      stateDir,
    });
    expect(cancelled).toMatchObject({ ok: true, status: "cancelled" });
    expect(calls.some((c) => c.args.step === "publish")).toBe(false);
  });

  it("fails the pipeline cleanly when /tools/invoke returns HTTP 400", async () => {
    const token = "test-fail-token";
    const { url } = await startInvokeServer({ expectedToken: token, failStep: "script" });
    const { manifest, workflow, stateDir } = await makeFixture();

    const res = await runSquadLobsterWorkflow({
      manifest,
      workflow,
      gatewayUrl: url,
      gatewayToken: token,
      stateDir,
    });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors[0]).toContain("refused step script");
    }
  });

  it("uses the configured SecretRef over an inherited token when starting and resuming", async () => {
    const secretToken = "lobster-secretref-test-token";
    const { url, calls } = await startInvokeServer({ expectedToken: secretToken });
    const port = Number(new URL(url).port);
    const { manifest, workflow, stateDir } = await makeFixture();
    const tokenFile = path.join(path.dirname(stateDir), "gateway-token.txt");
    await fs.writeFile(tokenFile, `${secretToken}\n`, { mode: 0o600 });

    const hostConfig = {
      gateway: {
        port,
        auth: {
          token: { source: "file", provider: "gateway_token", id: "value" },
        },
      },
      secrets: {
        providers: {
          gateway_token: { source: "file", path: tokenFile, mode: "singleValue" },
        },
      },
    };

    const env = { OPENCLAW_GATEWAY_TOKEN: "stale-test-token" };
    const res = await runSquadLobsterWorkflow({
      manifest,
      workflow,
      hostConfig,
      env,
      stateDir,
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.status).toBe("needs_approval");
    const resumed = await resumeSquadLobsterWorkflow({
      manifest,
      token: res.requiresApproval?.resumeToken,
      hostConfig,
      env,
      stateDir,
    });
    expect(resumed).toMatchObject({ ok: true, status: "ok" });
    expect(calls.some((call) => call.args.step === "publish")).toBe(true);
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) {
      expect(c.auth).toBe(`Bearer ${secretToken}`);
    }
  });

  it("reports a failed SecretRef without publishing provider diagnostics", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-secretref-error-"));
    dirs.push(dir);
    const rejected = resolveGatewayInvokeConfigAsync({
      hostConfig: {
        gateway: { auth: { token: { source: "file", provider: "gateway_token", id: "value" } } },
        secrets: { providers: { gateway_token: { source: "file", path: path.join(dir, "missing.txt"), mode: "singleValue" } } },
      },
      env: {},
    });
    await expect(rejected).rejects.toMatchObject({ message: "Failed to resolve gateway.auth.token SecretRef. Check the configured secret provider." });
  });

  it("never resolves or forwards a local SecretRef token to a non-matching gateway origin", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-secretref-origin-"));
    dirs.push(dir);
    const tokenFile = path.join(dir, "gateway-token.txt");

    const hostConfig = {
      gateway: {
        port: 18789,
        auth: {
          token: { source: "file", provider: "gateway_token", id: "value" },
        },
      },
      secrets: {
        providers: {
          gateway_token: { source: "file", path: tokenFile, mode: "singleValue" },
        },
      },
    };

    const resolved = await resolveGatewayInvokeConfigAsync({
      hostConfig,
      gatewayUrl: "http://127.0.0.1:19999",
      env: {},
    });
    expect(resolved.url).toBe("http://127.0.0.1:19999");
    expect(resolved.token).toBeUndefined();
  });
});
