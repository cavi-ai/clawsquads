import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { PANEL_PATH, registerControlUiPanel } from "../../src/control-ui/register.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { createWorkflowProposalStore } from "../../src/workflow/workflow-proposals.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

type Route = { path: string; handler: (req: unknown, res: unknown) => Promise<unknown> };

function manifest(): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    name: "Alpha Squad",
    sharedDir: "/srv/squads/alpha/shared",
    privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "member-one" },
    specialists: [
      { id: "member-two", role: "builder" },
      { id: "member-three", role: "writer" },
    ],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

function harness(mode?: "propose" | "auto") {
  const calls: string[][] = [];
  const run: ClawCommandRunner = async (args) => {
    calls.push(args);
    if (args[0] === "skills") {
      return { code: 0, stdout: JSON.stringify({ skills: args[3] === "member-three" ? [{ name: "code-review", eligible: true, source: "openclaw-workspace", bundled: false }] : [] }), stderr: "" };
    }
    if (args[0] === "workboard" && args[1] === "list") {
      return {
        code: 0,
        stdout: JSON.stringify({
          cards: [1, 2, 3].flatMap((n) => [
            { id: `d-${n}`, title: "Draft summary", agentId: "member-three", status: "done", completedAt: n * 100 },
            { id: `p-${n}`, title: "Publish summary", agentId: "member-one", status: "done", parents: [`d-${n}`], completedAt: n * 100 + 10 },
          ]),
        }),
        stderr: "",
      };
    }
    if (args[0] === "agents") return { code: 0, stdout: "[]", stderr: "" };
    if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [] }), stderr: "" };
    if (args[0] === "config") return { code: 0, stdout: "{}", stderr: "" };
    return { code: 1, stdout: "", stderr: "unexpected" };
  };
  const routes: Route[] = [];
  const api = {
    registerHttpRoute: (route: Route) => routes.push(route),
    on: () => {},
    session: { controls: { registerControlUiDescriptor: () => {} } },
    logger: { info() {}, warn() {}, error() {}, debug() {} },
  } as unknown as OpenClawPluginApi;
  const dir = mkdtempSync(path.join(os.tmpdir(), "panel-workshop-"));
  const proposals = createWorkflowProposalStore(path.join(dir, "workflow-proposals"));
  registerControlUiPanel(api, {
    registry: createStaticRegistry([{ id: "squad-alpha", path: "/srv/squads/squad-alpha/squad.json", manifest: manifest() }]),
    run,
    ledger: openLedger(":memory:"),
    lastSquadPath: path.join(dir, "panel-last-squad.json"),
    workflowProposals: proposals,
    workshopDir: path.join(dir, "workshop"),
    ...(mode ? { workshopMode: mode } : {}),
    prewarm: false,
  });
  const get = routes.find((route) => route.path === PANEL_PATH)!;
  const read = async (query: string, headers: Record<string, string> = {}) => {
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
    await get.handler({ url: PANEL_PATH + query, method: "GET", headers }, io);
    return res;
  };
  return { read, calls, proposals };
}

const skillReads = (calls: string[][]): number => calls.filter((args) => args[0] === "skills").length;

describe("the Workshop view's read", () => {
  it("?workshop=1 answers with the squad's suggestions as markup and the mode", async () => {
    const { read } = harness();
    const res = await read("?workshop=1");
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body) as { ok: boolean; html: string; items: number; notes: string[] };
    expect(body.ok).toBe(true);
    expect(body.items).toBeGreaterThan(0);
    expect(body.notes).toEqual([]);
    expect(body.html).toMatch(/data-ws-draft="repeated-sequence:[0-9a-f]{12}"/);
    expect(body.html).not.toContain('data-ws-apply="repeated-sequence:');
    expect(body.html).toContain("Mode: propose.");
  });

  it("lists a pending workflow proposal before the suggestions", async () => {
    const { read, proposals } = harness("auto");
    await proposals.put("squad-alpha", { id: "notes-pass", steps: [{ id: "draft", title: "Draft the notes", runner: "member-three" }] } as never, "member-three");
    const { html } = JSON.parse((await read("?workshop=1")).body) as { html: string };
    const proposal = html.indexOf('data-ws-item="proposal:notes-pass"');
    expect(proposal).toBeGreaterThan(-1);
    expect(proposal).toBeLessThan(html.indexOf('data-ws-item="repeated-sequence:'));
    expect(html).toContain("proposed by member-three on ");
    expect(html).toContain("Mode: auto.");
  });

  it("refuses a cross-site read without the page's read token", async () => {
    const { read, calls } = harness();
    expect((await read("?workshop=1", { origin: "null" })).statusCode).toBe(401);
    expect(skillReads(calls)).toBe(0);
  });

  it("the page carries the Workshop view", async () => {
    const { read } = harness();
    const page = await read("");
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('<a href="#workflows">Workflows</a>');
    expect(page.body).toContain('id: "workshop", label: "Workshop"');
    expect(page.body).toContain('<section class="view" id="view-workshop" hidden></section>');
  });
});
