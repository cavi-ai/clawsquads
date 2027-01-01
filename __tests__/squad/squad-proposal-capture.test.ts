import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { registerSquadContextHook } from "../../src/squad/squad-context-hook.js";
import {
  captureNotice,
  captureSquadProposal,
  createSquadProposalCapture,
  registerSquadProposalCapture,
} from "../../src/squad/proposals/squad-proposal-capture.js";
import { runSquadProposalAction } from "../../src/actions/squad-actions.js";
import { createSquadProposalStore, parseSquadProposalInput, resolveSquadProposalsDir, SQUAD_PROPOSALS_MAX } from "../../src/squad/proposals/squad-proposals.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { specialist } from "../helpers/member-fixtures.js";

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

/** An agent on the messaging profile: the host leaves plugin tools out of its session. */
const NO_PLUGIN_TOOLS = { tools: { profile: "messaging" } };

async function world(hostConfig: unknown = NO_PLUGIN_TOOLS) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-capture-")));
  roots.push(root);
  const squadsDir = path.join(root, "squads");
  await fs.mkdir(squadsDir, { recursive: true });
  let tick = 0;
  const store = createSquadProposalStore(resolveSquadProposalsDir(squadsDir), () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)));
  const deps = { registry: createSquadRegistry({ squadsDir }), store, readHostConfig: () => hostConfig };
  const put = async (squadId: string, proposedBy: string) => {
    const input = parseSquadProposalInput(proposal(squadId));
    if (!input.ok) throw new Error(input.errors.join("; "));
    return store.put({ goal: input.goal, squad: input.squad }, proposedBy);
  };
  const pendingSquads = async () => (await store.list()).map((entry) => entry.squad.id).sort();
  return { store, deps, put, pendingSquads };
}

const proposal = (squadId = "docs-crew") => ({
  goal: "Ship the docs",
  squad: {
    id: squadId,
    name: "Docs Crew",
    theme: "arcade",
    coordinator: { id: `${squadId}-lead`, role: "coordinator", template: "stock:coordinator", name: "Atlas", emoji: "🧭", why: "plans and routes the work" },
    specialists: [specialist(`${squadId}-brick`, "builder", "delivery"), specialist(`${squadId}-hawk`, "reviewer", "review")],
  },
});

const FENCE = "```";
const block = (body: unknown) => `${FENCE}clawsquads-proposal\n${typeof body === "string" ? body : JSON.stringify(body, null, 2)}\n${FENCE}`;
const reply = (body: unknown) => ({ role: "assistant", content: `Here is the squad we agreed.\n\n${block(body)}` });
const user = { role: "user", content: "Set up a docs squad." };

describe("a squad proposal written in chat", () => {
  it("files a default host-runtime plan cleanly and keeps an OpenShell plan blocked until native OpenShell is enabled", async () => {
    const w = await world();
    const hostResult = await captureSquadProposal(w.deps, { agentId: "main", messages: [reply(proposal())] });
    expect(hostResult).toMatchObject({ status: "filed", errors: [] });
    expect(await w.pendingSquads()).toEqual(["docs-crew"]);

    const base = proposal("guarded-crew");
    const openShellProposal = { ...base, squad: { ...base.squad, sandbox: { enabled: true, backend: "openshell" as const } } };
    const openShellResult = await captureSquadProposal(w.deps, { agentId: "main", messages: [reply(openShellProposal)] });
    expect(openShellResult).toMatchObject({
      status: "filed",
      errors: expect.arrayContaining([expect.objectContaining({ code: "openshell-plugin-off" })]),
    });
    expect(await w.pendingSquads()).toEqual(["docs-crew", "guarded-crew"]);
  });

  it("files nothing when the host permissions cannot be read", async () => {
    const w = await world(null);
    const result = await captureSquadProposal(w.deps, { agentId: "main", messages: [reply(proposal())] });
    expect(result).toMatchObject({ status: "invalid", errors: [expect.stringContaining("Gateway settings")] });
    expect(await w.pendingSquads()).toEqual([]);
  });

  it("is filed pending under the agent's id when its profile leaves plugin tools out", async () => {
    const w = await world();
    const result = await captureSquadProposal(w.deps, { agentId: "main", messages: [user, reply(proposal())] });
    expect(result).toMatchObject({ status: "filed", squadId: "docs-crew", proposalId: expect.stringMatching(/^prop-/) });
    expect(await w.store.list()).toMatchObject([
      { id: (result as { proposalId: string }).proposalId, proposedBy: "main", goal: "Ship the docs", status: "pending", squad: { id: "docs-crew" } },
    ]);
  });

  it.each([
    ["a sandboxed agent", { agents: { defaults: { sandbox: { mode: "all" } } } }],
    ["an agent behind a global allowlist", { tools: { allow: ["read", "write"] } }],
    ["an agent with an unrelated tool denied", { tools: { deny: ["exec"] } }],
  ])("is filed for %s", async (_name, hostConfig) => {
    const w = await world(hostConfig);
    expect(await captureSquadProposal(w.deps, { agentId: "main", messages: [reply(proposal())] })).toMatchObject({ status: "filed" });
    expect(await w.pendingSquads()).toEqual(["docs-crew"]);
  });

  it.each([
    ["the agent's own deny list names squad_propose", { agents: { entries: { main: { tools: { deny: ["squad_propose"] } } } } }],
    ["the global deny list names the plugin group", { tools: { deny: ["group:plugins"] } }],
    ["the global deny list names this plugin", { tools: { deny: ["clawsquads"] } }],
    ["the sandbox denies the plugin group", { agents: { defaults: { sandbox: { mode: "all" } } }, tools: { sandbox: { tools: { deny: ["group:plugins"] } } } }],
    ["the agent's sandbox deny overrides the global list with a matching wildcard", {
      agents: { entries: { main: { sandbox: { mode: "all" }, tools: { sandbox: { tools: { deny: ["squad_prop*"] } } } } } },
      tools: { sandbox: { tools: { deny: ["group:plugins"] } } },
    }],
  ])("is not filed when %s", async (_name, hostConfig) => {
    const w = await world(hostConfig);
    expect(await captureSquadProposal(w.deps, { agentId: "main", messages: [reply(proposal())] })).toEqual({ status: "denied" });
    expect(await w.store.list()).toEqual([]);
  });

  it("is not filed when the block is not JSON or not a proposal, and says why", async () => {
    const w = await world();
    expect(await captureSquadProposal(w.deps, { agentId: "main", messages: [reply("{ not json")] })).toEqual({
      status: "invalid",
      errors: [expect.stringContaining("the block is not valid JSON: ")],
    });
    const partial = await captureSquadProposal(w.deps, { agentId: "main", messages: [reply({ goal: "Ship the docs", squad: { id: "docs-crew" } })] });
    expect(partial.status).toBe("invalid");
    expect((partial as { errors: string[] }).errors.some((error) => error.startsWith("squad."))).toBe(true);
    expect(await w.store.list()).toEqual([]);
  });

  it("reads only the run's final assistant message, as text or as text parts", async () => {
    const w = await world();
    const earlier = [user, reply(proposal()), user, { role: "assistant", content: "Anything else?" }];
    expect(await captureSquadProposal(w.deps, { agentId: "main", messages: earlier })).toEqual({ status: "none" });
    expect(await captureSquadProposal(w.deps, { agentId: "main", messages: [user] })).toEqual({ status: "none" });
    const parts = { role: "assistant", content: [{ type: "text", text: "The plan:" }, { type: "text", text: block(proposal()) }] };
    expect(await captureSquadProposal(w.deps, { agentId: "main", messages: [user, parts] })).toMatchObject({ status: "filed" });
  });

  it("takes the last block of a reply, and the same squad sent again replaces its pending proposal", async () => {
    const w = await world();
    const two = { role: "assistant", content: `${block(proposal("first-crew"))}\n\nCorrected:\n\n${block(proposal())}` };
    expect(await captureSquadProposal(w.deps, { agentId: "main", messages: [two] })).toMatchObject({ status: "filed", squadId: "docs-crew" });
    const again = await captureSquadProposal(w.deps, { agentId: "main", messages: [reply(proposal())] });
    expect(await w.store.list()).toMatchObject([{ id: (again as { proposalId: string }).proposalId, squad: { id: "docs-crew" } }]);
  });

  it("is on file before the host checks answer", async () => {
    const w = await world();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run = async () => {
      await held;
      return { code: 1, stdout: "", stderr: "host is busy" };
    };
    const capture = captureSquadProposal({ ...w.deps, run }, { agentId: "main", messages: [user, reply(proposal())] });
    await vi.waitFor(async () => expect(await w.pendingSquads()).toEqual(["docs-crew"]));
    release();
    expect(await capture).toMatchObject({ status: "filed", squadId: "docs-crew" });
  });

  it("files the reply's last block when the agent writes on after it", async () => {
    const w = await world();
    const note = "Note: the coordinator is `main`. Nothing in the squad exists until the proposal is approved.";
    const messages = [user, { role: "assistant", content: `Here is the squad.\n\n${block(proposal())}\n\n${note}` }];
    expect(await captureSquadProposal(w.deps, { agentId: "main", messages })).toMatchObject({ status: "filed", squadId: "docs-crew" });
    expect(await w.pendingSquads()).toEqual(["docs-crew"]);
  });

  it("ignores a block in an earlier message, inside another fenced block or under another label", async () => {
    const w = await world();
    for (const messages of [
      [reply(proposal()), user],
      [{ role: "assistant", content: `${FENCE}` + "`markdown\n" + block(proposal()) + "\n" + FENCE + "`" }],
      [{ role: "assistant", content: block(proposal()).replace("clawsquads-proposal", "clawsquads-proposal-example") }],
    ]) {
      expect(await captureSquadProposal(w.deps, { agentId: "main", messages })).toEqual({ status: "none" });
    }
    expect(await w.store.list()).toEqual([]);
  });

  it("past the cap the proposer's own oldest pending proposal goes, not another agent's", async () => {
    const w = await world();
    await w.put("other-0", "helper");
    await w.put("mine-old", "main");
    for (let n = 1; n < SQUAD_PROPOSALS_MAX - 1; n += 1) await w.put(`other-${n}`, "helper");
    expect(await w.pendingSquads()).toHaveLength(SQUAD_PROPOSALS_MAX);

    expect(await captureSquadProposal(w.deps, { agentId: "main", messages: [reply(proposal("mine-new"))] })).toMatchObject({ status: "filed" });
    const pending = await w.pendingSquads();
    expect(pending).toHaveLength(SQUAD_PROPOSALS_MAX);
    expect(pending).toContain("mine-new");
    expect(pending).not.toContain("mine-old");
    expect(pending.filter((id) => id.startsWith("other-"))).toHaveLength(SQUAD_PROPOSALS_MAX - 1);
  });
});

describe("what the agent is told on its next turn", () => {
  const filed = { status: "filed" as const, proposalId: "prop-1", squadId: "docs-crew" };

  it("a pending proposal, with its warnings", () => {
    expect(captureNotice({ ...filed, errors: [], warnings: [{ code: "ephemeral-missing-tools", message: "\"scout\" declares neither tools.allow nor tools.deny" }] })).toBe(
      [
        "## ClawSquads",
        "Proposal prop-1 for squad docs-crew is pending. Tell the user to open the ClawSquads tab to approve it; the squad does not exist yet.",
        "- warning ephemeral-missing-tools: \"scout\" declares neither tools.allow nor tools.deny",
      ].join("\n"),
    );
  });

  it("a stored proposal that cannot be approved, with the errors to fix", () => {
    expect(captureNotice({ ...filed, errors: [{ code: "model-unknown", message: "coordinator.model: acme/none is not on this host" }], warnings: [] })).toBe(
      [
        "## ClawSquads",
        "Proposal prop-1 for squad docs-crew is stored but cannot be approved until these errors are fixed. Send the whole corrected `clawsquads-proposal` block again:",
        "- error model-unknown: coordinator.model: acme/none is not on this host",
      ].join("\n"),
    );
  });

  it("a block that was not filed, a deny, and nothing when there was no block", () => {
    expect(captureNotice({ status: "invalid", errors: ["squad.coordinator: Required"] })).toBe(
      ["## ClawSquads", "Your `clawsquads-proposal` block was not filed:", "- squad.coordinator: Required", "Send the whole corrected block again."].join("\n"),
    );
    expect(captureNotice({ status: "denied" })).toBe(
      [
        "## ClawSquads",
        "Your last reply held a `clawsquads-proposal` block, but this host's tool policy denies squad tools to you, so nothing was filed.",
        "Tell the user an operator has to lift the deny or build the squad in the ClawSquads tab.",
      ].join("\n"),
    );
    expect(captureNotice({ status: "none" })).toBeUndefined();
  });
});

describe("the capture hooks", () => {
  type Handler = (event: unknown, ctx: { agentId?: string; sessionKey?: string }) => unknown;

  async function hooks(hostConfig?: unknown) {
    const w = await world(hostConfig);
    const handlers: Record<string, Handler> = {};
    const warnings: string[] = [];
    const api = {
      on: (name: string, registered: Handler) => {
        handlers[name] = registered;
      },
      logger: { warn: (message: string) => warnings.push(message) },
    } as unknown as OpenClawPluginApi;
    const capture = createSquadProposalCapture(w.deps);
    registerSquadContextHook(api, { squadForMember: () => undefined, readHostConfig: w.deps.readHostConfig, notice: (ctx) => capture.noticeFor(ctx) });
    registerSquadProposalCapture(api, capture);
    return { ...w, warnings, agentEnd: handlers.agent_end!, beforePrompt: handlers.before_prompt_build! };
  }
  const chat = { agentId: "main", sessionKey: "agent:main:chat" };

  it("file the block when the run ends and tell that agent's next turn in the same session, until that run ends", async () => {
    const h = await hooks();
    await h.agentEnd({ messages: [user, reply(proposal())], success: true }, chat);
    const [stored] = await h.store.list();
    expect(stored).toMatchObject({ proposedBy: "main", squad: { id: "docs-crew" } });

    const told = { prependContext: expect.stringContaining(`Proposal ${stored!.id} for squad docs-crew is `) };
    expect(h.beforePrompt({}, chat)).toEqual(told);
    expect(h.beforePrompt({}, chat)).toEqual(told);
    expect(h.beforePrompt({}, { agentId: "main", sessionKey: "agent:main:other" })).toBeUndefined();
    expect(h.beforePrompt({}, { agentId: "helper", sessionKey: "agent:main:chat" })).toBeUndefined();

    await h.agentEnd({ messages: [user, { role: "assistant", content: "Done." }], success: true }, chat);
    expect(h.beforePrompt({}, chat)).toBeUndefined();
    expect(h.warnings).toEqual([]);
  });

  it("file nothing for a failed run or a turn with no agent", async () => {
    const h = await hooks();
    await h.agentEnd({ messages: [reply(proposal())], success: false }, chat);
    await h.agentEnd({ messages: [reply(proposal())], success: true }, {});
    expect(await h.store.list()).toEqual([]);
    expect(h.beforePrompt({}, chat)).toBeUndefined();
  });

  it("tell a denied agent that nothing was filed", async () => {
    const h = await hooks({ tools: { deny: ["squad_propose"] } });
    await h.agentEnd({ messages: [reply(proposal())], success: true }, chat);
    expect(await h.store.list()).toEqual([]);
    expect(h.beforePrompt({}, chat)).toEqual({ prependContext: expect.stringContaining("denies squad tools to you, so nothing was filed.") });
  });
});

describe("the standing guide for an agent with no squad_propose", () => {
  type Handler = (event: unknown, ctx: { agentId?: string; sessionKey?: string; sandboxed?: boolean }) => unknown;
  const GUIDE = "ClawSquads runs on this gateway.";

  async function prompts(hostConfig: unknown = NO_PLUGIN_TOOLS) {
    const w = await world(hostConfig);
    const handlers: Record<string, Handler> = {};
    const api = {
      on: (name: string, registered: Handler) => {
        handlers[name] = registered;
      },
    } as unknown as OpenClawPluginApi;
    const capture = createSquadProposalCapture(w.deps);
    registerSquadContextHook(api, {
      squadForMember: (id) => w.deps.registry.byMember(id)?.manifest ?? undefined,
      readHostConfig: w.deps.readHostConfig,
      notice: (ctx) => capture.noticeFor(ctx),
      guide: (ctx) => capture.guideFor(ctx),
    });
    const system = (agentId: string, sandboxed?: boolean) =>
      (handlers.before_prompt_build!({}, { agentId, ...(sandboxed === undefined ? {} : { sandboxed }) }) as { appendSystemContext?: string } | undefined)
        ?.appendSystemContext;
    return { ...w, system };
  }

  it("tells an agent whose profile leaves plugin tools out that ClawSquads is here and how to file a plan", async () => {
    const text = (await prompts()).system("main")!;
    expect(text).toContain(GUIDE);
    expect(text).toContain("You cannot call `squad_propose` in this session.");
    expect(text).toContain(`${FENCE}clawsquads-proposal\n{"goal":`);
    expect(text).toContain('"coordinator":{"id":"main","role":"coordinator","source":"host"');
    expect(text).toContain("Use ephemerals for task work.");
  });

  it("carries an example block that is filed as it is written", async () => {
    const h = await prompts();
    const text = h.system("main")!;
    const start = text.indexOf(`${FENCE}clawsquads-proposal`);
    const example = text.slice(start, text.indexOf(FENCE, start + FENCE.length) + FENCE.length);
    const result = await captureSquadProposal(h.deps, { agentId: "main", messages: [user, { role: "assistant", content: `The plan we agreed.\n\n${example}` }] });
    expect(result).toMatchObject({ status: "filed", squadId: "docs-crew" });
    expect((result as { errors: { code: string }[] }).errors.filter((issue) => issue.code === "manifest")).toEqual([]);
    expect(await h.store.list()).toMatchObject([
      { proposedBy: "main", squad: { coordinator: { id: "main", source: "host" }, specialists: [], ephemerals: [{ id: "writer", owner: "main" }] } },
    ]);
  });

  const silent: [string, unknown][] = [
    ["an agent that can call squad_propose", {}],
    ["an agent the deny list keeps from squad tools", { tools: { profile: "messaging", deny: ["squad_propose"] } }],
    ["the gateway's system agent", { tools: { profile: "messaging" }, agents: { defaults: { systemAgent: { agentId: "main" } } } }],
    ["an agent on a host whose settings cannot be read", null],
  ];
  it.each(silent)("says nothing to %s", async (_name, hostConfig) => {
    expect((await prompts(hostConfig)).system("main")).toBeUndefined();
  });

  it("goes by the turn's own sandbox when only some sessions are sandboxed", async () => {
    const h = await prompts({ agents: { defaults: { sandbox: { mode: "non-main" } } } });
    expect(h.system("main", false)).toBeUndefined();
    expect(h.system("main", true)).toContain(GUIDE);
  });

  it("leaves a squad's members with their squad context and its lane agents with nothing", async () => {
    const h = await prompts();
    const dir = path.join(h.deps.registry.squadsDir, "studio");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "squad.json"), JSON.stringify({
      schemaVersion: 1,
      id: "studio",
      sharedDir: "/srv/squads/studio/shared",
      privateRoot: "/srv/squads/studio/private",
      coordinator: { id: "atlas", role: "planner" },
      specialists: [{ id: "scout", role: "researcher", domain: "research" }],
      ephemerals: [{ id: "digger", purpose: "survey", isolation: "backing", tools: { allow: ["read"] } }],
    }));
    h.deps.registry.invalidate();
    expect(h.system("scout")).toContain("## Squad context");
    expect(h.system("scout")).not.toContain(GUIDE);
    expect(h.system("studio-eph-digger")).toBeUndefined();
    expect(h.system("main")).toContain(GUIDE);
  });

  it("forwards hostConfig when approving a local-only host-member squad proposal", async () => {
    const ws = path.join(await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-local-host-"))), "ws");
    roots.push(path.dirname(ws));
    await fs.mkdir(ws, { recursive: true });
    const hostConfig = {
      agents: {
        entries: {
          "local-host": {
            model: { primary: "ollama/qwen3:8b", fallbacks: [] },
            utilityModel: "",
            subagents: { model: { primary: "ollama/qwen3:8b", fallbacks: [] } },
            modelPolicy: { allow: ["ollama/qwen3:8b"] },
            workspace: ws,
          },
        },
      },
    };
    const w = await world(hostConfig);
    const localProposal = parseSquadProposalInput({
      goal: "Run a local crew",
      squad: {
        id: "local-crew",
        name: "Local Crew",
        modelRouting: "local-only",
        coordinator: { id: "local-host", source: "host", role: "coordinator", why: "Coordinates local work." },
        specialists: [],
        ephemerals: [],
      },
    });
    if (!localProposal.ok) throw new Error(localProposal.errors.join("; "));
    const stored = await w.store.put({ goal: localProposal.goal, squad: localProposal.squad }, "local-host");
    const run = async (args: string[]) => {
      if (args[0] === "models") {
        return {
          code: 0,
          stderr: "",
          stdout: JSON.stringify({ models: [{ key: "ollama/qwen3:8b", available: true, local: true }] }),
        };
      }
      if (args[0] === "agents" && args[1] === "list") {
        return { code: 0, stderr: "", stdout: JSON.stringify([{ id: "local-host", workspace: ws }]) };
      }
      return { code: 0, stdout: "{}", stderr: "" };
    };
    const deps = {
      proposals: w.store,
      registry: w.deps.registry,
      run,
      hostConfig: () => hostConfig,
      liveSwapRefusal: async () => undefined,
      squadUp: {
        plan: async () => ({ agents: [], missing: [], toCreate: [], toUpdate: [] }) as never,
        run: async () => ({ result: { ok: true, installed: [], installedComplete: true, written: [], unwritten: [], missing: [], orphaned: [] } as never }),
      },
    };
    const preview = await runSquadProposalAction(deps, "squad-proposal-approve", { id: stored.id });
    if (!preview.ok) throw new Error(preview.errors.join("\n"));
    const result = await runSquadProposalAction(deps, "squad-proposal-approve", { id: stored.id, confirm: true, proposalReview: preview.proposalReview });
    expect(result).toEqual(expect.objectContaining({ ok: true, squad: "local-crew", served: true }));
    expect(w.deps.registry.get("local-crew")?.manifest?.modelRouting).toBe("local-only");
  });
});
