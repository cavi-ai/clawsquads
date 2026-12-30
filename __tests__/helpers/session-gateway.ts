import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { GatewayClient } from "openclaw/plugin-sdk/gateway-runtime";
import { openclawCliRunner } from "../../src/runners/claws-add-runner.js";
import { onTestFinished } from "vitest";
import { createInternalBoardPort } from "../../src/workboard/internal-board-store.js";
import { PANEL_ACTION_PATH, PANEL_PATH } from "../../src/control-ui/register/constants.js";

export async function sessionGateway() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "squad-session-")));
  const portProbe = createServer();
  portProbe.listen(0, "127.0.0.1");
  await once(portProbe, "listening");
  const address = portProbe.address();
  await new Promise<void>((resolve) => portProbe.close(() => resolve()));
  if (!address || typeof address === "string") throw new Error("Missing loopback port");
  const port = address.port;
  const token = randomUUID();
  const url = `http://127.0.0.1:${port}`;
  const config = path.join(root, "openclaw.json");
  const ledgerPath = path.join(root, "ledger.sqlite");
  const squad = path.join(root, "squads", "studio");
  const sharedDir = path.join(squad, "shared");
  const privateRoot = path.join(squad, "members");
  const workspace = path.join(privateRoot, "editor");
  await fs.mkdir(sharedDir, { recursive: true });
  await fs.mkdir(workspace, { recursive: true });
  const board = createInternalBoardPort({ stateDir: path.join(root, "clawsquads", "boards"), run: openclawCliRunner() });
  const draft = await board.createCard({ boardId: "studio", agentId: "editor", title: "Review the final report", priority: "normal" });
  if (!draft.ok) throw new Error(draft.errors.join(", "));
  const review = await board.moveCard({ id: draft.value.cardId, status: "review" });
  if (!review.ok) throw new Error(review.errors.join(", "));
  await fs.writeFile(path.join(squad, "squad.json"), JSON.stringify({
    schemaVersion: 1, id: "studio", name: "Studio Ops", sharedDir, privateRoot,
    coordinator: { id: "editor", role: "planner" }, specialists: [], sandbox: { enabled: false },
    board: { adapter: "internal" }, workflowEngine: "workboard",
    workflows: [{ id: "publish", name: "Publish report", steps: [
      { id: "review", title: "Send the report", runner: "editor", approval: { prompt: "Share the approved entries?" } },
    ] }],
  }));
  await fs.writeFile(config, JSON.stringify({
    gateway: { mode: "local", port, bind: "loopback", auth: { mode: "token", token } },
    agents: { list: [{ id: "editor", default: true, workspace }] },
    plugins: { allow: ["clawsquads"], load: { paths: [process.cwd()] },
      entries: { clawsquads: { enabled: true, config: { ledgerPath, squadsDir: path.dirname(squad) } } } },
  }), { mode: 0o600 });
  const env = {
    PATH: process.env.PATH, HOME: root, OPENCLAW_HOME: root, OPENCLAW_STATE_DIR: root,
    OPENCLAW_CONFIG_PATH: config, OPENCLAW_GATEWAY_PORT: String(port), OPENCLAW_GATEWAY_TOKEN: token,
  };
  const cli = path.resolve("node_modules/openclaw/openclaw.mjs");
  const server = spawn(process.execPath, [cli, "gateway", "run"], { env, stdio: ["ignore", "pipe", "pipe"] });
  const closed = once(server, "close");
  let client: GatewayClient | undefined;
  onTestFinished(async () => {
    await client?.stopAndWait();
    if (server.exitCode === null && !server.signalCode) server.kill();
    await closed;
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
  }, 15_000);
  let output = "";
  let pluginLog = "";
  const capture = (chunk: Buffer) => {
    const lines = chunk.toString().split("\n").filter(line => !/token|password|secret|credential/i.test(line));
    pluginLog = (pluginLog + lines.filter(line => /clawsquads|error|failed/i.test(line)).join("\n")).slice(-3000);
    output = (output + lines.join("\n")).slice(-1800);
  };
  const diagnostics = () => `${pluginLog}\n${output}`.replaceAll(token, "[redacted]");
  server.stdout.on("data", capture);
  server.stderr.on("data", capture);
  const until = Date.now() + 90_000;
  while (!(await fetch(url + "/readyz").catch(() => undefined))?.ok) {
    if (server.exitCode !== null || server.signalCode || Date.now() > until) {
      throw new Error(`OpenClaw did not start. ${diagnostics()}`);
    }
    await delay(200);
  }
  const connected = Promise.withResolvers<void>();
  client = new GatewayClient({
    env, url: `ws://127.0.0.1:${port}`, token, clientName: "cli", mode: "cli",
    scopes: ["operator.admin", "operator.read", "operator.write", "operator.approvals"], caps: ["approvals"],
    onHelloOk: () => connected.resolve(), onConnectError: connected.reject,
  });
  client.start();
  await connected.promise;
  async function call<T = Record<string, unknown>>(method: string, params: object = {}): Promise<T> {
    try {
      return await client!.request<T>(method, params);
    } catch (error) {
      throw new Error(`${method}: ${String(error)}\n${diagnostics()}`.replaceAll(token, "[redacted]"));
    }
  }
  const key = "agent:editor:main";
  await call("sessions.patch", { key, label: "Editorial review" });
  const { session } = await call<{ session: { sessionId: string; lifecycleRevision: string | null } }>("sessions.describe", { key, agentId: "editor" });
  if (!session?.sessionId) throw new Error("OpenClaw did not create the review session");
  async function panelAction(action: "workflow-approve" | "workflow-start", args: object) {
    const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const read = await fetch(url + PANEL_PATH + "?squad=studio&snapshot=1", { headers });
    if (!read.ok) throw new Error(`Read panel returned ${read.status}`);
    const { nonce } = await read.json();
    const write = await fetch(url + PANEL_ACTION_PATH, { method: "POST", headers,
      body: JSON.stringify({ action, squad: "studio", args, nonce }) });
    const result = await write.json();
    if (!write.ok) throw new Error(`${action} failed: ${result.errors?.join(", ")}\n${diagnostics()}`.replaceAll(token, "[redacted]"));
    return result;
  }
  return { board, cardId: draft.value.cardId, call, ledgerPath, diagnostics,
    decide: (args: object) => panelAction("workflow-approve", args),
    start: (args: object) => panelAction("workflow-start", args),
    async disconnectReviewer() {
      await client?.stopAndWait();
      client = undefined;
    },
    url: `${url}/chat?session=${encodeURIComponent(key)}#token=${token}`,
    session: { agentId: "editor", sessionKey: key, sessionId: session.sessionId, lifecycleRevision: session.lifecycleRevision } };
}
