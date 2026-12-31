import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { langGraphEngineAdapter } from "../../src/workflow/adapters/index.js";
import { langGraphCheckpointPath, loadLangGraphCheckpoint } from "../../src/workflow/adapters/langgraph-checkpoints.js";

// The local LangGraph checkpoint must close cleanly when its remote thread is gone (404) or the
// configured endpoint changed, both when the operator cancels a gate and when a new run starts.

function sampleManifest(): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "studio-team",
    name: "Studio Team",
    sharedDir: "/srv/studio/shared",
    privateRoot: "/srv/studio/private",
    coordinator: { id: "lead", role: "director" },
    specialists: [{ id: "writer", role: "scriptwriter" }],
    workflows: [{
      id: "release-cut",
      steps: [
        { id: "draft", title: "Draft", runner: "writer" },
        { id: "publish", title: "Publish", runner: "lead", needs: ["draft"], approval: { prompt: "Publish?" } },
      ],
    }],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

const ENDPOINT = "http://127.0.0.1:8123";
const MOVED_ENDPOINT = "http://127.0.0.1:9456";
const dirs: string[] = [];

afterEach(async () => {
  while (dirs.length) await fs.rm(dirs.pop()!, { recursive: true, force: true });
});

type Route = (url: string, init?: RequestInit) => Response | undefined;

/** A LangGraph Server stand-in at the HTTP boundary; records every request it receives. */
function server(route: Route) {
  const calls: Array<{ url: string; method: string }> = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? "GET" });
    const res = route(url, init);
    if (!res) throw new Error(`unexpected request ${init?.method ?? "GET"} ${url}`);
    return res;
  });
  return { fetch, calls };
}

async function setup() {
  const manifest = sampleManifest();
  const workflow = manifest.workflows![0]!;
  const stateDir = await fs.mkdtemp(path.join(os.tmpdir(), "cs-langgraph-close-"));
  dirs.push(stateDir);
  const file = langGraphCheckpointPath(manifest.id, workflow.id, stateDir);
  return { manifest, workflow, stateDir, file };
}

/** Runs once against a server that parks the thread on the publish gate. */
async function openGate(ctx: Awaited<ReturnType<typeof setup>>, threadId = "thread-a") {
  const { fetch } = server((url) => {
    if (url === `${ENDPOINT}/threads`) return Response.json({ thread_id: threadId });
    if (url.endsWith(`/threads/${threadId}/runs/wait`)) {
      return Response.json({ __interrupt__: [{ id: "gate-1", value: { stepId: "publish" } }] });
    }
  });
  const res = await langGraphEngineAdapter.run({
    manifest: ctx.manifest, workflow: ctx.workflow, stateDir: ctx.stateDir, env: { LANGGRAPH_API_URL: ENDPOINT }, fetch,
  });
  expect(res).toMatchObject({ ok: true, status: "needs_approval", threadId });
  expect(await loadLangGraphCheckpoint(ctx.file)).toMatchObject({ threadId, approvals: [{ stepId: "publish", approvalId: "gate-1" }] });
  expect((await loadLangGraphCheckpoint(ctx.file))?.closed).toBeUndefined();
}

/** Runs once against a server whose thread state is briefly unavailable: an open checkpoint with no approvals. */
async function openUnresolvedRun(ctx: Awaited<ReturnType<typeof setup>>) {
  const { fetch } = server((url) => {
    if (url === `${ENDPOINT}/threads`) return Response.json({ thread_id: "thread-a" });
    if (url.endsWith("/runs/wait")) return Response.json({ status: "interrupted" });
    if (url.endsWith("/state")) return new Response("", { status: 503 });
  });
  expect(await langGraphEngineAdapter.run({
    manifest: ctx.manifest, workflow: ctx.workflow, stateDir: ctx.stateDir, env: { LANGGRAPH_API_URL: ENDPOINT }, fetch,
  })).toMatchObject({ ok: true, status: "needs_approval", threadId: "thread-a", approvals: [] });
  expect(await loadLangGraphCheckpoint(ctx.file)).toMatchObject({ threadId: "thread-a", approvals: [] });
}

const resume = (ctx: Awaited<ReturnType<typeof setup>>, fetch: typeof globalThis.fetch, approved: boolean, endpoint = ENDPOINT) =>
  langGraphEngineAdapter.resume!({
    manifest: ctx.manifest, workflow: ctx.workflow, stateDir: ctx.stateDir,
    threadId: "thread-a", stepId: "publish", approvalId: "gate-1", approved,
    env: { LANGGRAPH_API_URL: endpoint }, fetch,
  });

describe("LangGraph checkpoint closes on a vanished thread or a changed endpoint", () => {
  it("cancelling a gate whose remote thread returns 404 closes the checkpoint without posting a resume", async () => {
    const ctx = await setup();
    await openGate(ctx);
    const remote = server((url) => (url === `${ENDPOINT}/threads/thread-a` ? new Response("", { status: 404 }) : undefined));

    expect(await resume(ctx, remote.fetch, false)).toMatchObject({
      ok: true, status: "cancelled", threadId: "thread-a", message: expect.stringContaining("no longer exists"),
    });
    expect(remote.calls).toEqual([{ url: `${ENDPOINT}/threads/thread-a`, method: "GET" }]);
    expect(await loadLangGraphCheckpoint(ctx.file)).toMatchObject({ threadId: "thread-a", closed: true });

    // The closed gate cannot be resolved twice, and no longer blocks a fresh run.
    expect(await resume(ctx, remote.fetch, false)).toMatchObject({ ok: false, errors: [expect.stringContaining("already been resolved")] });
    expect(remote.calls).toHaveLength(1);
    await openGate(ctx, "thread-b");
  });

  it("approving a gate whose remote thread returns 404 fails and keeps the checkpoint open", async () => {
    const ctx = await setup();
    await openGate(ctx);
    const remote = server((url) => (url === `${ENDPOINT}/threads/thread-a` ? new Response("", { status: 404 }) : undefined));

    expect(await resume(ctx, remote.fetch, true)).toMatchObject({ ok: false, errors: [expect.stringContaining("(404)")] });
    const saved = await loadLangGraphCheckpoint(ctx.file);
    expect(saved).toMatchObject({ threadId: "thread-a", approvals: [{ approvalId: "gate-1" }] });
    expect(saved?.closed).toBeUndefined();
  });

  it("verifies the recovered live interrupt before rejecting an unresolved checkpoint", async () => {
    const ctx = await setup();
    await openUnresolvedRun(ctx);
    let activeApproval = "different-gate";
    const remote = server((url) => {
      if (url.endsWith("/threads/thread-a")) return Response.json({ metadata: {
        squad_id: ctx.manifest.id, workflow_id: ctx.workflow.id, assistant_id: ctx.workflow.id,
      } });
      if (url.endsWith("/state")) return Response.json({
        tasks: [{ interrupts: [{ id: activeApproval, value: { stepId: "publish" } }] }],
      });
      if (url.endsWith("/runs/wait")) return Response.json({ status: "success" });
    });
    expect(await resume(ctx, remote.fetch, false)).toMatchObject({
      ok: false, errors: [expect.stringContaining("does not match a pending LangGraph interrupt")],
    });
    expect(remote.calls.map(({ method }) => method)).toEqual(["GET", "GET"]);
    expect((await loadLangGraphCheckpoint(ctx.file))?.closed).toBeUndefined();

    activeApproval = "gate-1";
    expect(await resume(ctx, remote.fetch, false)).toMatchObject({ ok: true, status: "cancelled" });
    expect(remote.calls.map(({ method }) => method)).toEqual(["GET", "GET", "GET", "GET", "POST"]);
    expect((await loadLangGraphCheckpoint(ctx.file))?.closed).toBe(true);
  });

  it("cancelling after the endpoint changed closes the checkpoint without contacting either server", async () => {
    const ctx = await setup();
    await openGate(ctx);
    const remote = server(() => undefined);

    expect(await resume(ctx, remote.fetch, true, MOVED_ENDPOINT)).toMatchObject({
      ok: false, errors: [expect.stringContaining("does not match the saved LangGraph checkpoint")],
    });
    expect((await loadLangGraphCheckpoint(ctx.file))?.closed).toBeUndefined();

    expect(await resume(ctx, remote.fetch, false, MOVED_ENDPOINT)).toMatchObject({
      ok: true, status: "cancelled", message: expect.stringContaining("endpoint changed"),
    });
    expect(remote.fetch).not.toHaveBeenCalled();
    expect(await loadLangGraphCheckpoint(ctx.file)).toMatchObject({ threadId: "thread-a", closed: true });
  });

  it("a new run whose saved thread returns 404 closes the checkpoint and starts a fresh thread", async () => {
    const ctx = await setup();
    await openUnresolvedRun(ctx);
    const remote = server((url) => {
      if (url === `${ENDPOINT}/threads/thread-a/state`) return new Response("", { status: 404 });
      if (url === `${ENDPOINT}/threads`) return Response.json({ thread_id: "thread-b" });
      if (url === `${ENDPOINT}/threads/thread-b/runs/wait`) return Response.json({ status: "success", next: [] });
    });

    expect(await langGraphEngineAdapter.run({
      manifest: ctx.manifest, workflow: ctx.workflow, stateDir: ctx.stateDir, env: { LANGGRAPH_API_URL: ENDPOINT }, fetch: remote.fetch,
    })).toMatchObject({ ok: true, status: "ok", threadId: "thread-b" });
    expect(remote.calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      `GET ${ENDPOINT}/threads/thread-a/state`,
      `POST ${ENDPOINT}/threads`,
      `POST ${ENDPOINT}/threads/thread-b/runs/wait`,
    ]);
    // The finished run saved no new checkpoint, so the vanished thread stays closed.
    expect(await loadLangGraphCheckpoint(ctx.file)).toMatchObject({ threadId: "thread-a", closed: true });
  });

  it("a new run whose saved thread is temporarily unavailable keeps the checkpoint open", async () => {
    const ctx = await setup();
    await openUnresolvedRun(ctx);
    const remote = server((url) => (url === `${ENDPOINT}/threads/thread-a/state` ? new Response("", { status: 502 }) : undefined));

    expect(await langGraphEngineAdapter.run({
      manifest: ctx.manifest, workflow: ctx.workflow, stateDir: ctx.stateDir, env: { LANGGRAPH_API_URL: ENDPOINT }, fetch: remote.fetch,
    })).toMatchObject({ ok: false, errors: [expect.stringContaining("(502)")] });
    expect(remote.calls).toHaveLength(1);
    const saved = await loadLangGraphCheckpoint(ctx.file);
    expect(saved).toMatchObject({ threadId: "thread-a" });
    expect(saved?.closed).toBeUndefined();
  });

  it("a new run after the endpoint changed is refused until the stale gate is cancelled, then starts on the new server", async () => {
    const ctx = await setup();
    await openGate(ctx);
    const remote = server((url) => {
      if (url === `${MOVED_ENDPOINT}/threads`) return Response.json({ thread_id: "thread-c" });
      if (url === `${MOVED_ENDPOINT}/threads/thread-c/runs/wait`) {
        return Response.json({ __interrupt__: [{ id: "gate-2", value: { stepId: "publish" } }] });
      }
    });
    const runMoved = () => langGraphEngineAdapter.run({
      manifest: ctx.manifest, workflow: ctx.workflow, stateDir: ctx.stateDir, env: { LANGGRAPH_API_URL: MOVED_ENDPOINT }, fetch: remote.fetch,
    });

    expect(await runMoved()).toMatchObject({ ok: false, errors: [expect.stringContaining("already has a LangGraph run")] });
    expect(remote.fetch).not.toHaveBeenCalled();
    expect((await loadLangGraphCheckpoint(ctx.file))?.closed).toBeUndefined();

    expect(await resume(ctx, remote.fetch, false, MOVED_ENDPOINT)).toMatchObject({ ok: true, status: "cancelled" });
    expect(remote.fetch).not.toHaveBeenCalled();
    expect(await loadLangGraphCheckpoint(ctx.file)).toMatchObject({ threadId: "thread-a", closed: true });

    expect(await runMoved()).toMatchObject({ ok: true, status: "needs_approval", threadId: "thread-c" });
    const saved = await loadLangGraphCheckpoint(ctx.file);
    expect(saved).toMatchObject({ threadId: "thread-c", approvals: [{ stepId: "publish", approvalId: "gate-2" }] });
    expect(saved?.closed).toBeUndefined();
  });

  it("keeps the checkpoint open on a malformed 200 JSON response mentioning 404", async () => {
    const ctx = await setup();
    await openUnresolvedRun(ctx);
    const malformed = server((url) => (url === `${ENDPOINT}/threads/thread-a/state`
      ? new Response("x".repeat(404) + "{", { status: 200, headers: { "content-type": "application/json" } })
      : undefined));
    expect(await langGraphEngineAdapter.run({
      manifest: ctx.manifest, workflow: ctx.workflow, stateDir: ctx.stateDir, env: { LANGGRAPH_API_URL: ENDPOINT }, fetch: malformed.fetch,
    })).toMatchObject({ ok: false });
    expect((await loadLangGraphCheckpoint(ctx.file))?.closed).toBeUndefined();
  });

  it("refuses to close a checkpoint with recorded approvals on endpoint change when approvalId mismatches", async () => {
    const ctx = await setup();
    await openGate(ctx);
    const remote = server(() => undefined);
    expect(await langGraphEngineAdapter.resume!({
      manifest: ctx.manifest, workflow: ctx.workflow, stateDir: ctx.stateDir,
      threadId: "thread-a", stepId: "publish", approvalId: "wrong-gate", approved: false,
      env: { LANGGRAPH_API_URL: MOVED_ENDPOINT }, fetch: remote.fetch,
    })).toMatchObject({ ok: false, errors: [expect.stringContaining("does not match")] });
    expect((await loadLangGraphCheckpoint(ctx.file))?.closed).toBeUndefined();
  });

  it("allows cancelling an empty-approvals checkpoint on the matching endpoint while still refusing approval", async () => {
    const ctx = await setup();
    await openUnresolvedRun(ctx);
    const remote = server((url) => (url === `${ENDPOINT}/threads/thread-a` ? new Response("", { status: 404 }) : undefined));
    expect(await resume(ctx, remote.fetch, true, ENDPOINT)).toMatchObject({
      ok: false,
      errors: [expect.stringContaining("does not match")],
    });
    expect((await loadLangGraphCheckpoint(ctx.file))?.closed).toBeUndefined();
    expect(await resume(ctx, remote.fetch, false, ENDPOINT)).toMatchObject({
      ok: true,
      status: "cancelled",
      message: expect.stringContaining("no longer exists"),
    });
    expect(await loadLangGraphCheckpoint(ctx.file)).toMatchObject({ threadId: "thread-a", closed: true });
  });
});
