// The tab's START SQUAD: the plan, the confirm that runs the CLI's own `up`, the template-risk refusal and
// the refusal while the gateway has work in flight; the real action, the real `execUp`, a scripted host CLI.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { runPanelAction, type PanelActionDeps } from "../../../src/control-ui/panel/panel-actions.js";
import type { ClawCommandResult } from "../../../src/runners/claws-add-runner.js";
import { openLedger } from "../../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import { createSquadUpOps } from "../../../src/squad/lifecycle/squad-up-exec.js";
import { createSquadRegistry } from "../../../src/squad/squad-registry.js";

const ok = (stdout: string): ClawCommandResult => ({ code: 0, stdout, stderr: "" });
const fail = (stdout: string, stderr = ""): ClawCommandResult => ({ code: 1, stdout, stderr });

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) {
    const dir = roots.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

const RISK = "plugin pkg is not scanned";

/** A host whose roster grows as `agents add` / `templates add` run, and whose `templates add --dry-run` warns. */
async function setup(options: { template?: boolean; local?: boolean; busy?: boolean } = {}) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-squad-up-")));
  roots.push(root);
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: path.join(root, "shared"),
    privateRoot: path.join(root, "private"),
    coordinator: { id: "member-one", role: "planner" },
    specialists: [
      options.template
        ? { id: "member-two", role: "builder", domain: "delivery", source: "template", template: options.local ? "./tpl" : "@pub/builder" }
        : { id: "member-two", role: "builder", domain: "delivery" },
    ],
  });
  if (!result.ok) throw new Error(result.errors.join("; "));
  const manifest: SquadManifest = result.manifest;
  const manifestPath = path.join(root, "squad.json");
  await fs.writeFile(manifestPath, JSON.stringify(manifest));
  if (options.local) await fs.mkdir(path.join(root, "tpl"), { recursive: true });
  const roster = new Map<string, string>();
  const calls: string[][] = [];
  const draft = { agents: { entries: {} } };
  const run = vi.fn(async (args: string[]): Promise<ClawCommandResult> => {
    calls.push(args);
    const [a, b] = args;
    if (a === "agents" && b === "list") {
      return ok(JSON.stringify([...roster].map(([id, workspace]) => ({ id, workspace }))));
    }
    if (a === "agents" && b === "add") {
      roster.set(args[2]!, path.join(root, "private", args[2]!));
      return ok("{}");
    }
    if (a === "templates" && b === "add" && args.includes("--dry-run")) {
      return ok(JSON.stringify({ actions: [{ kind: "package", target: "pkg", details: { ownerAction: "install", riskWarning: RISK } }] }));
    }
    if (a === "templates" && b === "add") {
      if (!args.includes("--acknowledge-clawhub-risk")) {
        return fail(JSON.stringify({ error: { code: "clawhub_risk_acknowledgement_required" }, warnings: [RISK] }));
      }
      const id = args[args.indexOf("--agent-id") + 1]!;
      const workspace = path.join(root, "template-workspaces", id);
      await fs.mkdir(workspace, { recursive: true });
      roster.set(id, workspace);
      return ok(JSON.stringify({ agentId: id }));
    }
    if (a === "gateway" && b === "call") {
      return ok(JSON.stringify({ shutdownBudget: { activeWork: options.busy ? { runs: 2 } : { runs: 0 } } }));
    }
    if (a === "config" && b === "get") return ok(JSON.stringify(draft.agents.entries));
    return fail("", `unhandled ${args.join(" ")}`);
  });
  const mutateConfig = vi.fn(async (params: { mutate: (draft: never, ctx: never) => unknown }) => {
    await params.mutate(draft as never, {} as never);
    return { changed: true } as never;
  });
  const deps: PanelActionDeps = {
    run,
    getManifest: () => manifest,
    manifestPath,
    identitySet: vi.fn() as never,
    createCard: vi.fn() as never,
    createLinkedCard: vi.fn() as never,
    upsertBoard: vi.fn() as never,
    mkdir: async (dir) => dir,
    writeNewFile: async () => undefined,
    getLiveCards: async () => [],
    squadUp: createSquadUpOps({
      registry: createSquadRegistry({ squadsDir: root, extraManifestPaths: () => [manifestPath] }),
      readHostConfig: () => draft,
      runClawCommand: run,
      mutateConfig: mutateConfig as never,
      canWriteBindAllowlist: async () => false,
      ledger: openLedger(path.join(root, "ledger.sqlite")),
      logger: { info: () => {} },
    }),
  };
  const added = () => calls.filter((c) => (c[0] === "agents" && c[1] === "add") || (c[0] === "templates" && c[1] === "add" && !c.includes("--dry-run")));
  return { deps, calls, added, mutateConfig };
}

describe("squad-up: plan", () => {
  it("lists each member's source, how it is created and its state, and changes nothing", async () => {
    const { deps, added, mutateConfig } = await setup();
    const result = await runPanelAction(deps, "squad-up", {});
    expect(result).toEqual({
      ok: true,
      plan: {
        readiness: {
          columns: ["Role", "Model", "Isolation", "Memory", "Tool policy", "Delegation"],
          rows: [
            expect.objectContaining({ id: "member-one", cells: expect.arrayContaining([expect.objectContaining({ planned: "member-two" })]) }),
            expect.objectContaining({ id: "member-two", cells: expect.arrayContaining([expect.objectContaining({ planned: "None" })]) }),
          ],
        },
        members: [
          { id: "member-one", tier: "coordinator", source: "agent", how: "agents add", state: "missing" },
          { id: "member-two", tier: "specialist", source: "agent", how: "agents add", state: "missing" },
        ],
      },
    });
    expect(added()).toEqual([]);
    expect(mutateConfig).not.toHaveBeenCalled();
  });

  it("carries the host's template-risk warnings when a member is a template member", async () => {
    const { deps, added } = await setup({ template: true });
    const result = await runPanelAction(deps, "squad-up", { confirm: false });
    expect(result).toMatchObject({
      ok: true,
      plan: {
        members: [expect.anything(), { id: "member-two", source: "template", how: "templates add @pub/builder", state: "missing" }],
        templateRisk: { warnings: [expect.stringContaining(RISK)] },
      },
    });
    expect(added()).toEqual([]);
  });
});

describe("squad-up: local Template folder", () => {
  it("plans with a review warning for a local folder, even when the dry run shows none", async () => {
    const { deps } = await setup({ template: true, local: true });
    const result = await runPanelAction(deps, "squad-up", { confirm: false });
    expect(result).toMatchObject({ ok: true, plan: { templateRisk: { warnings: [expect.stringContaining("local Template folder"), expect.stringContaining(RISK)] } } });
  });

  it("refuses a confirm without the acknowledgement and starts once it is given", async () => {
    const { deps, added } = await setup({ template: true, local: true });
    const refused = await runPanelAction(deps, "squad-up", { confirm: true });
    expect(refused).toMatchObject({ ok: false, errors: [expect.stringContaining("local Template folder")] });
    expect(added().filter((c) => c[0] === "templates")).toEqual([]);
    const started = await runPanelAction(deps, "squad-up", { confirm: true, acknowledgeTemplateRisk: true });
    expect(started).toMatchObject({ ok: true });
    expect(added().filter((c) => c[0] === "templates")).toHaveLength(1);
  });
});

describe("squad-up: confirm", () => {
  it("runs the CLI's up and returns its result document, then reads as installed", async () => {
    const { deps, added, mutateConfig } = await setup();
    const result = await runPanelAction(deps, "squad-up", { confirm: true });
    expect(result).toMatchObject({
      ok: true,
      installed: ["member-one", "member-two"],
      attached: [],
      skipped: [],
      installedComplete: true,
      served: true,
    });
    expect(added().map((c) => c[2])).toEqual(["member-one", "member-two"]);
    expect(mutateConfig).toHaveBeenCalled();
    const again = await runPanelAction(deps, "squad-up", {});
    expect(again).toMatchObject({ plan: { members: [{ state: "installed" }, { state: "installed" }] } });
  });

  it("refuses a template member's host warnings until the operator acknowledges, installing nothing", async () => {
    const { deps, added } = await setup({ template: true });
    const refused = await runPanelAction(deps, "squad-up", { confirm: true });
    expect(refused).toMatchObject({ ok: false, errors: [expect.stringContaining(RISK)] });
    expect(added()).toEqual([]);

    const done = await runPanelAction(deps, "squad-up", { confirm: true, acknowledgeTemplateRisk: true });
    expect(done).toMatchObject({ ok: true, installed: ["member-one", "member-two"], installedComplete: true });
    expect(added().find((c) => c[0] === "templates")).toEqual(
      expect.arrayContaining(["--agent-id", "member-two", "--acknowledge-clawhub-risk"]),
    );
  });

  it("is refused while a gateway run is in flight, with the same line the other config writes return", async () => {
    const { deps, added, mutateConfig } = await setup({ busy: true });
    const result = await runPanelAction(deps, "squad-up", { confirm: true });
    expect(result).toEqual({
      ok: false,
      errors: ["gateway has work in flight (runs=2); nothing written — try again when it is idle"],
    });
    expect(added()).toEqual([]);
    expect(mutateConfig).not.toHaveBeenCalled();
    await expect(runPanelAction(deps, "squad-up", {})).resolves.toMatchObject({ ok: true });
  });
});
