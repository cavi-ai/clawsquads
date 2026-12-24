import { describe, expect, it } from "vitest";

import { skillChangeView } from "../../../src/control-ui/data/views/skill-change-view.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import type { GatewayRpcCaller } from "../../../src/runners/gateway-rpc.js";

function manifest(): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "crew",
    sharedDir: "/srv/crew/shared",
    privateRoot: "/srv/crew/private",
    coordinator: { id: "lead" },
    specialists: [{ id: "scout", domain: "research" }],
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

type Change = { id: string; agentId: string; skillName: string; action: string; actor: string; summary: string; createdAtMs: number; versionId?: string };

/** A host whose Skill Workshop holds these changes and these copies of SKILL.md, by version id; "" is the live skill. */
function host(changes: Change[], copies: Record<string, string>) {
  const calls: Array<[string, Record<string, unknown> | undefined]> = [];
  const callGateway = (async (method: string, params?: Record<string, unknown>) => {
    calls.push([method, params]);
    if (method === "skills.workshop.changes") return { changes: changes.filter((change) => change.agentId === params?.agentId) };
    if (method === "skills.workshop.read") {
      const copy = copies[String(params?.versionId ?? "")];
      if (copy === undefined) throw new Error(`Skill "${String(params?.name)}" has no version "${String(params?.versionId)}".`);
      return { name: params?.name, filePath: "SKILL.md", content: copy, files: ["SKILL.md"] };
    }
    throw new Error(`unexpected ${method}`);
  }) as GatewayRpcCaller;
  return { callGateway, calls };
}

const change = (id: string, action: string, createdAtMs: number, over: Partial<Change> = {}): Change => ({
  id,
  agentId: "scout",
  skillName: "triage",
  action,
  actor: "agent",
  summary: `why ${id}`,
  createdAtMs,
  ...over,
});

describe("what the host recorded for a member's skill", () => {
  const changes = [
    change("c1", "create", 1_000),
    change("c2", "patch", 2_000, { versionId: "v-before-c2" }),
    change("other", "patch", 2_500, { skillName: "notes", versionId: "v-notes" }),
    change("c3", "patch", 3_000, { versionId: "v-before-c3", actor: "review" }),
    change("lead-1", "patch", 9_000, { agentId: "lead", versionId: "v-lead" }),
  ];
  const copies = { "v-before-c2": "one\n", "v-before-c3": "one\ntwo\n", "": "one\ntwo\nthree\n" };

  it("lists that skill's changes for that member only, newest first, with why and who", async () => {
    const { callGateway, calls } = host(changes, copies);
    expect(await skillChangeView(callGateway, manifest(), "scout", "triage", null)).toEqual({
      ok: true,
      member: "scout",
      skill: "triage",
      changes: [
        { id: "c3", action: "patch", actor: "review", summary: "why c3", at: 3_000, versionId: "v-before-c3", undo: "restore" },
        { id: "c2", action: "patch", actor: "agent", summary: "why c2", at: 2_000, versionId: "v-before-c2", undo: "restore" },
        { id: "c1", action: "create", actor: "agent", summary: "why c1", at: 1_000, undo: "archive" },
      ],
    });
    expect(calls).toEqual([["skills.workshop.changes", { agentId: "scout", limit: 500 }]]);
  });

  it("shows the newest change as the lines from the copy saved before it to the live skill", async () => {
    const { callGateway } = host(changes, copies);
    const view = await skillChangeView(callGateway, manifest(), "scout", "triage", "c3");
    expect(view).toMatchObject({ ok: true, change: "c3" });
    const diff = (view as { diff: string[] }).diff;
    expect(diff).toContain("+three");
    expect(diff).not.toContain("+two");
    expect(view).not.toHaveProperty("note");
  });

  it("shows an earlier change as the lines up to the copy saved before the next one", async () => {
    const { callGateway } = host(changes, copies);
    const diff = ((await skillChangeView(callGateway, manifest(), "scout", "triage", "c2")) as { diff: string[] }).diff;
    expect(diff).toContain("+two");
    expect(diff).not.toContain("+three");
  });

  it("shows the change that created a skill as every line added", async () => {
    const { callGateway } = host(changes, copies);
    const diff = ((await skillChangeView(callGateway, manifest(), "scout", "triage", "c1")) as { diff: string[] }).diff;
    expect(diff).toContain("+one");
    expect(diff.some((line) => line.startsWith("-") && !line.startsWith("---"))).toBe(false);
  });

  it("says so when the host no longer keeps the copy from before a change", async () => {
    const { callGateway } = host(changes, { "": "one\ntwo\nthree\n" });
    expect(await skillChangeView(callGateway, manifest(), "scout", "triage", "c3")).toEqual({
      ok: true,
      member: "scout",
      skill: "triage",
      change: "c3",
      diff: [],
      note: "The host keeps no copy of this skill from before this change, so its lines cannot be shown.",
    });
  });

  it("says an archive archived the skill, and reads no copy for it", async () => {
    const { callGateway, calls } = host([...changes, change("c4", "archive", 4_000, { versionId: "v-before-c4" })], copies);
    const view = await skillChangeView(callGateway, manifest(), "scout", "triage", "c4");
    expect(view).toMatchObject({ ok: true, change: "c4", diff: [], note: expect.stringContaining("archived the skill") });
    expect(calls.map(([method]) => method)).toEqual(["skills.workshop.changes"]);
  });

  it("says so when SKILL.md reads the same on both sides of a change", async () => {
    const { callGateway } = host([change("f1", "write_file", 5_000, { versionId: "v-same" })], { "v-same": "one\n", "": "one\n" });
    expect(await skillChangeView(callGateway, manifest(), "scout", "triage", "f1")).toMatchObject({
      ok: true,
      diff: [],
      note: expect.stringContaining("reads the same before and after"),
    });
  });

  it("refuses an agent outside the squad, a change the host does not list, and a feed the host cannot read", async () => {
    const { callGateway, calls } = host(changes, copies);
    expect(await skillChangeView(callGateway, manifest(), "stranger", "triage", null)).toEqual({ ok: false, errors: ["stranger is not a member of squad crew"] });
    expect(calls).toEqual([]);
    expect(await skillChangeView(callGateway, manifest(), "scout", "triage", "lead-1")).toEqual({ ok: false, errors: ["The host no longer lists that change to triage."] });
    const down = (async () => { throw new Error("gateway closed"); }) as GatewayRpcCaller;
    expect(await skillChangeView(down, manifest(), "scout", "triage", null)).toEqual({ ok: false, errors: ["The host could not list the changes to triage: gateway closed"] });
  });
});
