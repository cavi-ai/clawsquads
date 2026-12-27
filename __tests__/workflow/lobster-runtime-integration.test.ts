// Real runtime integration test exercising the genuine `@clawdbot/lobster/core` runtime
// against a real loopback HTTP `/tools/invoke` server backed by the registered ClawSquads
// plugin tools (`squad_assign`, `squad_card_status`) and internal board files on disk.
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import plugin from "../../index.js";
import type { WorkboardCardRecord } from "../../src/host/host-port.js";
import { parseSquadManifest, type SquadManifest, type SquadWorkflow } from "../../src/manifest/squad-manifest.js";
import { createInternalBoardPort } from "../../src/workboard/adapters/index.js";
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

type Tool = {
  name: string;
  execute: (
    id: string,
    params: Record<string, unknown>,
  ) => Promise<{ content: Array<{ text: string }>; details?: Record<string, unknown> }>;
};
type ToolEntry = Tool | ((ctx: { agentId?: string; sessionKey?: string }) => Tool);

const fixtureDirs: string[] = [];
const secretRefDirs: string[] = [];
const servers: http.Server[] = [];

afterAll(async () => {
  while (fixtureDirs.length) {
    const d = fixtureDirs.pop()!;
    await fs.rm(d, { recursive: true, force: true });
  }
});

afterEach(async () => {
  while (servers.length) {
    const s = servers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  vi.unstubAllEnvs();
  while (secretRefDirs.length) {
    const d = secretRefDirs.pop()!;
    await fs.rm(d, { recursive: true, force: true });
  }
});

function internalBoardsDir(root: string): string {
  return path.join(root, "state", "clawsquads", "boards");
}

function cardParents(card: WorkboardCardRecord): string[] {
  if (Array.isArray(card.parents)) {
    return card.parents.filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
  }
  const links = (card.metadata as { links?: Array<{ type?: string; targetCardId?: string }> } | undefined)?.links;
  if (!Array.isArray(links)) return [];
  return links
    .filter((link) => link?.type === "parent" && typeof link.targetCardId === "string" && link.targetCardId.length > 0)
    .map((link) => link.targetCardId!);
}

async function listBoardCards(root: string, boardId: string): Promise<WorkboardCardRecord[]> {
  const port = createInternalBoardPort({ stateDir: internalBoardsDir(root) });
  const listed = await port.listCards(boardId, { includeArchived: true });
  if (!listed.ok) throw new Error(listed.errors.join("; "));
  return listed.value;
}

async function startRealPluginInvokeServer(opts: {
  expectedToken: string;
  root: string;
  manifest: SquadManifest;
  omitMembers?: string[];
}): Promise<{ url: string; calls: RecordedInvoke[] }> {
  const { root, manifest } = opts;
  const omitted = new Set(opts.omitMembers ?? []);
  const stateDir = path.join(root, "state");
  vi.stubEnv("OPENCLAW_STATE_DIR", stateDir);

  const squadsDir = path.join(root, "squads");
  const squadDir = path.join(squadsDir, manifest.id);
  await fs.mkdir(squadDir, { recursive: true });
  await fs.mkdir(manifest.sharedDir, { recursive: true });
  await fs.mkdir(manifest.privateRoot, { recursive: true });

  const specialists = manifest.specialists.filter((entry) => !omitted.has(entry.id));
  const diskManifest = {
    schemaVersion: 1,
    id: manifest.id,
    sharedDir: manifest.sharedDir,
    privateRoot: manifest.privateRoot,
    coordinator: manifest.coordinator,
    specialists,
    workflows: manifest.workflows,
  };
  await fs.writeFile(path.join(squadDir, "squad.json"), JSON.stringify(diskManifest), "utf8");

  const entries: Record<string, { workspace: string }> = {};
  for (const member of [manifest.coordinator, ...specialists]) {
    const workspace = path.join(root, "workspaces", member.id);
    await fs.mkdir(workspace, { recursive: true });
    entries[member.id] = { workspace };
  }

  const tools = new Map<string, ToolEntry>();
  const ignore = () => {};
  plugin.register({
    pluginConfig: { squadsDir, memoryDir: path.join(root, "memory") },
    config: { plugins: { entries: { workboard: { enabled: false } } }, agents: { entries } },
    logger: { info: ignore, warn: ignore, error: ignore, debug: ignore },
    registerTool: (entry: ToolEntry, toolOpts: { name: string }) => tools.set(toolOpts.name, entry),
    registerCli: ignore,
    on: ignore,
    registerHttpRoute: ignore,
    registerMemoryCorpusSupplement: ignore,
    registerGatewayMethod: ignore,
    session: { controls: { registerControlUiDescriptor: ignore } },
  } as unknown as OpenClawPluginApi);

  const calls: RecordedInvoke[] = [];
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

    const entry = tools.get(body.tool);
    if (!entry) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: { message: `tool not registered: ${body.tool}` } }));
      return;
    }
    const agentId = /^agent:([^:]+):/.exec(body.sessionKey ?? "")?.[1];
    try {
      const tool = typeof entry === "function" ? entry({ agentId, sessionKey: body.sessionKey }) : entry;
      const result = await tool.execute("lobster-invoke", body.args);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, result }));
    } catch (error) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ok: false,
          error: { message: error instanceof Error ? error.message : String(error) },
        }),
      );
    }
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("failed to bind loopback port");
  return { url: `http://127.0.0.1:${addr.port}`, calls };
}

async function makeFixture(): Promise<{
  root: string;
  manifest: SquadManifest;
  workflow: SquadWorkflow;
  stateDir: string;
}> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-lobster-int-")));
  fixtureDirs.push(root);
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
  return { root, manifest: parsed.manifest, workflow: parsed.manifest.workflows![0]!, stateDir };
}

describe("Lobster runtime integration (real @clawdbot/lobster/core + real plugin tools over HTTP)", () => {
  it("runs a 3-wave DAG with special chars, pauses at approval gate, and resumes with propagated parent ids", async ({ onTestFinished }) => {
    const token = "test-lobster-token-123";
    const { root, manifest, workflow, stateDir } = await makeFixture();
    const previousStateDir = process.env.OPENCLAW_STATE_DIR;
    onTestFinished(async () => {
      expect(process.env.OPENCLAW_STATE_DIR).toBe(previousStateDir);
      expect(await listBoardCards(root, manifest.id)).toHaveLength(4);
      await fs.access(stateDir);
    });
    const { url, calls } = await startRealPluginInvokeServer({ expectedToken: token, root, manifest });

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

    const cardsBefore = await listBoardCards(root, manifest.id);
    expect(cardsBefore).toHaveLength(3);
    const briefCard = cardsBefore.find((card) => card.title === "Draft brief")!;
    const scriptCard = cardsBefore.find((card) => card.title === "Label user's $brief.json.details.card.cardId as $20")!;
    const cutCard = cardsBefore.find((card) => card.title === "Assemble rough cut")!;
    expect(briefCard).toBeDefined();
    expect(scriptCard).toBeDefined();
    expect(cutCard).toBeDefined();

    const briefCall = assignBefore.find((c) => c.args.step === "brief")!;
    const scriptCall = assignBefore.find((c) => c.args.step === "script")!;
    const cutCall = assignBefore.find((c) => c.args.step === "cut")!;
    expect(briefCall.args.parents).toEqual([]);
    expect(scriptCall.args.task).toBe("Label user's $brief.json.details.card.cardId as $20");
    expect(scriptCall.args.parents).toEqual([briefCard.id]);
    expect(cutCall.args.parents).toEqual([briefCard.id]);
    expect(cardParents(scriptCard)).toEqual([briefCard.id]);
    expect(cardParents(cutCard)).toEqual([briefCard.id]);

    // Wave 3 (publish) must NOT have run yet while paused at approve_publish.
    expect(calls.some((c) => c.args.step === "publish")).toBe(false);
    expect(cardsBefore.some((card) => card.title === "Publish launch reel")).toBe(false);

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

    const cardsAfter = await listBoardCards(root, manifest.id);
    expect(cardsAfter).toHaveLength(4);
    const publishCard = cardsAfter.find((card) => card.title === "Publish launch reel")!;
    expect(publishCard).toBeDefined();
    // squad_assign holds workflow approval steps until released: "scheduled" while parents are unfinished.
    expect(publishCard.status).toBe("scheduled");
    expect(publishCard.labels).toContain("clawsquads:awaiting-approval");
    expect([...cardParents(publishCard)].sort()).toEqual([String(cutCard.id), String(scriptCard.id)].sort());

    const publishCall = calls.find((c) => c.tool === "squad_assign" && c.args.step === "publish");
    expect(publishCall).toBeDefined();
    expect([...(publishCall!.args.parents as string[])].sort()).toEqual([String(cutCard.id), String(scriptCard.id)].sort());

    const statusCalls = calls.filter((c) => c.tool === "squad_card_status");
    expect(statusCalls).toHaveLength(4);
    expect(statusCalls.map((c) => String(c.args.cardId)).sort()).toEqual([
      String(briefCard.id),
      String(cutCard.id),
      String(publishCard.id),
      String(scriptCard.id),
    ].sort());
  });

  it("cancels a paused approval checkpoint without invoking the gated step", async () => {
    const token = "test-cancel-token";
    const { root, manifest, workflow, stateDir } = await makeFixture();
    const { url, calls } = await startRealPluginInvokeServer({ expectedToken: token, root, manifest });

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
    expect(await listBoardCards(root, manifest.id)).toHaveLength(3);
  });

  it("fails the pipeline cleanly when the real squad_assign tool refuses a missing member with HTTP 400", async () => {
    const token = "test-fail-token";
    const { root, manifest, workflow, stateDir } = await makeFixture();
    await startRealPluginInvokeServer({
      expectedToken: token,
      root,
      manifest,
      omitMembers: ["writer"],
    }).then(async ({ url }) => {
      const res = await runSquadLobsterWorkflow({
        manifest,
        workflow,
        gatewayUrl: url,
        gatewayToken: token,
        stateDir,
      });
      expect(res.ok).toBe(false);
      if (!res.ok) {
        expect(res.errors[0]).toContain("writer");
      }
    });
  });

  it("uses the configured SecretRef over an inherited token when starting and resuming", async () => {
    const secretToken = "lobster-secretref-test-token";
    const { root, manifest, workflow, stateDir } = await makeFixture();
    const { url, calls } = await startRealPluginInvokeServer({ expectedToken: secretToken, root, manifest });
    const port = Number(new URL(url).port);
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
    expect(await listBoardCards(root, manifest.id)).toHaveLength(4);
  });

  it("reports a failed SecretRef without publishing provider diagnostics", async ({ onTestFinished }) => {
    const previousStateDir = process.env.OPENCLAW_STATE_DIR;
    onTestFinished(() => {
      expect(process.env.OPENCLAW_STATE_DIR).toBe(previousStateDir);
    });
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-secretref-error-"));
    secretRefDirs.push(dir);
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
    secretRefDirs.push(dir);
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
