// squad_apply: who may call it, the operator's approval prompt, and the squad it creates once the system
// agent's turn ends, through the real proposal store, create path and up ops with a scripted host CLI.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import type { SquadProposalActionDeps } from "../../src/control-ui/panel/panel-actions.js";
import { openLedger } from "../../src/ledger/store.js";
import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { registerSquadApplyTool } from "../../src/squad/lifecycle/squad-apply-tool.js";
import { createSquadProposalCapture } from "../../src/squad/proposals/squad-proposal-capture.js";
import { createSquadProposalStore, proposalManifestObject, resolveSquadProposalsDir } from "../../src/squad/proposals/squad-proposals.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { createSquadUpOps, type SquadUpOps } from "../../src/squad/lifecycle/squad-up-exec.js";
import { installApplySkill } from "../../src/squad/system-agent.js";
import { specialist } from "../helpers/member-fixtures.js";

const ok = (stdout: string): ClawCommandResult => ({ code: 0, stdout, stderr: "" });
const fail = (stderr: string): ClawCommandResult => ({ code: 1, stdout: "", stderr });

type Prompt = {
  title: string;
  description: string;
  severity?: string;
  timeoutMs?: number;
  allowedDecisions?: string[];
  onResolution: (decision: string) => void;
};
type HookResult = { block?: boolean; blockReason?: string; requireApproval?: Prompt } | undefined;
type Turn = { agentId?: string; sessionKey?: string; runId?: string };
type Tool = {
  name: string;
  execute: (toolCallId: string, params: Record<string, unknown>) => Promise<{ content: { type: string; text: string }[]; details: Record<string, unknown> }>;
};

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

const proposal = (squadId = "docs-crew") => ({
  goal: "Ship the docs",
  squad: {
    id: squadId,
    name: "Docs Crew",
    sandbox: { enabled: true, backend: "docker" as const },
    theme: "arcade",
    coordinator: { id: `${squadId}-lead`, role: "coordinator", template: "stock:coordinator", name: "Atlas", emoji: "🧭", why: "plans and routes the work" },
    specialists: [specialist(`${squadId}-brick`, "builder", "delivery"), specialist(`${squadId}-hawk`, "reviewer", "review")],
  },
});

const SYSTEM = { agents: { defaults: { systemAgent: { agentId: "ops" } } } };
const APPLY_SESSION = "agent:ops:clawsquads:docs-crew:apply";

async function world(options: { hostConfig?: Record<string, unknown>; skill?: boolean; busyChecks?: number } = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-apply-")));
  roots.push(root);
  const squadsDir = path.join(root, "squads");
  await fs.mkdir(squadsDir, { recursive: true });
  const registry = createSquadRegistry({ squadsDir });
  const store = createSquadProposalStore(resolveSquadProposalsDir(squadsDir));
  const workspace = path.join(root, "ops-workspace");
  if (options.skill !== false) await installApplySkill(workspace);
  const hostConfig = options.hostConfig ?? SYSTEM;
  const roster = new Map<string, string>();
  const calls: string[][] = [];
  let busyLeft = options.busyChecks ?? 0;
  const run = vi.fn(async (args: string[]): Promise<ClawCommandResult> => {
    calls.push(args);
    const [a, b] = args;
    if (a === "agent") return ok(JSON.stringify({ status: "ok", result: { payloads: [{ text: "reported" }] } }));
    if (a === "agents" && b === "list") return ok(JSON.stringify([...roster].map(([id, dir]) => ({ id, workspace: dir }))));
    if (a === "agents" && b === "set-identity") return ok("{}");
    if (a === "models") return ok(JSON.stringify({ models: [{ key: "acme/one", available: true }] }));
    if (a === "templates" && b === "add") {
      if (args.includes("--dry-run")) return ok("{}");
      const id = args[args.indexOf("--agent-id") + 1]!;
      const dir = path.join(root, "template-workspaces", id);
      await fs.mkdir(dir, { recursive: true });
      roster.set(id, dir);
      return ok(JSON.stringify({ agentId: id }));
    }
    if (a === "gateway" && b === "call") {
      const busy = args[2] === "status" && busyLeft > 0;
      if (busy) busyLeft -= 1;
      return ok(JSON.stringify({ shutdownBudget: { activeWork: { runs: busy ? 1 : 0 } } }));
    }
    if (a === "config" && b === "get" && args[2] === "agents.entries") return ok("{}");
    if (a === "config" && b === "get" && args[2] === "plugins.entries.clawsquads.hooks") return ok('{"allowConversationAccess":true}');
    if (a === "config" && b === "get") return ok('{"id":"x"}');
    return fail(`unhandled ${args.join(" ")}`);
  });
  const realUp = createSquadUpOps({
    registry,
    readHostConfig: () => hostConfig,
    runClawCommand: run,
    mutateConfig: (async (params: { mutate: (draft: never, ctx: never) => unknown }) => {
      const draft = structuredClone(hostConfig);
      await params.mutate(draft as never, {} as never);
      return { persistedSourceConfig: draft };
    }) as never,
    canWriteBindAllowlist: async () => false,
    ledger: openLedger(path.join(root, "ledger.sqlite")),
    logger: { info: () => {} },
  });
  const host = { planDown: false, warnings: ["Review local stock Templates."] };
  const squadUp: SquadUpOps = {
    plan: async (manifestPath, manifest) => {
      if (host.planDown) throw new Error("host did not answer");
      return { ...await realUp.plan(manifestPath, manifest), templateRisk: { warnings: host.warnings } };
    },
    run: realUp.run,
  };
  const deps: SquadProposalActionDeps = { proposals: store, registry, run, squadUp, hostConfig: () => hostConfig };

  const handlers: Record<string, (event: unknown, ctx: Turn) => unknown> = {};
  let factory: ((ctx: Turn) => Tool) | undefined;
  const warnings: string[] = [];
  const sleeps: number[] = [];
  const clock = { now: 1_000 };
  const api = {
    on: (name: string, handler: (event: unknown, ctx: Turn) => unknown) => {
      handlers[name] = handler;
    },
    registerTool: (make: (ctx: Turn) => Tool) => {
      factory = make;
    },
  } as unknown as OpenClawPluginApi;
  const apply = registerSquadApplyTool(api, {
    proposals: deps,
    readHostConfig: () => hostConfig,
    workspaceFor: (agentId) => (agentId === "ops" ? workspace : undefined),
    logger: { warn: (message) => warnings.push(message) },
    now: () => clock.now,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  const put = () => store.put(proposal(), "main");
  const prompt = (agentId: string | undefined, proposalId: string) =>
    handlers.before_tool_call!({ toolName: "squad_apply", toolCallId: "call-1", params: { proposalId } }, { agentId, sessionKey: APPLY_SESSION, runId: "run-1" }) as Promise<HookResult>;
  const call = (agentId: string | undefined, proposalId: string, sessionKey = APPLY_SESSION, toolCallId = "call-1", runId = "run-1") =>
    factory!({ agentId, sessionKey, runId }).execute(toolCallId, { proposalId });
  const endTurn = async (agentId: string, sessionKey = APPLY_SESSION) => {
    handlers.agent_end!({ success: true, messages: [] }, { agentId, sessionKey, runId: "run-1" });
    await apply.idle();
  };
  /** The operator allows the prompt and the system agent's tool call goes through. */
  const approve = async (proposalId: string) => {
    const asked = await prompt("ops", proposalId);
    asked!.requireApproval!.onResolution("allow-once");
    return call("ops", proposalId);
  };
  const turns = () => calls.filter((entry) => entry[0] === "agent");
  const added = () => calls.filter((entry) => entry[0] === "templates" && entry[1] === "add" && !entry.includes("--dry-run"));
  const squadDirs = async () => (await fs.readdir(squadsDir)).filter((name) => !name.startsWith("."));
  return { root, squadsDir, registry, store, hostConfig, host, apply, handlers, put, prompt, call, endTurn, approve, turns, added, squadDirs, warnings, sleeps, clock };
}

const turnTo = (message: unknown) => ["agent", "--agent", "ops", "--session-key", "clawsquads:docs-crew:apply", "--message", message, "--json", "--timeout", "900"];

async function installDocsManifest(squadsDir: string, modelRouting?: "local-only") {
  const home = path.join(squadsDir, "docs-crew");
  const manifest = proposalManifestObject({ ...proposal().squad, name: "Installed Docs", modelRouting }, {
    sharedDir: path.join(home, "shared"), privateRoot: path.join(home, "private"),
  });
  await fs.mkdir(home, { recursive: true });
  await fs.writeFile(path.join(home, "squad.json"), JSON.stringify(manifest));
}

describe("squad_apply caller", () => {
  it("is refused in the prompt and in the tool when it is not the system agent", async () => {
    const w = await world();
    const stored = await w.put();
    const refusal = "squad_apply runs only for this gateway's system agent (ops). The proposal waits in the ClawSquads tab.";
    expect(await w.prompt("main", stored.id)).toEqual({ block: true, blockReason: refusal });
    expect(await w.prompt(undefined, stored.id)).toEqual({ block: true, blockReason: refusal });
    await expect(w.call("main", stored.id)).rejects.toThrow(refusal);
    await w.endTurn("main", "agent:main:chat");
    expect(await w.squadDirs()).toEqual([]);
    expect(w.added()).toEqual([]);
    expect((await w.store.list()).map((entry) => entry.id)).toEqual([stored.id]);
  });

  it("is refused when the gateway names no system agent", async () => {
    const w = await world({ hostConfig: {} });
    const stored = await w.put();
    const refusal = "No system agent is set on this gateway, so squad_apply is unavailable. The proposal waits in the ClawSquads tab.";
    expect(await w.prompt("main", stored.id)).toEqual({ block: true, blockReason: refusal });
    await expect(w.call("main", stored.id)).rejects.toThrow(refusal);
  });

  it("is refused for a proposal that is not pending", async () => {
    const w = await world();
    expect(await w.prompt("ops", "prop-missing")).toEqual({ block: true, blockReason: 'No pending squad proposal "prop-missing".' });
    expect(await w.prompt("ops", "  ")).toEqual({ block: true, blockReason: "squad_apply needs proposalId" });
  });
});

describe("the squad_apply approval prompt", () => {
  it.each([undefined, "prefer-local" as const])("keeps an installed local-only squad on the panel path for requested routing %s", async (modelRouting) => {
    const w = await world();
    await installDocsManifest(w.squadsDir, "local-only");
    const input = proposal();
    const stored = await w.store.put({ ...input, squad: { ...input.squad, modelRouting } }, "main");
    expect(await w.apply.handOff({ proposalId: stored.id, squadId: stored.squad.id, proposedBy: "main" })).toBeUndefined();
    await w.apply.idle();
    expect(w.turns()).toEqual([]);
    expect(await w.prompt("ops", stored.id)).toEqual({
      block: true, blockReason: "Approve local-only squad proposals directly in the ClawSquads tab.",
    });
  });

  it("requires a new approval if a reviewed creation becomes an upgrade before turn end", async () => {
    const w = await world();
    const stored = await w.put();
    await w.approve(stored.id);
    await installDocsManifest(w.squadsDir);
    await w.endTurn("ops");
    expect(w.turns()[0]?.[6]).toContain("changed after it was approved");
    expect(w.registry.get("docs-crew")?.manifest?.name).toBe("Installed Docs");
    expect(w.added()).toEqual([]);
    expect(await w.store.get(stored.id)).toBeDefined();
  });

  it("blocks an OpenShell plan before asking when the native plugin is disabled", async () => {
    const w = await world();
    const input = proposal();
    const stored = await w.store.put({ ...input, squad: { ...input.squad, sandbox: { enabled: true, backend: "openshell" as const } } }, "main");
    expect(await w.prompt("ops", stored.id)).toMatchObject({ block: true, blockReason: expect.stringContaining("openshell-plugin-off") });
    expect(await w.squadDirs()).toEqual([]);
    expect(w.added()).toEqual([]);
  });

  it("allows runtime-scoped ephemerals with tools.allow and still blocks backed ephemerals", async () => {
    const w = await world();
    const runtimeProposal = proposal("docs-rt");
    const runtimeStored = await w.store.put({
      ...runtimeProposal,
      squad: {
        ...runtimeProposal.squad,
        ephemerals: [{
          id: "reader",
          purpose: "Read docs",
          model: "acme/one",
          modelWhy: "Fast read-only lane model.",
          isolation: "runtime" as const,
          tools: { allow: ["read"] },
        }],
      },
    }, "main");
    const allowed = await w.prompt("ops", runtimeStored.id);
    expect(allowed?.blockReason).toBeUndefined();
    expect(allowed?.block).toBeUndefined();
    expect(allowed?.requireApproval).toBeDefined();

    const backedProposal = proposal("docs-bk");
    const backedStored = await w.store.put({
      ...backedProposal,
      squad: {
        ...backedProposal.squad,
        ephemerals: [{ id: "writer", purpose: "Write docs", isolation: "backing" as const, tools: { allow: ["write"] } }],
      },
    }, "main");
    expect(await w.prompt("ops", backedStored.id)).toEqual({
      block: true,
      blockReason: "Review and approve persistent backing agent IDs directly in the ClawSquads tab.",
    });
  });

  it("discloses the Gateway creation policy and refuses an isolation change after approval", async () => {
    const plugin = { enabled: true, config: { from: "image:1", gatewayEndpoint: "https://private.example.org", policy: "" } };
    const w = await world({ hostConfig: { ...SYSTEM, plugins: { entries: { openshell: plugin } } } });
    const input = proposal();
    const stored = await w.store.put({ ...input, squad: { ...input.squad, sandbox: { enabled: true, backend: "openshell" as const } } }, "main");
    const request = (await w.prompt("ops", stored.id))!.requireApproval!;
    expect(request.description).toContain("set no-network creation policy for all new Gateway OpenShell sandboxes");
    expect(request.description).not.toContain("private.example.org");
    request.onResolution("allow-once");
    await w.call("ops", stored.id);
    plugin.config.policy = "/changed/creation-policy.yaml";
    await w.endTurn("ops");
    expect(await w.squadDirs()).toEqual([]);
    expect(w.added()).toEqual([]);
    expect(w.turns()[0]![6]).toContain("isolation settings changed");
  });

  it("lists the members and the config changes inside the host's limits and writes nothing", async () => {
    const w = await world();
    const stored = await w.put();
    const asked = await w.prompt("ops", stored.id);
    expect(asked?.block).toBeUndefined();
    const request = asked!.requireApproval!;
    expect(request).toMatchObject({ title: "Create squad Docs Crew", severity: "warning", timeoutMs: 600_000, allowedDecisions: ["allow-once", "deny"] });
    const lines = request.description.split("\n");
    expect(lines[0]).toBe("main planned squad docs-crew: Ship the docs");
    expect(lines[1]).toBe(
      "Members (3): docs-crew-lead (coordinator): Template stock:coordinator; docs-crew-brick (builder): Template stock:builder; docs-crew-hawk (reviewer): Template stock:reviewer",
    );
    expect(lines[2]).toMatch(/^Config changes: agents\.entries for 3 members \(.*tools.*\)\.$/);
    expect(lines[2]).toContain("Docker");
    expect(lines[3]).toBe("Template warnings: Review local stock Templates.");
    expect(lines[4]).toBe("Allowing creates the squad and accepts the Template warning. Full plan: ClawSquads tab.");
    expect(lines).toHaveLength(5);
    expect(request.description.length).toBeLessThanOrEqual(512);
    expect(await w.squadDirs()).toEqual([]);
    expect(w.added()).toEqual([]);
  });

  it("keeps the largest squad, a long name and a long goal inside the host's 80 and 512 characters with every member on it", async () => {
    const w = await world();
    w.host.warnings = ["Details of this Template ".repeat(30)];
    const big = proposal();
    big.goal = "Ship the docs for every product line. ".repeat(50).trim();
    big.squad.name = "Docs Crew ".repeat(12).trim();
    big.squad.specialists = Array.from({ length: 12 }, (_, index) => specialist(`docs-crew-member-${index + 1}`, index % 2 ? "reviewer" : "builder", `area-${index + 1}`));
    const stored = await w.store.put(big, "main");
    const asked = await w.prompt("ops", stored.id);
    expect(asked?.blockReason).toBeUndefined();
    const request = asked!.requireApproval!;
    expect(request.title).toHaveLength(80);
    expect(request.title.startsWith("Create squad Docs Crew Docs Crew")).toBe(true);
    expect(request.description.length).toBeLessThanOrEqual(512);
    const lines = request.description.split("\n");
    expect(lines[0]!.startsWith("main planned squad docs-crew: Ship the docs")).toBe(true);
    expect(lines[1]!.startsWith("Members (13): docs-crew-lead")).toBe(true);
    expect(lines[1]!.split(": ")[1]!.split(", ").map((entry) => entry.split(" ")[0])).toEqual([
      "docs-crew-lead",
      ...Array.from({ length: 12 }, (_, index) => `docs-crew-member-${index + 1}`),
    ]);
    expect(lines.at(-1)).toBe("Allowing creates the squad unless a Template needs review; that keeps it pending for the ClawSquads tab.");
  });

  it("refuses a proposal whose squad cannot be created", async () => {
    const w = await world();
    const stored = await w.put();
    await fs.mkdir(path.join(w.squadsDir, "docs-crew"), { recursive: true });
    await fs.writeFile(
      path.join(w.squadsDir, "docs-crew", "squad.json"),
      JSON.stringify({ schemaVersion: 1, id: "docs-crew", sharedDir: path.join(w.root, "s"), privateRoot: path.join(w.root, "p"), coordinator: { id: "other-lead" } }),
    );
    w.registry.invalidate();
    const asked = await w.prompt("ops", stored.id);
    expect(asked?.block).toBe(true);
    expect(asked?.blockReason).toContain(`Proposal ${stored.id} cannot be applied until these errors are fixed:`);
    expect(asked?.blockReason).toContain('- squad-exists: a squad "docs-crew" already exists');
  });
});

describe("squad_apply without the operator's approval", () => {
  const unapproved = "squad_apply changes nothing until the operator allows its prompt, and no approval is on record for this call.";

  it("changes nothing when the prompt was never answered, was denied, or timed out", async () => {
    const w = await world();
    const stored = await w.put();
    await expect(w.call("ops", stored.id)).rejects.toThrow(unapproved);
    for (const decision of ["deny", "timeout", "cancelled"]) {
      const asked = await w.prompt("ops", stored.id);
      asked!.requireApproval!.onResolution(decision);
      await expect(w.call("ops", stored.id)).rejects.toThrow(unapproved);
    }
    await w.endTurn("ops");
    expect(await w.squadDirs()).toEqual([]);
    expect(w.added()).toEqual([]);
    expect(w.turns()).toEqual([]);
    expect((await w.store.list()).map((entry) => entry.id)).toEqual([stored.id]);
  });

  it("uses an approval once, and not after ten minutes", async () => {
    const w = await world();
    const stored = await w.put();
    await w.approve(stored.id);
    await expect(w.call("ops", stored.id)).rejects.toThrow(unapproved);

    const again = await world();
    const late = await again.put();
    const asked = await again.prompt("ops", late.id);
    asked!.requireApproval!.onResolution("allow-once");
    again.clock.now += 600_000;
    await expect(again.call("ops", late.id)).rejects.toThrow(unapproved);
  });
});

describe("an approved squad_apply", () => {
  it("binds an approval to one tool call in one session and run", async () => {
    const w = await world();
    const stored = await w.put();
    const asked = await w.prompt("ops", stored.id);
    asked!.requireApproval!.onResolution("allow-once");
    await expect(w.call("ops", stored.id, "agent:ops:main")).rejects.toThrow("no approval");
    await expect(w.call("ops", stored.id, APPLY_SESSION, "different-call")).rejects.toThrow("no approval");
    await expect(w.call("ops", stored.id)).resolves.toMatchObject({ details: { state: "approved" } });
    w.handlers.agent_end!({ success: true, messages: [] }, { agentId: "ops", sessionKey: APPLY_SESSION, runId: "different-run" });
    await w.apply.idle();
    expect(await w.squadDirs()).toEqual([]);
    await w.endTurn("ops");
    expect(await w.squadDirs()).toEqual(["docs-crew"]);
  });

  it("leaves the proposal pending if Template warnings change after approval", async () => {
    const w = await world();
    const stored = await w.put();
    await w.approve(stored.id);
    w.host.warnings = ["A new Template warning requires review."];
    await w.endTurn("ops");
    expect(await w.squadDirs()).toEqual([]);
    expect((await w.store.list()).map((entry) => entry.id)).toEqual([stored.id]);
  });

  it("creates the squad through the create path when the system agent's turn ends, then tells that agent", async () => {
    const w = await world();
    const stored = await w.put();
    const answer = await w.approve(stored.id);
    expect(answer.content[0]!.text).toBe(
      "Approved. ClawSquads creates squad docs-crew when this turn ends and sends you the result.\nEnd your turn now; do not call squad_apply again.",
    );
    expect(answer.details).toEqual({ ok: true, proposalId: stored.id, squad: "docs-crew", state: "approved" });
    expect(await w.squadDirs()).toEqual([]);
    expect(w.added()).toEqual([]);

    await w.endTurn("main", "agent:main:chat");
    expect(await w.squadDirs()).toEqual([]);

    await w.endTurn("ops");
    const manifest = JSON.parse(await fs.readFile(path.join(w.squadsDir, "docs-crew", "squad.json"), "utf8"));
    expect(manifest).toMatchObject({
      id: "docs-crew",
      name: "Docs Crew",
      coordinator: { id: "docs-crew-lead", role: "coordinator", source: "template", template: "stock:coordinator", identity: { name: "Atlas", theme: "arcade" } },
      specialists: [
        { id: "docs-crew-brick", domain: "delivery" },
        { id: "docs-crew-hawk", domain: "review" },
      ],
    });
    expect(w.added().map((entry) => entry[entry.indexOf("--agent-id") + 1])).toEqual(["docs-crew-lead", "docs-crew-brick", "docs-crew-hawk"]);
    expect(await w.store.list()).toEqual([]);
    expect(w.registry.get("docs-crew")?.manifest?.coordinator.id).toBe("docs-crew-lead");
    expect(w.turns()).toEqual([
      turnTo(
        [
          `ClawSquads: squad docs-crew was created from proposal ${stored.id}.`,
          "Installed: docs-crew-lead, docs-crew-brick, docs-crew-hawk.",
          "Follow the Prove and Report steps of the apply-squad skill.",
        ].join("\n"),
      ),
    ]);
    expect(w.sleeps).toEqual([]);
    expect(w.warnings).toEqual([]);

    await w.endTurn("ops");
    expect(w.turns()).toHaveLength(1);
  });

  it("waits for the gateway to go idle before it applies", async () => {
    const w = await world({ busyChecks: 2 });
    const stored = await w.put();
    await w.approve(stored.id);
    await w.endTurn("ops");
    expect(w.sleeps).toEqual([3_000, 3_000]);
    expect(await w.squadDirs()).toEqual(["docs-crew"]);
    expect(await w.store.list()).toEqual([]);
  });

  it("leaves the proposal pending and says why when the gateway stays busy", async () => {
    const w = await world({ busyChecks: 99 });
    const stored = await w.put();
    await w.approve(stored.id);
    await w.endTurn("ops");
    expect(w.sleeps).toEqual([3_000, 3_000, 3_000, 3_000]);
    expect(await w.squadDirs()).toEqual([]);
    expect(w.added()).toEqual([]);
    expect((await w.store.list()).map((entry) => entry.id)).toEqual([stored.id]);
    expect(w.turns()).toEqual([
      turnTo(
        [
          `ClawSquads: proposal ${stored.id} for squad docs-crew was approved but not applied:`,
          "- gateway has work in flight (runs=1); nothing written — try again when it is idle",
          "The proposal is still pending. Tell the operator what stopped it; they can approve it in the ClawSquads tab.",
        ].join("\n"),
      ),
    ]);
  });

  it("does not apply a proposal that was edited after the operator allowed it", async () => {
    const w = await world();
    const stored = await w.put();
    await w.approve(stored.id);
    const edited = proposal();
    edited.squad.specialists.pop();
    edited.squad.specialists.push(specialist("docs-crew-scout", "reviewer", "research"));
    expect(await w.store.update(stored.id, edited)).toBeDefined();
    await w.endTurn("ops");
    expect(await w.squadDirs()).toEqual([]);
    expect(w.added()).toEqual([]);
    expect(w.turns()[0]![6]).toContain(`- proposal ${stored.id} changed after it was approved`);
  });

  it("says a proposal the operator settled in the tab is no longer pending", async () => {
    const w = await world();
    const stored = await w.put();
    await w.approve(stored.id);
    expect(await w.store.resolve(stored.id, "rejected")).toBe(true);
    await w.endTurn("ops");
    expect(await w.squadDirs()).toEqual([]);
    expect(w.added()).toEqual([]);
    expect(w.turns()).toEqual([
      turnTo(
        [
          `ClawSquads: proposal ${stored.id} for squad docs-crew is no longer pending: it was approved or rejected in the ClawSquads tab after the operator allowed your prompt.`,
          "Nothing was applied from here. Follow the Prove step of the apply-squad skill to see whether the squad exists, then report that.",
        ].join("\n"),
      ),
    ]);
  });

  it("keeps a squad whose Template members the prompt could not check pending for the tab", async () => {
    const w = await world();
    const stored = await w.put();
    w.host.planDown = true;
    const asked = await w.prompt("ops", stored.id);
    const lines = asked!.requireApproval!.description.split("\n");
    expect(lines.some((line) => line.startsWith("Template warnings"))).toBe(false);
    expect(lines.at(-1)).toBe("Allowing creates the squad unless a Template needs review; that keeps it pending for the ClawSquads tab.");
    asked!.requireApproval!.onResolution("allow-once");
    await w.call("ops", stored.id);
    w.host.planDown = false;
    await w.endTurn("ops");
    expect(await w.squadDirs()).toEqual([]);
    expect(w.added()).toEqual([]);
    expect((await w.store.list()).map((entry) => entry.id)).toEqual([stored.id]);
    expect(w.turns()[0]![6]).toContain("template members need the operator's review");
  });

  it("starts nothing when another session of the system agent ends", async () => {
    const w = await world();
    const stored = await w.put();
    await w.approve(stored.id);
    await w.endTurn("ops", "agent:ops:main");
    expect(await w.squadDirs()).toEqual([]);
    await w.endTurn("ops");
    expect(await w.squadDirs()).toEqual(["docs-crew"]);
  });
});

describe("a squad plan filed from chat", () => {
  const FENCE = "```";
  const reply = (body: unknown) => ({ role: "assistant", content: `Here is the squad we agreed.\n\n${FENCE}clawsquads-proposal\n${JSON.stringify(body, null, 2)}\n${FENCE}` });
  const user = { role: "user", content: "Set up a docs squad." };
  const chat = { agentId: "main", sessionKey: "agent:main:chat" };
  const messaging = (agents: Record<string, unknown>) => ({ tools: { profile: "messaging" }, agents });
  const READY = messaging({ defaults: { systemAgent: { agentId: "ops" } }, entries: { ops: { tools: { profile: "full" } } } });

  const file = async (w: Awaited<ReturnType<typeof world>>, turn = chat) => {
    const capture = createSquadProposalCapture({ registry: w.registry, store: w.store, readHostConfig: () => w.hostConfig, handOff: w.apply.handOff });
    const result = await capture.onAgentEnd({ messages: [user, reply(proposal())], success: true }, turn);
    await w.apply.idle();
    return { result, notice: capture.noticeFor(turn) };
  };

  it("goes to the system agent, and the agent that planned it is told so", async () => {
    const w = await world({ hostConfig: READY });
    const { result, notice } = await file(w);
    const [stored] = await w.store.list();
    expect(result).toMatchObject({ status: "filed", proposalId: stored!.id, squadId: "docs-crew", errors: [], handedTo: "ops" });
    expect(w.turns()).toEqual([
      turnTo(
        [
          "ClawSquads: main planned a squad with the user and cannot create it.",
          `Proposal ${stored!.id} for squad docs-crew is pending.`,
          `Follow the apply-squad skill: call squad_apply with proposalId "${stored!.id}". The operator gets an approval prompt; nothing changes before they allow it.`,
        ].join("\n"),
      ),
    ]);
    expect(notice).toContain(`Proposal ${stored!.id} for squad docs-crew is with this gateway's system agent (ops).`);
    expect(await w.squadDirs()).toEqual([]);
  });

  it("waits in the tab when the system agent has no apply-squad skill, cannot call squad_apply, planned it itself, or is not set", async () => {
    const cases: [Parameters<typeof world>[0], typeof chat][] = [
      [{ hostConfig: READY, skill: false }, chat],
      [{ hostConfig: messaging({ defaults: { systemAgent: { agentId: "ops" } } }) }, chat],
      [{ hostConfig: READY }, { agentId: "ops", sessionKey: "agent:ops:chat" }],
      [{ hostConfig: messaging({}) }, chat],
    ];
    for (const [options, turn] of cases) {
      const w = await world(options);
      const { result, notice } = await file(w, turn);
      expect(result).toMatchObject({ status: "filed", errors: [] });
      expect(result).not.toHaveProperty("handedTo");
      expect(w.turns()).toEqual([]);
      expect(notice).toContain("Tell the user to open the ClawSquads tab to approve it; the squad does not exist yet.");
    }
  });
});
