import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { PANEL_PATH, registerControlUiPanel } from "../../src/control-ui/register.js";
import { openLedger } from "../../src/ledger/store.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { createStaticRegistry } from "../helpers/static-registry.js";

type Route = { path: string; handler: (req: unknown, res: unknown) => Promise<unknown> };

function manifest(): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/srv/squads/alpha/shared",
    privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "member-one" },
    specialists: [{ id: "member-two", domain: "delivery" }],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

const FEED = {
  changes: [
    { id: "h2", agentId: "member-two", skillName: "triage", action: "patch", actor: "agent", summary: "tightened the steps", versionId: "v1", createdAtMs: 2_000 },
    { id: "h1", agentId: "member-two", skillName: "triage", action: "create", actor: "agent", summary: "first cut", createdAtMs: 1_000 },
  ],
};

function harness(ledger = openLedger(":memory:")) {
  const run: ClawCommandRunner = async (args) => {
    if (args[0] === "gateway" && args[1] === "call" && args[2] === "skills.workshop.changes") return { code: 0, stdout: JSON.stringify(FEED), stderr: "" };
    if (args[0] === "gateway" && args[1] === "call" && args[2] === "skills.workshop.read") {
      const params = JSON.parse(args[args.indexOf("--params") + 1]!) as { versionId?: string };
      return { code: 0, stdout: JSON.stringify({ name: "triage", filePath: "SKILL.md", content: params.versionId === "v1" ? "one\n" : "one\ntwo\n", files: ["SKILL.md"] }), stderr: "" };
    }
    if (args[0] === "workboard" && args[1] === "list") return { code: 0, stdout: JSON.stringify({ cards: [] }), stderr: "" };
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
  const dir = mkdtempSync(path.join(os.tmpdir(), "panel-skill-changes-"));
  registerControlUiPanel(api, {
    registry: createStaticRegistry([{ id: "squad-alpha", path: "/srv/squads/squad-alpha/squad.json", manifest: manifest() }]),
    run,
    ledger,
    lastSquadPath: path.join(dir, "panel-last-squad.json"),
    workflowProposalsDir: path.join(dir, "workflow-proposals"),
    workshopDir: path.join(dir, "workshop"),
    prewarm: false,
  });
  const get = routes.find((route) => route.path === PANEL_PATH)!;
  return async (query: string) => {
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
    await get.handler({ url: PANEL_PATH + query, method: "GET", headers: {} }, io);
    return { status: res.statusCode, body: JSON.parse(res.body) as Record<string, any> };
  };
}

describe("the Skill changes block's reads", () => {
  it("?skillChanges=1 lists a member's changes to one skill, and with a change id the lines it changed", async () => {
    const read = harness();
    const listed = await read("?skillChanges=1&squad=squad-alpha&member=member-two&skill=triage");
    expect(listed.status).toBe(200);
    expect(listed.body.changes.map((change: { id: string; summary: string }) => [change.id, change.summary])).toEqual([["h2", "tightened the steps"], ["h1", "first cut"]]);
    const lines = await read("?skillChanges=1&squad=squad-alpha&member=member-two&skill=triage&change=h2");
    expect(lines.status).toBe(200);
    expect(lines.body).toMatchObject({ ok: true, member: "member-two", skill: "triage", change: "h2" });
    expect(lines.body.diff).toContain("+two");
  });

  it("answers 404 for an agent outside the squad", async () => {
    expect(await harness()("?skillChanges=1&squad=squad-alpha&member=stranger&skill=triage")).toEqual({
      status: 404,
      body: { ok: false, errors: ["stranger is not a member of squad squad-alpha"] },
    });
  });

  it("the snapshot carries where each recorded skill change came from", async () => {
    const ledger = openLedger(":memory:");
    ledger.recordSkillChange({ id: "r1", agentId: "member-two", skillName: "triage", action: "updated", source: "clawhub", occurredAt: "2026-12-01T00:00:00.000Z" });
    const page = await harness(ledger)("?snapshot=1&squad=squad-alpha");
    expect(page.body.skillChanges).toEqual([{ id: "r1", member: "member-two", skillName: "triage", action: "updated", source: "clawhub", updatedAt: "2026-12-01T00:00:00.000Z" }]);
  });
});
