import { mkdtempSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import type { LiveData } from "../../src/control-ui/data/live-data.js";
import { runPanelAction, runSquadProposalAction, type SquadProposalActionDeps } from "../../src/control-ui/panel/panel-actions.js";
import { PANEL_ACTION_PATH, PANEL_PATH, registerControlUiPanel } from "../../src/control-ui/register.js";
import { openLedger } from "../../src/ledger/store.js";
import { createSquadProposalStore, parseSquadProposalInput, resolveSquadProposalsDir, SQUAD_PROPOSALS_MAX } from "../../src/squad/proposals/squad-proposals.js";
import { registerSquadProposalTool } from "../../src/squad/proposals/squad-proposal-tool.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { createJobStore, type JobStore } from "../../src/control-ui/data/stores/job-store.js";
import { createSquadUpOps } from "../../src/squad/lifecycle/squad-up-exec.js";
import { res } from "../helpers/route-response.js";
import { specialist } from "../helpers/member-fixtures.js";

const TEMPLATES_DIR = path.resolve(__dirname, "..", "..", "templates");
const ok = (stdout: string): ClawCommandResult => ({ code: 0, stdout, stderr: "" });
const fail = (stdout: string, stderr = ""): ClawCommandResult => ({ code: 1, stdout, stderr });

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

const proposal = (squadId = "docs-crew", overrides: { specialists?: unknown[] } = {}) => ({
  goal: "Ship the docs",
  squad: {
    id: squadId,
    name: "Docs Crew",
    theme: "arcade",
    sandbox: { enabled: true, backend: "docker" as const },
    coordinator: { id: `${squadId}-lead`, role: "coordinator", template: "stock:coordinator", name: "Atlas", emoji: "🧭", why: "plans and routes the work" },
    specialists: overrides.specialists ?? [
      specialist(`${squadId}-brick`, "builder", "delivery", { tools: { allow: ["read", "write"] } }),
      specialist(`${squadId}-hawk`, "reviewer", "review"),
    ],
  },
});

async function world(options: { busy?: boolean; hostAgents?: string[]; identityFailsOnce?: boolean } = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-proposals-")));
  roots.push(root);
  const squadsDir = path.join(root, "squads");
  await fs.mkdir(path.join(squadsDir, "squad-alpha"), { recursive: true });
  await fs.writeFile(
    path.join(squadsDir, "squad-alpha", "squad.json"),
    JSON.stringify({
      schemaVersion: 1,
      id: "squad-alpha",
      sharedDir: path.join(root, "alpha", "shared"),
      privateRoot: path.join(root, "alpha", "private"),
      coordinator: { id: "alpha-lead", role: "planner" },
      specialists: [{ id: "alpha-hand", domain: "delivery" }],
    }),
  );
  const registry = createSquadRegistry({ squadsDir });
  const store = createSquadProposalStore(resolveSquadProposalsDir(squadsDir));
  const roster = new Map<string, string>((options.hostAgents ?? []).map((id) => [id, path.join(root, "host", id)]));
  const calls: string[][] = [];
  const draft = { agents: { entries: {} } };
  let identityFailsOnce = options.identityFailsOnce;
  const run = vi.fn(async (args: string[]): Promise<ClawCommandResult> => {
    calls.push(args);
    const [a, b] = args;
    if (a === "agents" && b === "list") return ok(JSON.stringify([...roster].map(([id, workspace]) => ({ id, workspace }))));
    if (a === "agents" && b === "set-identity") {
      if (identityFailsOnce) {
        identityFailsOnce = false;
        return fail("", "identity write failed");
      }
      return ok("{}");
    }
    if (a === "models") return ok(JSON.stringify({ models: [{ key: "acme/one", available: true }] }));
    if (a === "templates" && b === "add") {
      if (args.includes("--dry-run")) return ok("{}");
      const id = args[args.indexOf("--agent-id") + 1]!;
      const workspace = path.join(root, "template-workspaces", id);
      await fs.mkdir(workspace, { recursive: true });
      roster.set(id, workspace);
      return ok(JSON.stringify({ agentId: id }));
    }
    if (a === "gateway" && b === "call") return ok(JSON.stringify({ shutdownBudget: { activeWork: options.busy ? { runs: 2 } : { runs: 0 } } }));
    if (a === "config" && b === "get" && args[2] === "agents.entries") return ok(JSON.stringify(draft.agents.entries));
    if (a === "config" && b === "get" && args[2] === "plugins.entries.clawsquads.hooks") return ok('{"allowConversationAccess":true}');
    if (a === "config" && b === "get") return ok('{"id":"x"}');
    return fail("", `unhandled ${args.join(" ")}`);
  });
  const squadUp = createSquadUpOps({
    registry,
    readHostConfig: () => draft,
    runClawCommand: run,
    mutateConfig: (async (params: { mutate: (draft: never, ctx: never) => unknown }) => {
      await params.mutate(draft as never, {} as never);
      return { changed: true };
    }) as never,
    canWriteBindAllowlist: async () => false,
    ledger: openLedger(path.join(root, "ledger.sqlite")),
    logger: { info: () => {} },
  });
  const deps: SquadProposalActionDeps = { proposals: store, registry, run, squadUp };
  const added = () => calls.filter((call) => call[0] === "templates" && call[1] === "add" && !call.includes("--dry-run"));
  return { root, squadsDir, registry, store, run, squadUp, deps, calls, added };
}

function toolFor(w: Awaited<ReturnType<typeof world>>, opts: { withRun?: boolean } = {}) {
  let factory: ((ctx: { agentId?: string }) => { execute: (id: string, params: unknown) => Promise<{ content: Array<{ text: string }>; details: any }> }) | undefined;
  const api = { registerTool: (f: typeof factory) => { factory = f; } } as unknown as OpenClawPluginApi;
  registerSquadProposalTool(api, { registry: w.registry, store: w.store, ...(opts.withRun ? { run: w.run } : {}) });
  return (agentId: string | undefined, params: unknown) => factory!({ agentId }).execute("t", params);
}

describe("squad_propose", () => {
  it("advertises optional ephemeral identity and role fields", async () => {
    const { registry, store } = await world();
    const registerTool = vi.fn();
    registerSquadProposalTool({ registerTool } as unknown as OpenClawPluginApi, { registry, store });

    const tool = registerTool.mock.calls[0]![0]({ agentId: "main" });
    const ephemeral = tool.parameters.properties.squad.properties.ephemerals.items;
    expect(ephemeral.properties).toMatchObject({ name: { type: "string", minLength: 1, maxLength: 80 }, emoji: { type: "string", minLength: 1, maxLength: 16 }, role: { type: "string", minLength: 1, maxLength: 120 }, isolation: { anyOf: [{ const: "runtime" }, { const: "backing" }] } });
    expect(ephemeral.properties.model.description).not.toMatch(/required for approval/i);
    expect(ephemeral.required).toEqual(expect.arrayContaining(["id", "purpose"]));
    expect(ephemeral.required).not.toContain("name");
    expect(ephemeral.required).not.toContain("emoji");
    expect(ephemeral.required).not.toContain("role");
  });

  it("uses the requesting agent as coordinator without creating standing members for delegated work", async () => {
    const w = await world();
    const task = { id: "writer", purpose: "Draft release notes from the supplied changes." };
    const request = { goal: "Ship the docs", squad: { id: "docs-crew", name: "Docs", ephemerals: [task] } };
    const result = await toolFor(w)("editor", request);
    expect(result.details.doctor.errors).toEqual([]);
    const [saved] = await w.store.list();
    expect(saved?.proposedBy).toBe("editor");
    expect(saved?.squad).toMatchObject({ coordinator: { id: "editor", role: "coordinator", source: "host" }, specialists: [], ephemerals: [task] });
    expect(w.calls).toEqual([]);
    await expect(toolFor(w)(undefined, request)).rejects.toThrow(/coordinator/);
  });

  it("stores a valid proposal as pending and creates nothing", async () => {
    const w = await world();
    const result = await toolFor(w)("main", proposal());
    expect(result.details).toMatchObject({ ok: true, doctor: { errors: [] }, next: "Open the ClawSquads tab to approve." });
    expect(result.details.proposalId).toMatch(/^prop-/);
    const [stored] = await w.store.list();
    expect(stored).toMatchObject({ id: result.details.proposalId, proposedBy: "main", goal: "Ship the docs", status: "pending" });
    expect(await fs.readdir(w.squadsDir)).not.toContain("docs-crew");
    expect(w.calls).toEqual([]);
  });

  it("stores a proposal with doctor errors and says it cannot be approved until they are fixed", async () => {
    const w = await world();
    const bad = proposal("docs-crew", { specialists: [specialist("docs-brick", "builder", undefined)] });
    const result = await toolFor(w)("main", bad);
    expect(result.details.ok).toBe(false);
    expect(result.details.doctor.errors.map((issue: { code: string }) => issue.code)).toContain("specialist-domain");
    expect(result.content[0]!.text).toContain("cannot be approved until these errors are fixed");
    expect(result.content[0]!.text).toContain("specialist-domain");
    expect(await w.store.list()).toHaveLength(1);
  });

  it("reports an unknown stock Template as an error naming the valid refs", async () => {
    const w = await world();
    const bad = proposal("docs-crew", { specialists: [specialist("docs-brick", "builder", "delivery", { template: "stock:nope" })] });
    const result = await toolFor(w)("main", bad);
    expect(result.details.ok).toBe(false);
    expect(JSON.stringify(result.details.doctor.errors)).toContain("stock:builder");
  });

  it("refuses a squad id that already exists", async () => {
    const w = await world();
    const result = await toolFor(w)("main", proposal("squad-alpha"));
    expect(result.details.doctor.errors.map((issue: { code: string }) => issue.code)).toContain("squad-exists");
  });

  it("replaces the older pending proposal for the same squad id", async () => {
    const w = await world();
    const call = toolFor(w);
    const first = await call("main", proposal());
    const second = await call("main", proposal());
    const listed = await w.store.list();
    expect(listed.map((entry) => entry.id)).toEqual([second.details.proposalId]);
    expect(listed[0]!.id).not.toBe(first.details.proposalId);
  });

  it("runs host doctor checks when wired with a CLI runner (catches id-collision and model-unknown)", async () => {
    const w = await world({ hostAgents: ["docs-crew-lead"] });
    const call = toolFor(w, { withRun: true });
    const p = proposal("docs-crew", {
      specialists: [
        specialist("docs-brick", "builder", "delivery", { model: "missing/model", modelWhy: "fast coder" }),
        specialist("docs-hawk", "reviewer", "review"),
      ],
    });
    const result = await call("main", p);
    expect(result.details.ok).toBe(false);
    const codes = result.details.doctor.errors.map((issue: { code: string }) => issue.code);
    expect(codes).toContain("id-collision");
    expect(codes).toContain("model-unknown");
  });

  it("validates and stores full proposals with modelWhy, ephemerals, workflows, and openshell sandbox", async () => {
    const w = await world();
    const call = toolFor(w, { withRun: true });
    const full = {
      goal: "Build a DAW control squad",
      squad: {
        id: "audio-crew",
        name: "Audio Crew",
        theme: "campfire",
        sandbox: { enabled: true, backend: "openshell" as const },
        coordinator: {
          id: "audio-lead",
          name: "Audio Lead",
          role: "coordinator",
          template: "stock:coordinator",
          model: "acme/one",
          modelWhy: "strong planning",
          why: "plans DAW sessions",
        },
        specialists: [
          specialist("audio-build", "builder", "delivery", { model: "acme/one", modelWhy: "reliable tool calls" }),
          specialist("audio-review", "reviewer", "review"),
        ],
        ephemerals: [
          {
            id: "ableton-track",
            purpose: "Track ops (12 tools)",
            model: "acme/one",
            modelWhy: "low-latency local tool call",
            tools: { allow: ["ableton__track_*"] },
            why: "split from 350-tool Ableton MCP",
          },
        ],
        workflows: [
          {
            id: "mix-check",
            name: "Mix check",
            steps: [
              { id: "plan", title: "Plan mix", runner: "audio-lead" },
              { id: "review", title: "Check levels", runner: "audio-review", needs: ["plan"], approval: { prompt: "Approve bounce?" } },
            ],
          },
        ],
      },
    };
    const result = await call("main", full);
    expect(result.details.ok).toBe(true);
    const [stored] = await w.store.list();
    expect(stored?.squad.sandbox).toEqual({ enabled: true, backend: "openshell" });
    expect(stored?.squad.ephemerals).toHaveLength(1);
    expect(stored?.squad.workflows).toHaveLength(1);
    expect(stored?.squad.coordinator.modelWhy).toBe("strong planning");
  });

  it("rejects input that is not a proposal, naming the field", async () => {
    const w = await world();
    const missingWhy = proposal();
    delete (missingWhy.squad.coordinator as { why?: string }).why;
    await expect(toolFor(w)("main", missingWhy)).rejects.toThrow(/squad\.coordinator\.why/);
    expect(await w.store.list()).toEqual([]);
  });
});

describe("the proposal store", () => {
  it("preserves the pending approval when a replacement or edit is invalid", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "squad-replace-"));
    roots.push(root);
    const store = createSquadProposalStore(root);
    const stored = await store.put(proposal(), "main");
    const invalid = { ...proposal(), goal: "" };
    await expect(store.put(invalid, "main")).rejects.toThrow();
    await expect(store.update(stored.id, invalid)).rejects.toThrow();
    expect(await store.get(stored.id)).toEqual(stored);
    const next = await store.put({ ...proposal(), goal: "Revise docs" }, "main");
    expect(await store.get(stored.id)).toBeUndefined();
    expect(await store.list()).toEqual([next]);
  });

  it("reads and changes a pending id without opening unrelated files", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "squad-direct-"));
    roots.push(root);
    const store = createSquadProposalStore(root);
    const stored = await store.put(proposal(), "main");
    await fs.mkdir(path.join(root, "prop-unrelated.json"));
    expect(await store.get(stored.id)).toEqual(stored);
    expect(await store.update(stored.id, { squad: stored.squad, goal: "Revise docs" })).toMatchObject({ goal: "Revise docs" });
    expect(await store.resolve(stored.id, "approved")).toBe(true);
    expect(await store.get(stored.id)).toBeUndefined();
  });

  it("keeps at most 20 pending proposals and drops the oldest", async () => {
    const w = await world();
    let tick = 0;
    const store = createSquadProposalStore(path.join(w.root, "capped"), () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)));
    const ids: string[] = [];
    for (let n = 0; n < SQUAD_PROPOSALS_MAX + 2; n++) {
      const input = proposal(`crew-${n}`);
      ids.push((await store.put(input, "main")).squad.id);
    }
    const kept = (await store.list()).map((entry) => entry.squad.id);
    expect(kept).toHaveLength(SQUAD_PROPOSALS_MAX);
    expect(kept).not.toContain("crew-0");
    expect(kept).not.toContain("crew-1");
    expect(kept[0]).toBe("crew-21");
  });

  it("writes one JSON file per proposal under the squads home's .proposals directory", async () => {
    const w = await world();
    const stored = await w.store.put(proposal(), "main");
    const files = await fs.readdir(path.join(w.squadsDir, ".proposals"));
    expect(files).toEqual([`${stored.id}.json`]);
    expect((await w.registry.list()).map((entry) => entry.id)).toEqual(["squad-alpha"]);
  });
});

describe("squad-proposal-approve", () => {
  it("without confirm returns the squad-up plan for the squad it would create and writes nothing", async () => {
    const w = await world();
    const stored = await w.store.put(proposal(), "main");
    const result = await runSquadProposalAction(w.deps, "squad-proposal-approve", { id: stored.id, confirm: false });
    expect(result).toMatchObject({
      ok: true,
      plan: {
        members: [
          { id: "docs-crew-lead", tier: "coordinator", source: "template", how: `templates add ${path.join(TEMPLATES_DIR, "coordinator")}`, state: "missing" },
          { id: "docs-crew-brick", tier: "specialist", source: "template", how: `templates add ${path.join(TEMPLATES_DIR, "builder")}`, state: "missing" },
          { id: "docs-crew-hawk", tier: "specialist", source: "template", how: `templates add ${path.join(TEMPLATES_DIR, "reviewer")}`, state: "missing" },
        ],
      },
    });
    expect(await fs.readdir(w.squadsDir)).not.toContain("docs-crew");
    expect(w.added()).toEqual([]);
    expect((await w.store.list()).map((entry) => entry.id)).toEqual([stored.id]);
  });

  it("with confirm writes the manifest through create-squad, runs up, and clears the proposal", async () => {
    const w = await world();
    const stored = await w.store.put(proposal(), "main");
    const preview = await runSquadProposalAction(w.deps, "squad-proposal-approve", { id: stored.id });
    if (!preview.ok) throw new Error(preview.errors.join("\n"));
    const result = await runPanelAction({ squadProposals: w.deps } as never, "squad-proposal-approve", { id: stored.id, confirm: true, proposalReview: preview.proposalReview, acknowledgeTemplateRisk: true });
    expect(result).toMatchObject({
      ok: true,
      squad: "docs-crew",
      installed: ["docs-crew-lead", "docs-crew-brick", "docs-crew-hawk"],
      installedComplete: true,
      served: true,
    });
    const manifest = JSON.parse(await fs.readFile(path.join(w.squadsDir, "docs-crew", "squad.json"), "utf8"));
    expect(manifest).toMatchObject({
      id: "docs-crew",
      name: "Docs Crew",
      coordinator: { id: "docs-crew-lead", role: "coordinator", source: "template", template: "stock:coordinator", identity: { name: "Atlas", theme: "arcade" } },
      specialists: [
        { id: "docs-crew-brick", domain: "delivery", tools: { allow: ["read", "write"] } },
        { id: "docs-crew-hawk", domain: "review" },
      ],
    });
    expect(w.added().map((call) => call[call.indexOf("--agent-id") + 1])).toEqual(["docs-crew-lead", "docs-crew-brick", "docs-crew-hawk"]);
    expect(await w.store.list()).toEqual([]);
    expect(w.registry.get("docs-crew")?.manifest?.coordinator.id).toBe("docs-crew-lead");
  });
  it("carries templateRisk for stock members in the plan, and refuses confirm without acknowledgeTemplateRisk before writing or creating anything", async () => {
    const w = await world();
    const stored = await w.store.put(proposal(), "main");
    const planned = await runSquadProposalAction(w.deps, "squad-proposal-approve", { id: stored.id, confirm: false });
    expect(planned).toMatchObject({ ok: true, plan: { templateRisk: { warnings: expect.arrayContaining([expect.stringContaining("local Template folder")]) } } });
    if (!planned.ok) throw new Error(planned.errors.join("\n"));
    const refused = await runSquadProposalAction(w.deps, "squad-proposal-approve", { id: stored.id, confirm: true, proposalReview: planned.proposalReview });
    expect(refused).toMatchObject({ ok: false, errors: [expect.stringContaining("docs-crew-brick: local Template folder")] });
    expect(await fs.readdir(w.squadsDir)).not.toContain("docs-crew");
    expect(w.added()).toEqual([]);
    expect((await w.store.list()).map((entry) => entry.id)).toEqual([stored.id]);
  });

  it("is refused with the doctor errors and writes nothing", async () => {
    const w = await world();
    const stored = await w.store.put(proposal("docs-crew", { specialists: [specialist("docs-crew-brick", "builder", undefined)] }), "main");
    const result = await runSquadProposalAction(w.deps, "squad-proposal-approve", { id: stored.id, confirm: true });
    expect(result).toMatchObject({ ok: false, errors: [expect.stringContaining("specialist-domain")] });
    expect(await fs.readdir(w.squadsDir)).not.toContain("docs-crew");
    expect(w.added()).toEqual([]);
    expect(await w.store.list()).toHaveLength(1);
  });

  it("is refused when the host already has an agent with a member's id", async () => {
    const w = await world({ hostAgents: ["docs-crew-brick"] });
    const stored = await w.store.put(proposal(), "main");
    const result = await runSquadProposalAction(w.deps, "squad-proposal-approve", { id: stored.id, confirm: false });
    expect(result).toMatchObject({ ok: false, errors: [expect.stringContaining("id-collision")] });
  });

  it("is refused while the gateway has work in flight, with the line the other config writes return, and writes nothing", async () => {
    const w = await world({ busy: true });
    const stored = await w.store.put(proposal(), "main");
    const result = await runSquadProposalAction(w.deps, "squad-proposal-approve", { id: stored.id, confirm: true });
    expect(result).toEqual({ ok: false, errors: ["gateway has work in flight (runs=2); nothing written — try again when it is idle"] });
    expect(await fs.readdir(w.squadsDir)).not.toContain("docs-crew");
    expect(w.added()).toEqual([]);
    expect(await w.store.list()).toHaveLength(1);
    await expect(runSquadProposalAction(w.deps, "squad-proposal-approve", { id: stored.id, confirm: false })).resolves.toMatchObject({ ok: true });
  });

  it("refuses an id that is not pending", async () => {
    const w = await world();
    const result = await runSquadProposalAction(w.deps, "squad-proposal-approve", { id: "prop-nope", confirm: true });
    expect(result).toMatchObject({ ok: false, errors: [expect.stringContaining("no pending squad proposal")] });
  });
});

describe("squad-proposal-reject", () => {
  it("marks the proposal rejected so it is no longer listed or approvable", async () => {
    const w = await world();
    const stored = await w.store.put(proposal(), "main");
    expect(await runSquadProposalAction(w.deps, "squad-proposal-reject", { id: stored.id })).toEqual({ ok: true, rejected: stored.id });
    expect(await w.store.list()).toEqual([]);
    const file = JSON.parse(await fs.readFile(path.join(w.squadsDir, ".proposals", `${stored.id}.json`), "utf8"));
    expect(file.status).toBe("rejected");
    await expect(runSquadProposalAction(w.deps, "squad-proposal-approve", { id: stored.id, confirm: true })).resolves.toMatchObject({ ok: false });
    expect(await fs.readdir(w.squadsDir)).not.toContain("docs-crew");
  });
});

type RouteParams = { path: string; auth: string; handler: Function };
const post = (url: string, body: unknown) => ({
  url,
  method: "POST",
  headers: {},
  [Symbol.asyncIterator]: async function* () {
    yield Buffer.from(JSON.stringify(body));
  },
});

async function routeWorld(options?: Parameters<typeof world>[0]) {
  const w = await world(options);
  const jobRuns: Promise<unknown>[] = [];
  const inner = createJobStore();
  const jobs: JobStore = {
    ...inner,
    start: (scope, key, action, args, runner) =>
      inner.start(scope, key, action, args, (progress) => {
        const running = runner(progress);
        jobRuns.push(running);
        return running;
      }),
  };
  const routes: RouteParams[] = [];
  const api = {
    registerHttpRoute: (params: RouteParams) => routes.push(params),
    on: () => {},
    session: { controls: { registerControlUiDescriptor: () => {} } },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  } as unknown as OpenClawPluginApi;
  registerControlUiPanel(api, {
    registry: w.registry,
    run: w.run,
    ledger: openLedger(":memory:"),
    lastSquadPath: path.join(mkdtempSync(path.join(os.tmpdir(), "sp-last-")), "last.json"),
    squadProposals: w.store,
    squadUp: w.squadUp,
    jobs,
    archetypes: async () => [],
    getLive: async () => ({ at: 1, gateway: { ok: true, data: {}, ms: 0 }, cards: { ok: false, reason: "off", ms: 0 }, usage: { ok: true, data: {}, ms: 0 } }) as LiveData,
    prewarm: false,
  });
  const get = routes.find((route) => route.path === PANEL_PATH)!;
  const action = routes.find((route) => route.path === PANEL_ACTION_PATH)!;
  const page = async () => {
    const r = res();
    await get.handler({ url: PANEL_PATH, method: "GET", headers: {} }, r.io);
    return JSON.parse(r.out.body.match(/id="snapshot">(.*?)<\/script>/s)![1]!) as Record<string, any>;
  };
  const act = async (nonce: unknown, name: string, args: unknown, extra: Record<string, unknown> = {}) => {
    const r = res();
    await action.handler(post(PANEL_ACTION_PATH, { nonce, squad: "squad-alpha", action: name, args, ...extra }), r.io);
    return { status: r.out.statusCode, body: JSON.parse(r.out.body) as Record<string, any> };
  };
  return { ...w, get, page, act, jobsFinished: () => Promise.all(jobRuns) };
}

describe("the tab's route", () => {
  it("still lists proposals saved before names and model rationale were required", async () => {
    const w = await routeWorld();
    const input = proposal();
    const { name: _name, ...coordinator } = input.squad.coordinator;
    const saved = await w.store.put({ ...input, squad: { ...input.squad, coordinator: { ...coordinator, model: "acme/one" }, specialists: [] } }, "main");
    const r = res();
    await w.get.handler({ url: `${PANEL_PATH}?catalog=1`, method: "GET", headers: {} }, r.io);
    expect(JSON.parse(r.out.body).squadProposals).toEqual([expect.objectContaining({ id: saved.id })]);
  });

  it("resumes a saved proposal after an identity write fails", async () => {
    const w = await routeWorld({ identityFailsOnce: true });
    const input = proposal();
    const theme = "a".repeat(75);
    const stored = await w.store.put({ ...input, squad: { ...input.squad, theme } }, "main");
    const args = { id: stored.id, confirm: true, acknowledgeTemplateRisk: true };
    const preview = await w.act((await w.page()).nonce, "squad-proposal-approve", { id: stored.id });
    const first = await w.act(preview.body.nonce, "squad-proposal-approve", { ...args, proposalReview: preview.body.proposalReview });
    expect(first.status).toBe(422);
    expect(first.body.errors[0]).toContain("identity write failed");
    const savedPath = path.join(w.squadsDir, "docs-crew", "squad.json");
    expect(JSON.parse(await fs.readFile(savedPath, "utf8")).ui.namingTheme).toBe(theme);
    const r = res();
    await w.get.handler({ url: `${PANEL_PATH}?catalog=1`, method: "GET", headers: {} }, r.io);
    expect(JSON.parse(r.out.body).squadProposals[0].doctor.errors).toEqual([]);
    const retry = await w.act(first.body.nonce, "squad-proposal-approve", { id: stored.id });
    const second = await w.act(retry.body.nonce, "squad-proposal-approve", { ...args, proposalReview: retry.body.proposalReview });
    expect(second.status).toBe(200);
    expect(await w.store.get(stored.id)).toBeUndefined();
    expect(w.added().filter((call) => call.includes("docs-crew-lead"))).toHaveLength(1);
    expect(w.calls.filter((call) => call[1] === "set-identity" && call.includes("docs-crew-lead"))).toHaveLength(2);
  });
  it("leaves a distinct squad with the same ID alone when planning approval", async () => {
    const w = await routeWorld();
    const saved = await w.store.put(proposal("squad-alpha"), "main");
    const response = await w.act((await w.page()).nonce, "squad-proposal-approve", { id: saved.id, confirm: false });
    expect(response.status).toBe(422);
    expect(response.body.errors[0]).toContain("squad-exists");
  });

  it("?catalog=1 lists the stock Templates and the pending proposals with a fresh doctor result", async () => {
    const w = await routeWorld();
    await w.store.put(proposal(), "main");
    await w.store.put(proposal("bad-crew", { specialists: [specialist("bad-crew-brick", "builder", undefined)] }), "main");
    const r = res();
    await w.get.handler({ url: `${PANEL_PATH}?catalog=1`, method: "GET", headers: {} }, r.io);
    const catalog = JSON.parse(r.out.body);
    expect(catalog.stockTemplates.map((template: { ref: string }) => template.ref)).toEqual([
      "stock:builder",
      "stock:coordinator",
      "stock:librarian",
      "stock:researcher",
      "stock:reviewer",
    ]);
    expect(catalog.stockTemplates[0]).toMatchObject({ id: "builder", name: "Brick", emoji: "🧱", role: "builder" });
    const byId = Object.fromEntries(catalog.squadProposals.map((entry: any) => [entry.squad.id, entry]));
    expect(byId["docs-crew"]).toMatchObject({ proposedBy: "main", goal: "Ship the docs", status: "pending", doctor: { errors: [] } });
    expect(byId["docs-crew"].squad.specialists[0].why).toBe("the squad needs a builder");
    expect(byId["bad-crew"].doctor.errors.map((issue: { code: string }) => issue.code)).toContain("specialist-domain");
  });

  it("approve is nonce-gated, answers the plan, and on confirm creates the squad and returns its snapshot", async () => {
    const w = await routeWorld();
    const stored = await w.store.put(proposal(), "main");
    expect((await w.act("stale", "squad-proposal-approve", { id: stored.id, confirm: true })).status).toBe(401);
    expect(await w.store.list()).toHaveLength(1);
    const first = await w.page();
    const planned = await w.act(first.nonce, "squad-proposal-approve", { id: stored.id, confirm: false });
    expect(planned.status).toBe(200);
    expect(planned.body.plan.members).toHaveLength(3);
    const done = await w.act(planned.body.nonce, "squad-proposal-approve", { id: stored.id, confirm: true, proposalReview: planned.body.proposalReview, acknowledgeTemplateRisk: true });
    expect(done.status).toBe(200);
    expect(done.body).toMatchObject({ ok: true, squad: "docs-crew", installedComplete: true, served: true });
    expect(done.body.snapshot.squads.map((squad: { id: string }) => squad.id)).toContain("docs-crew");
    expect(await w.store.list()).toEqual([]);
  });

  it("approve with async: true answers a job id and the squad lands once the job runs", async () => {
    const w = await routeWorld();
    const stored = await w.store.put(proposal(), "main");
    const preview = await w.act((await w.page()).nonce, "squad-proposal-approve", { id: stored.id });
    const started = await w.act(preview.body.nonce, "squad-proposal-approve", { id: stored.id, confirm: true, proposalReview: preview.body.proposalReview, acknowledgeTemplateRisk: true }, { async: true });
    expect(started.status).toBe(202);
    expect(started.body.jobId).toBeTruthy();
    await w.jobsFinished();
    expect(w.registry.get("docs-crew")?.manifest).toBeTruthy();
  });

  it("reject marks the proposal rejected and spends a nonce", async () => {
    const w = await routeWorld();
    const stored = await w.store.put(proposal(), "main");
    const nonce = (await w.page()).nonce;
    const rejected = await w.act(nonce, "squad-proposal-reject", { id: stored.id });
    expect(rejected.status).toBe(200);
    expect(rejected.body).toMatchObject({ ok: true, rejected: stored.id });
    expect(await w.store.list()).toEqual([]);
    expect((await w.act(nonce, "squad-proposal-reject", { id: stored.id })).status).toBe(401);
  });

  it("suppresses workflow-runner-offline warnings for newly proposed members while keeping live model checks", async () => {
    const w = await world();
    const result = await toolFor(w, { withRun: true })("main", {
      goal: "Ship docs with a workflow",
      squad: {
        id: "wf-crew",
        name: "WF Crew",
        coordinator: {
          id: "wf-crew-lead",
          name: "Lead",
          role: "coordinator",
          template: "stock:coordinator",
          model: "acme/one",
          modelWhy: "plans work cleanly",
          why: "plans work",
        },
        specialists: [
          specialist("wf-crew-brick", "builder", "delivery", { model: "acme/one", modelWhy: "fast builder" }),
          specialist("wf-crew-hawk", "reviewer", "review", { model: "acme/one", modelWhy: "thorough reviewer" }),
        ],
        workflows: [
          {
            id: "ship",
            steps: [
              { id: "plan", title: "Plan", runner: "wf-crew-lead" },
              { id: "build", title: "Build", runner: "wf-crew-brick", needs: ["plan"] },
              { id: "review", title: "Review", runner: "wf-crew-hawk", needs: ["build"] },
            ],
          },
        ],
      },
    });
    expect(result.details.ok).toBe(true);
    expect(result.details.doctor.errors).toEqual([]);
    expect(result.details.doctor.warnings.filter((issue: { code: string }) => issue.code === "workflow-runner-offline")).toEqual([]);
  });

  it("accepts widened check (<=1000), modelWhy (<=600), long ephemeral skill paths (<=300), and persona/effort", async () => {
    const w = await world();
    const longCheck = "c".repeat(750);
    const longWhy = "w".repeat(520);
    const longSkillPath = `${"skills/".repeat(25)}audio-qa/SKILL.md`;
    expect(longSkillPath.length).toBeGreaterThan(120);
    expect(longSkillPath.length).toBeLessThanOrEqual(300);
    const persona = "# Director\nEnforce audio, visual, and continuity checks before shipping.\n";

    const result = await toolFor(w, { withRun: true })("main", {
      goal: "Run a widened media proposal",
      squad: {
        id: "wide-crew",
        name: "Wide Crew",
        coordinator: {
          id: "wide-lead",
          name: "Wide Lead",
          role: "coordinator",
          template: "stock:coordinator",
          model: "acme/one",
          modelWhy: longWhy,
          effort: "xhigh",
          persona,
          why: "coordinates media delivery",
        },
        specialists: [
          specialist("wide-build", "builder", "delivery", { model: "acme/one", modelWhy: "builds reliably" }),
          specialist("wide-review", "reviewer", "review", { model: "acme/one", modelWhy: "reviews carefully" }),
        ],
        ephemerals: [
          {
            id: "wide-audio",
            purpose: "Run audio checks",
            model: "acme/one",
            modelWhy: longWhy,
            effort: "max",
            persona: "# Audio Checker\nCheck loudness and clipping.\n",
            tools: { allow: ["audio__check"] },
            skills: [longSkillPath],
          },
        ],
        workflows: [
          {
            id: "wide-wf",
            steps: [
              { id: "build", title: "Build", runner: "wide-build", check: longCheck },
              { id: "review", title: "Review", runner: "wide-review", needs: ["build"], check: longCheck },
            ],
          },
        ],
      },
    });
    expect(result.details.ok).toBe(true);
    expect(result.details.doctor.errors).toEqual([]);
    const [stored] = await w.store.list();
    expect(stored?.squad.coordinator.effort).toBe("xhigh");
    expect(stored?.squad.coordinator.persona).toBe(persona);
    expect(stored?.squad.ephemerals?.[0]?.effort).toBe("max");
    expect(stored?.squad.ephemerals?.[0]?.skills).toEqual([longSkillPath]);
    expect(stored?.squad.workflows?.[0]?.steps[0]?.check).toBe(longCheck);
  });

  it("accepts proposals whose ephemerals omit model while still validating explicit model keys", async () => {
    const base = proposal("inherit-crew");
    const omitted = { ...base, squad: { ...base.squad, ephemerals: [{ id: "helper", purpose: "Inherit host default model" }] } };
    expect(parseSquadProposalInput(omitted, { approval: true }).ok).toBe(true);
    const bad = { ...base, squad: { ...base.squad, ephemerals: [{ id: "helper", purpose: "Bad key", model: "bad-key", modelWhy: "test" }] } };
    expect(parseSquadProposalInput(bad, { approval: true })).toEqual({
      ok: false,
      errors: [expect.stringContaining("provider/model")],
    });
    const okResult = await toolFor(await world(), { withRun: true })("main", omitted);
    expect(okResult.details.ok).toBe(true);
    expect(okResult.details.doctor.errors).toEqual([]);
  });
});
