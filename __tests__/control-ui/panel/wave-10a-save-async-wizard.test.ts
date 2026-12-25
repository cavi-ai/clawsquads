import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import type { OpenClawPluginApi } from "../../../api.js";
import { createSquad } from "../../../src/squad/lifecycle/create-squad.js";
import { tabChunk } from "../../helpers/tab-chunk.js";
import { ASYNC_PANEL_ACTIONS, PANEL_ACTION_PATH, PANEL_MANIFEST_PATH, PANEL_PATH, registerControlUiPanel } from "../../../src/control-ui/register.js";
import { openLedger } from "../../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../../../src/runners/claws-add-runner.js";
import { createWorkflowProposalStore } from "../../../src/workflow/workflow-proposals.js";
import { createStaticRegistry } from "../../helpers/static-registry.js";

const PANEL_APP_16_WORKSHOP = tabChunk("panel/panel-app/views/16-workshop");

type Route = { path: string; handler: (req: unknown, res: unknown) => Promise<unknown> };

function makeManifest(extra: Record<string, unknown> = {}): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    name: "Alpha Squad",
    sharedDir: "/srv/squads/alpha/shared",
    privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "member-one", role: "coordinator" },
    specialists: [
      { id: "member-two", role: "builder", domain: "core" },
      { id: "member-three", role: "writer", domain: "docs" },
    ],
    ...extra,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

function makePanelHarness(hostConfig?: unknown, beforeWorkboardList?: () => Promise<void>) {
  const calls: string[][] = [];
  const run: ClawCommandRunner = async (args) => {
    calls.push(args);
    if (args[0] === "models" && args[1] === "list") {
      return {
        code: 0,
        stdout: JSON.stringify({
          models: [{ key: "provider-a/model-one", name: "Model One", available: true, tags: ["configured"], local: false }],
        }),
        stderr: "",
      };
    }
    if (args[0] === "agents" && args[1] === "list") {
      return { code: 0, stdout: JSON.stringify([{ id: "member-one" }, { id: "member-two" }, { id: "member-three" }]), stderr: "" };
    }
    if (args[0] === "skills") {
      return { code: 0, stdout: JSON.stringify({ skills: [{ name: "code-review", eligible: true, source: "openclaw-workspace", bundled: false }] }), stderr: "" };
    }
    if (args[0] === "workboard" && args[1] === "list") {
      await beforeWorkboardList?.();
      return { code: 0, stdout: JSON.stringify({ cards: [] }), stderr: "" };
    }
    if (args[0] === "config") {
      return { code: 0, stdout: "{}", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  const routes: Route[] = [];
  const api = {
    registerHttpRoute: (route: Route) => routes.push(route),
    on: () => {},
    session: { controls: { registerControlUiDescriptor: () => {} } },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  } as unknown as OpenClawPluginApi;
  const dir = mkdtempSync(path.join(os.tmpdir(), "wave10a-"));
  const initial = makeManifest();
  const written: SquadManifest[] = [];
  const registry = createStaticRegistry([{ id: "squad-alpha", path: path.join(dir, "squad.json"), manifest: initial }]);
  registerControlUiPanel(api, {
    registry,
    run,
    hostConfig,
    ledger: openLedger(":memory:"),
    lastSquadPath: path.join(dir, "panel-last-squad.json"),
    workflowProposals: createWorkflowProposalStore(path.join(dir, "workflow-proposals")),
    workshopDir: path.join(dir, "workshop"),
    writeManifest: async (_p, m) => {
      written.push(m);
    },
    prewarm: false,
  });
  const get = routes.find((r) => r.path === PANEL_PATH)!;
  const manifestRoute = routes.find((r) => r.path === PANEL_MANIFEST_PATH)!;
  const actionRoute = routes.find((r) => r.path === PANEL_ACTION_PATH)!;
  const invoke = async (route: Route, method: string, url: string, body?: unknown) => {
    const res = { statusCode: 0, body: "" };
    const io = {
      writeHead(status: number) {
        res.statusCode = status;
        return this;
      },
      end(chunk?: string) {
        res.body = chunk ?? "";
        return this;
      },
    };
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const req = {
      url,
      method,
      headers: payload ? { "content-type": "application/json" } : {},
      async *[Symbol.asyncIterator]() {
        if (payload) yield Buffer.from(payload);
      },
    };
    await route.handler(req, io);
    return res;
  };
  return { calls, written, initial, get, manifestRoute, actionRoute, invoke };
}

describe("Wave 10A: fast saves, async approvals, and explicit wizard models", () => {
  it("resolves host doctor context once per manifest save and skips agents list CLI when hostConfig provides roster", async () => {
    const hostConfig = {
      agents: {
        defaults: { model: { primary: "provider-a/model-one" } },
        entries: {
          "member-one": { workspace: "/srv/ws/member-one", model: "provider-a/model-one" },
          "member-two": { workspace: "/srv/ws/member-two", model: "provider-a/model-one" },
          "member-three": { workspace: "/srv/ws/member-three", model: "provider-a/model-one" },
        },
      },
    };
    const h = makePanelHarness(hostConfig);
    const page = await h.invoke(h.get, "GET", PANEL_PATH);
    const nonce = page.body.match(/"nonce":"([^"]+)"/)![1]!;

    const proposed = { ...h.initial, name: "Renamed Alpha" };
    const res = await h.invoke(h.manifestRoute, "POST", PANEL_MANIFEST_PATH, {
      nonce,
      squad: "squad-alpha",
      manifest: proposed,
    });
    expect(res.statusCode).toBe(200);
    // Zero `agents list` CLI spawns when hostConfig already lists entries, and only one `models list` call across both doctor passes.
    expect(h.calls.filter((c) => c[0] === "agents" && c[1] === "list")).toHaveLength(0);
    expect(h.calls.filter((c) => c[0] === "models" && c[1] === "list")).toHaveLength(1);
    expect(h.written[0]?.name).toBe("Renamed Alpha");
  });

  it("supports async workshop-item-apply jobs and renders activity progress in 16-workshop.ts", async () => {
    expect(ASYNC_PANEL_ACTIONS.has("workshop-item-apply")).toBe(true);
    expect(PANEL_APP_16_WORKSHOP).toContain('postJob(action, args, slot, "workshop")');
    expect(PANEL_APP_16_WORKSHOP).toContain("progressMarkup(");

    const h = makePanelHarness();
    const page = await h.invoke(h.get, "GET", PANEL_PATH);
    const nonce = page.body.match(/"nonce":"([^"]+)"/)![1]!;

    const ws = JSON.parse((await h.invoke(h.get, "GET", `${PANEL_PATH}?workshop=1`)).body) as { html: string };
    const match = ws.html.match(/data-ws-apply="([^"]+)"\s+data-ws-digest="([^"]+)"/);
    expect(match).not.toBeNull();

    const started = await h.invoke(h.actionRoute, "POST", PANEL_ACTION_PATH, {
      nonce,
      squad: "squad-alpha",
      action: "workshop-item-apply",
      args: { id: match![1]!, digest: match![2]! },
      async: true,
    });
    expect(started.statusCode).toBe(202);
    const payload = JSON.parse(started.body) as { ok: boolean; jobId?: string };
    expect(payload.ok).toBe(true);
    expect(payload.jobId).toBeTruthy();

    // Poll job completion.
    const jobRes = await h.invoke(h.get, "GET", `${PANEL_PATH}?job=${encodeURIComponent(payload.jobId!)}`);
    expect(jobRes.statusCode).toBe(200);
    const job = JSON.parse(jobRes.body) as { ok: boolean; state: string };
    expect(job.ok).toBe(true);
  });

  it("coalesces only requests for the same Workshop item and revision", async () => {
    const board = Promise.withResolvers<void>();
    let hold = false;
    const h = makePanelHarness(undefined, async () => { if (hold) await board.promise; });
    const page = await h.invoke(h.get, "GET", PANEL_PATH);
    let nonce = page.body.match(/"nonce":"([^"]+)"/)![1]!;
    hold = true;
    const apply = async (id: string, digest: string) => {
      const response = await h.invoke(h.actionRoute, "POST", PANEL_ACTION_PATH, {
        nonce, squad: "squad-alpha", action: "workshop-item-apply", args: { id, digest }, async: true,
      });
      expect(response.statusCode).toBe(202);
      const job = JSON.parse(response.body) as { jobId: string; nonce: string; existing: boolean };
      nonce = job.nonce;
      return job;
    };
    try {
      const first = await apply("skill-slot:one", "0123456789abcdef");
      const second = await apply("skill-slot:two", "0123456789abcdef");
      const changed = await apply("skill-slot:one", "fedcba9876543210");
      const repeated = await apply("skill-slot:one", "0123456789abcdef");
      expect(new Set([first.jobId, second.jobId, changed.jobId]).size).toBe(3);
      expect(repeated.jobId).toBe(first.jobId);
      expect(repeated.existing).toBe(true);
    } finally {
      board.resolve();
    }
  });

  it.each([true, false])("preserves the wizard's model choices (explicit choices: %s)", async (explicit) => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "wave10a-create-"));
    const registry = createStaticRegistry([]);
    const createReg = {
      ...registry,
      squadsDir: dir,
      invalidate: () => {},
    };
    const run: ClawCommandRunner = async (args) => {
      if (args[0] === "models" && args[1] === "list") {
        return {
          code: 0,
          stdout: JSON.stringify({
            models: [
              { key: "provider-a/unverified", name: "Unverified", available: null, local: false },
              { key: "provider-a/lead-model", name: "Lead", available: true, tags: ["configured"], local: false },
              { key: "provider-a/lean-model", name: "Lean", available: true, tags: ["configured"], local: false },
            ],
          }),
          stderr: "",
        };
      }
      if (args[0] === "agents" && args[1] === "list") return { code: 0, stdout: "[]", stderr: "" };
      if (args[0] === "config") return { code: 0, stdout: "{}", stderr: "" };
      return { code: 1, stdout: "", stderr: "unexpected" };
    };
    const result = await createSquad(
      {
        registry: createReg,
        run,
        hostConfig: {
          plugins: { entries: { clawsquads: { hooks: { allowConversationAccess: true } } } },
        },
      },
      {
        id: "explicit-team",
        preset: "starter-squad",
        backend: "docker",
        ...(explicit ? { coordinatorModel: "provider-a/lead-model", specialistModel: "provider-a/lean-model" } : {}),
      },
    );
    expect(result.ok, result.ok ? "" : result.errors.join("; ")).toBe(true);
    if (!result.ok) return;
    const saved = JSON.parse(readFileSync(result.manifestPath, "utf8")) as SquadManifest;
    expect(saved.coordinator.model).toBe(explicit ? "provider-a/lead-model" : undefined);
    const specialistModel = explicit ? "provider-a/lean-model" : undefined;
    for (const s of saved.specialists) {
      expect(s.model).toBe(specialistModel);
    }
    for (const e of saved.ephemerals) {
      expect(e.model).toBe(specialistModel);
    }
  });
});
