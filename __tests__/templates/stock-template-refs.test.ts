// "stock:<id>" Template refs: the listing, the resolution, and a stock member through the manifest,
// the plan and the real `up` path with a scripted host CLI.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { buildSquadPlan } from "../../src/squad/lifecycle/squad-plan.js";
import { createSquadUpOps } from "../../src/squad/lifecycle/squad-up-exec.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";
import { listStockTemplates, resolveStockTemplate } from "../../src/templates/stock-templates.js";

const TEMPLATES_DIR = path.resolve(__dirname, "..", "..", "templates");
const ok = (stdout: string): ClawCommandResult => ({ code: 0, stdout, stderr: "" });
const fail = (stdout: string, stderr = ""): ClawCommandResult => ({ code: 1, stdout, stderr });

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) await fs.rm(roots.pop()!, { recursive: true, force: true });
});

describe("listStockTemplates", () => {
  it("lists every package under templates/ with the name, emoji, description and tools its CLAW.md declares", async () => {
    const listed = listStockTemplates();
    expect(listed.map((template) => template.ref)).toEqual([
      "stock:builder",
      "stock:coordinator",
      "stock:librarian",
      "stock:researcher",
      "stock:reviewer",
    ]);
    const claw = await fs.readFile(path.join(TEMPLATES_DIR, "builder", "CLAW.md"), "utf8");
    const agent = (JSON.parse(/^---\n([\s\S]*?)\n---\n/.exec(claw)![1]!) as { agent: { description: string; tools?: { allow?: string[] } } }).agent;
    expect(listed.find((template) => template.id === "builder")).toEqual({
      ref: "stock:builder",
      id: "builder",
      name: "Brick",
      emoji: "🧱",
      role: "builder",
      description: agent.description,
      tools: agent.tools?.allow ?? [],
    });
  });
});

describe("resolveStockTemplate", () => {
  it("resolves a known id to the package directory", async () => {
    const resolved = resolveStockTemplate("stock:reviewer");
    expect(resolved).toEqual({ ok: true, dir: path.join(TEMPLATES_DIR, "reviewer") });
    await expect(fs.stat(path.join(TEMPLATES_DIR, "reviewer", "package.json"))).resolves.toBeTruthy();
  });

  it("refuses an unknown id and lists the valid ones", () => {
    const resolved = resolveStockTemplate("stock:nope");
    expect(resolved.ok).toBe(false);
    if (!resolved.ok) {
      for (const ref of ["stock:builder", "stock:coordinator", "stock:librarian", "stock:researcher", "stock:reviewer"]) {
        expect(resolved.errors[0]).toContain(ref);
      }
    }
  });
});

function manifestWith(template: string, root = "/srv/squads/alpha") {
  return parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: `${root}/shared`,
    privateRoot: `${root}/private`,
    coordinator: { id: "alpha-lead", role: "coordinator", source: "template", template: "stock:coordinator" },
    specialists: [{ id: "alpha-brick", role: "builder", domain: "delivery", source: "template", template }],
  });
}

describe("a stock Template member in the manifest", () => {
  it("is a manifest error naming the valid ids when the stock id is unknown", () => {
    const result = manifestWith("stock:nope");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.join("\n")).toContain("specialists.0.template");
      expect(result.errors.join("\n")).toContain("stock:builder");
    }
  });

  it("plans as a template member whose source is the stock package directory", () => {
    const result = manifestWith("stock:builder");
    if (!result.ok) throw new Error(result.errors.join("; "));
    const plan = buildSquadPlan(result.manifest, { manifestDir: "/srv/squads/alpha" });
    const templates = plan.actions.filter((action) => action.kind === "template");
    expect(templates.map((action) => [action.agentId, action.source])).toEqual([
      ["alpha-lead", path.join(TEMPLATES_DIR, "coordinator")],
      ["alpha-brick", path.join(TEMPLATES_DIR, "builder")],
    ]);
  });
});

describe("a stock Template member through up", () => {
  async function setup() {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-stock-")));
    roots.push(root);
    const parsed = manifestWith("stock:builder", root);
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const manifest: SquadManifest = parsed.manifest;
    const manifestPath = path.join(root, "squad.json");
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    const roster = new Map<string, string>();
    const calls: string[][] = [];
    const draft = { agents: { entries: {} } };
    const run = vi.fn(async (args: string[]): Promise<ClawCommandResult> => {
      calls.push(args);
      const [a, b] = args;
      if (a === "agents" && b === "list") return ok(JSON.stringify([...roster].map(([id, workspace]) => ({ id, workspace }))));
      if (a === "templates" && b === "add") {
        if (args.includes("--dry-run")) return ok("{}");
        const id = args[args.indexOf("--agent-id") + 1]!;
        const workspace = path.join(root, "template-workspaces", id);
        await fs.mkdir(workspace, { recursive: true });
        roster.set(id, workspace);
        return ok(JSON.stringify({ agentId: id }));
      }
      if (a === "config" && b === "get") return ok(JSON.stringify(draft.agents.entries));
      return fail("", `unhandled ${args.join(" ")}`);
    });
    const ops = createSquadUpOps({
      registry: createSquadRegistry({ squadsDir: root, extraManifestPaths: () => [manifestPath] }),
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
    return { ops, manifest, manifestPath, calls };
  }

  it("shows the stock directory in the plan and runs templates add with it for every stock member", async () => {
    const { ops, manifest, manifestPath, calls } = await setup();
    const plan = await ops.plan(manifestPath, manifest);
    expect(plan.members).toEqual([
      { id: "alpha-lead", tier: "coordinator", source: "template", how: `templates add ${path.join(TEMPLATES_DIR, "coordinator")}`, state: "missing" },
      { id: "alpha-brick", tier: "specialist", source: "template", how: `templates add ${path.join(TEMPLATES_DIR, "builder")}`, state: "missing" },
    ]);

    const { result } = await ops.run(manifestPath, manifest, { acknowledgeTemplateRisk: true });
    expect(result.installed).toEqual(["alpha-lead", "alpha-brick"]);
    const adds = calls.filter((call) => call[0] === "templates" && call[1] === "add" && !call.includes("--dry-run"));
    expect(adds.map((call) => [call[2], call[call.indexOf("--agent-id") + 1], call.at(-1)])).toEqual([
      [path.join(TEMPLATES_DIR, "coordinator"), "alpha-lead", "--json"],
      [path.join(TEMPLATES_DIR, "builder"), "alpha-brick", "--json"],
    ]);
  });
});
