import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { ClawCommandRunner } from "../../src/runners/claws-add-runner.js";
import { DIRECTOR_ORCHESTRATOR_TOOLS } from "../../src/profiles/director-profiles.js";
import { cliHarness } from "../helpers/cli-harness.js";

const roots: string[] = [];
async function tempRoot(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-doctor-")));
  roots.push(root);
  return root;
}
afterEach(async () => {
  while (roots.length) {
    const root = roots.pop();
    if (root) await fs.rm(root, { recursive: true, force: true });
  }
});

async function writeManifest(root: string, manifest: Record<string, unknown>): Promise<string> {
  const file = path.join(root, "squad.json");
  await fs.writeFile(file, JSON.stringify({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: path.join(root, "shared"),
    privateRoot: path.join(root, "private"),
    coordinator: {
      id: "atlas", role: "planner", identity: { emoji: "🧭" },
      tools: { allow: [...DIRECTOR_ORCHESTRATOR_TOOLS] },
    },
    specialists: [
      { id: "vale", role: "builder", domain: "delivery", identity: { emoji: "🔨" } },
      { id: "rue", role: "reviewer", domain: "review", identity: { emoji: "🔍" } },
    ],
    ephemerals: [{ id: "scout", purpose: "survey", model: "acme/one", identity: { emoji: "🛰️" }, tools: { allow: ["read"] }, runTimeoutSeconds: 120 }],
    ...manifest,
  }));
  return file;
}

const hostRunner = (agents: string[], models: string[]): ClawCommandRunner => async (args) => {
  if (args[0] === "agents") return { code: 0, stdout: JSON.stringify(agents.map((id) => ({ id }))), stderr: "" };
  if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: models.map((key) => ({ key, available: true })) }), stderr: "" };
  if (args[0] === "config" && args[1] === "get" && args[2] === "agents.entries") return { code: 0, stdout: "{}", stderr: "" };
  if (args[0] === "config" && args[1] === "get" && args[2] === "plugins.entries.clawsquads.hooks") return { code: 0, stdout: '{"allowConversationAccess":true}', stderr: "" };
  return { code: 1, stdout: "", stderr: `unexpected ${args.join(" ")}` };
};

/** Same roster/model responses as `hostRunner`, plus the two `--sync` calls: `workboard list
 * --board <id> --json` (cards, for cardAssignees) and `gateway call workboard.boards.list --json`
 * (board identity, for its name). Omit `workboardCode`/`boardsCode` for a normal 0 exit.
 * `boardExists: true` with no `boardName` reproduces the live shape a board carries the moment
 * `assign` creates its first card but its best-effort name upsert has not (yet, or ever)
 * succeeded — an entry with an `id` and no `name` key at all, not "no board" (F3).
 * `archivedCardAgentIds` are cards Workboard's `--json` output still includes (unlike its default
 * text output) after `metadata.archivedAt` marks them closed — board-sync must not count them (F9c). */
const syncHostRunner = (opts: {
  agents?: Array<string | { id: string; workspace?: string }>;
  models?: string[];
  cardAgentIds?: string[];
  archivedCardAgentIds?: string[];
  boardId?: string;
  boardName?: string;
  boardExists?: boolean;
  workboardCode?: number;
  boardsCode?: number;
}): ClawCommandRunner => async (args) => {
  if (args[0] === "agents") {
    const entries = (opts.agents ?? []).map((entry) => (typeof entry === "string" ? { id: entry } : entry));
    return { code: 0, stdout: JSON.stringify(entries), stderr: "" };
  }
  if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: (opts.models ?? []).map((key) => ({ key, available: true })) }), stderr: "" };
  if (args[0] === "config" && args[1] === "get" && args[2] === "agents.entries") return { code: 0, stdout: "{}", stderr: "" };
  if (args[0] === "config" && args[1] === "get" && args[2] === "plugins.entries.clawsquads.hooks") return { code: 0, stdout: "{}", stderr: "" };
  if (args[0] === "workboard" && args[1] === "list") {
    if (opts.workboardCode) return { code: opts.workboardCode, stdout: "", stderr: "workboard is disabled by default" };
    const cards = [
      ...(opts.cardAgentIds ?? []).map((agentId, i) => ({ id: `c${i}`, agentId, status: "todo" })),
      ...(opts.archivedCardAgentIds ?? []).map((agentId, i) => ({
        id: `a${i}`,
        agentId,
        status: "done",
        metadata: { archivedAt: 1784397597094 },
      })),
    ];
    return { code: 0, stdout: JSON.stringify({ cards }), stderr: "" };
  }
  if (args[0] === "gateway" && args[1] === "call" && args[2] === "workboard.boards.list") {
    if (opts.boardsCode) return { code: opts.boardsCode, stdout: "", stderr: "gateway down" };
    const id = opts.boardId ?? "squad-alpha";
    const boards =
      opts.boardName !== undefined ? [{ id, name: opts.boardName }] : opts.boardExists ? [{ id }] : [];
    return { code: 0, stdout: JSON.stringify({ boards }), stderr: "" };
  }
  return { code: 1, stdout: "", stderr: `unexpected ${args.join(" ")}` };
};

describe("clawsquads doctor", () => {
  it("passes a clean manifest: --json prints ok with an empty findings list", async () => {
    const root = await tempRoot();
    const squadsDir = path.join(root, "squads");
    const manifest = await writeManifest(root, {
      sharedDir: path.join(squadsDir, "squad-alpha", "shared"),
      privateRoot: path.join(squadsDir, "squad-alpha", "private"),
    });
    const out: unknown[] = [];
    // A resolved catalog: an empty one means unresolved and the doctor says so — its own test.
    const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: hostRunner([], ["acme/one"]) }, { squadsDir });
    await cli.run("clawsquads doctor", { manifest, json: true });
    expect(out).toEqual([{ ok: true, manifestPath: manifest, findings: [], build: expect.objectContaining({ version: expect.any(String), commit: expect.any(String) }) }]);
  });

  it("warns about overlapping tool wildcards without rejecting the manifest", async () => {
    const root = await tempRoot();
    const manifest = await writeManifest(root, {
      coordinator: {
        id: "atlas", role: "planner", identity: { emoji: "🧭" },
        tools: { allow: [...DIRECTOR_ORCHESTRATOR_TOOLS, "example-tools__*"], deny: ["mcp__example-tools__publish"] },
      },
      ephemerals: [
        { id: "scout", purpose: "Survey", model: "acme/one", tools: { allow: ["example-tools__read*"], deny: ["*__*item", "other-tools__*"] } },
        { id: "review", purpose: "Review", model: "acme/one", tools: { allow: ["example-tools__*lookup"], deny: ["example-tools__*publish"] } },
        { id: "check", purpose: "Check", model: "acme/one", tools: { allow: ["example-tools__publish"], deny: ["example-tools__publish"] } },
      ],
    });
    const out: unknown[] = [];
    const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: hostRunner([], ["acme/one"]) });
    await cli.run("clawsquads doctor", { manifest, json: true });
    const doc = out[0] as { ok: boolean; findings: { path: string; severity: string; code: string }[] };
    expect(doc.ok).toBe(true);
    expect(doc.findings.filter((finding) => finding.code === "tool-deny-overlaps-wildcard")).toEqual([
      expect.objectContaining({ path: "coordinator.tools.deny.0", severity: "warn", fix: expect.stringContaining("clawsquads profile-mcp") }),
      expect.objectContaining({ path: "ephemerals.0.tools.deny.0", severity: "warn" }),
    ]);
  });

  it("version --json prints the build stamp", async () => {
    const root = await tempRoot();
    const out: unknown[] = [];
    const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: hostRunner([], ["acme/one"]) }, { squadsDir: path.join(root, "squads") });
    await cli.run("clawsquads version", { json: true });
    expect(out).toEqual([expect.objectContaining({ name: expect.any(String), version: expect.any(String), commit: expect.any(String), dirty: expect.any(Boolean) })]);
  });

  it("wires the registry into the context: a manifest whose dirs live outside the home reports dirs-outside-home", async () => {
    const root = await tempRoot();
    const squadsDir = path.join(root, "squads");
    const manifest = await writeManifest(root, {});
    const out: unknown[] = [];
    const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: hostRunner([], []) }, { squadsDir });
    await cli.run("clawsquads doctor", { manifest, json: true });
    const doc = out[0] as { findings: { code: string }[] };
    expect(doc.findings.map((f) => f.code)).toEqual(expect.arrayContaining(["dirs-outside-home"]));
  });

  it("fails on a host id collision and an unknown model, printing the JSON first", async () => {
    const root = await tempRoot();
    const manifest = await writeManifest(root, { coordinator: { id: "atlas", role: "planner", model: "acme/none", identity: { emoji: "🧭" } } });
    const out: unknown[] = [];
    const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: hostRunner(["vale"], ["acme/one"]) });
    await expect(cli.run("clawsquads doctor", { manifest, json: true })).rejects.toThrow(/doctor: 2 error\(s\)/);
    const doc = out[0] as { ok: boolean; findings: { code: string }[] };
    expect(doc.ok).toBe(false);
    expect(doc.findings.map((f) => f.code)).toEqual(expect.arrayContaining(["id-collision", "model-unknown"]));
  });

  it("human mode logs one line per finding and exits clean on warnings only", async () => {
    const root = await tempRoot();
    const manifest = await writeManifest(root, { ephemerals: [] });
    const cli = cliHarness({ writeJson: () => {}, runClawCommand: hostRunner([], []) });
    await cli.run("clawsquads doctor", { manifest });
    expect(cli.logs.some((l) => l.startsWith("warn no-profile ephemerals: "))).toBe(true);
  });

  it("an unreachable host is one warning, not a failure", async () => {
    const root = await tempRoot();
    const manifest = await writeManifest(root, {});
    const out: unknown[] = [];
    const down: ClawCommandRunner = async () => ({ code: 1, stdout: "", stderr: "gateway down" });
    const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: down });
    await cli.run("clawsquads doctor", { manifest, json: true });
    const doc = out[0] as { ok: boolean; findings: { code: string }[] };
    expect(doc.ok).toBe(true);
    // One per host probe buildDoctorContext makes: agents list, models list, config get
    // agents.entries, config get plugins.entries.clawsquads.hooks.
    expect(doc.findings.filter((f) => f.code === "host-unreachable")).toHaveLength(4);
  });

  describe("--sync", () => {
    it("without --sync, makes no workboard or gateway call at all", async () => {
      const root = await tempRoot();
      const manifest = await writeManifest(root, {});
      const calls: string[][] = [];
      const runner: ClawCommandRunner = async (args) => {
        calls.push(args);
        if (args[0] === "agents") return { code: 0, stdout: JSON.stringify([]), stderr: "" };
        if (args[0] === "models") return { code: 0, stdout: JSON.stringify({ models: [] }), stderr: "" };
        if (args[0] === "config" && args[1] === "get" && args[2] === "agents.entries") return { code: 0, stdout: "{}", stderr: "" };
        if (args[0] === "config" && args[1] === "get" && args[2] === "plugins.entries.clawsquads.hooks") return { code: 0, stdout: "{}", stderr: "" };
        return { code: 1, stdout: "", stderr: `unexpected ${args.join(" ")}` };
      };
      const out: unknown[] = [];
      const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: runner });
      await cli.run("clawsquads doctor", { manifest, json: true });
      expect(calls.some((args) => args[0] === "workboard" || args[0] === "gateway")).toBe(false);
      expect(out).toHaveLength(1);
    });

    it("a board named for the squad with every card assignee a member: no board-sync finding", async () => {
      const root = await tempRoot();
      const manifest = await writeManifest(root, {});
      const runner = syncHostRunner({ agents: [{ id: "vale", workspace: path.join(root, "private", "vale") }], boardName: "squad-alpha", cardAgentIds: ["vale"] });
      const out: unknown[] = [];
      const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: runner });
      await cli.run("clawsquads doctor", { manifest, json: true, sync: true });
      const doc = out[0] as { findings: { code: string }[] };
      expect(doc.findings.filter((f) => f.code === "board-sync")).toEqual([]);
    });

    it("F5: no board ever created — board-sync stays silent, the same 'nothing to sync yet' treatment memory-sync already gets", async () => {
      const root = await tempRoot();
      const manifest = await writeManifest(root, {});
      const runner = syncHostRunner({});
      const out: unknown[] = [];
      const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: runner });
      await cli.run("clawsquads doctor", { manifest, json: true, sync: true });
      const doc = out[0] as { findings: { code: string }[] };
      expect(doc.findings.filter((f) => f.code === "board-sync")).toEqual([]);
    });

    it("F3: a board with a live card but no name yet (assign's best-effort naming has simply not landed) is not read as 'no board exists' — board-sync stays silent", async () => {
      const root = await tempRoot();
      const manifest = await writeManifest(root, {});
      const runner = syncHostRunner({ agents: [{ id: "vale", workspace: path.join(root, "private", "vale") }], boardExists: true, cardAgentIds: ["vale"] });
      const out: unknown[] = [];
      const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: runner });
      await cli.run("clawsquads doctor", { manifest, json: true, sync: true });
      const doc = out[0] as { findings: { code: string }[] };
      expect(doc.findings.filter((f) => f.code === "board-sync")).toEqual([]);
    });

    it("F3: an unnamed board's orphan card assignee is still reported by board-sync", async () => {
      const root = await tempRoot();
      const manifest = await writeManifest(root, {});
      const runner = syncHostRunner({ boardExists: true, cardAgentIds: ["ghost"] });
      const out: unknown[] = [];
      const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: runner });
      await cli.run("clawsquads doctor", { manifest, json: true, sync: true });
      const doc = out[0] as { findings: { code: string; message: string }[] };
      const found = doc.findings.filter((f) => f.code === "board-sync");
      expect(found).toHaveLength(1);
      expect(found[0]!.message).toMatch(/"ghost".*no longer a member/);
    });

    it("F9c: a card archived long ago is not read by board-sync, even when its assignee has since left the squad", async () => {
      const root = await tempRoot();
      const manifest = await writeManifest(root, {});
      const runner = syncHostRunner({ boardName: "squad-alpha", archivedCardAgentIds: ["ghost"] });
      const out: unknown[] = [];
      const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: runner });
      await cli.run("clawsquads doctor", { manifest, json: true, sync: true });
      const doc = out[0] as { findings: { code: string }[] };
      expect(doc.findings.filter((f) => f.code === "board-sync")).toEqual([]);
    });

    it("a card assigned to a non-member is reported by board-sync", async () => {
      const root = await tempRoot();
      const manifest = await writeManifest(root, {});
      const runner = syncHostRunner({ agents: [{ id: "vale", workspace: path.join(root, "private", "vale") }], boardName: "squad-alpha", cardAgentIds: ["vale", "ghost"] });
      const out: unknown[] = [];
      const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: runner });
      await cli.run("clawsquads doctor", { manifest, json: true, sync: true });
      const doc = out[0] as { findings: { code: string; message: string }[] };
      const found = doc.findings.filter((f) => f.code === "board-sync");
      expect(found).toHaveLength(1);
      expect(found[0]!.message).toMatch(/"ghost".*no longer a member/);
    });

    it("a live card whose member is missing from host agents is reported by board-sync", async () => {
      const root = await tempRoot();
      const manifest = await writeManifest(root, {});
      const runner = syncHostRunner({ agents: [], boardName: "squad-alpha", cardAgentIds: ["vale"] });
      const out: unknown[] = [];
      const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: runner });
      await cli.run("clawsquads doctor", { manifest, json: true, sync: true });
      const doc = out[0] as { findings: { code: string; message: string }[] };
      const found = doc.findings.filter((f) => f.code === "board-sync");
      expect(found).toHaveLength(1);
      expect(found[0]!.message).toMatch(/"vale".*no matching host agent/);
    });

    it("F4: no memory tree directory yet — memory-sync stays silent on the CLI path exactly as it already does on the tab (a brand-new squad has never written a fact)", async () => {
      const root = await tempRoot();
      const manifest = await writeManifest(root, {});
      const runner = syncHostRunner({ boardName: "squad-alpha" });
      const out: unknown[] = [];
      const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: runner });
      await cli.run("clawsquads doctor", { manifest, json: true, sync: true });
      const doc = out[0] as { findings: { code: string }[] };
      expect(doc.findings.filter((f) => f.code === "memory-sync")).toEqual([]);
    });

    it("a scope directory for a removed member is reported by memory-sync", async () => {
      const root = await tempRoot();
      const manifest = await writeManifest(root, {});
      await fs.mkdir(path.join(root, "private", ".memory", "members"), { recursive: true });
      await fs.writeFile(path.join(root, "private", ".memory", "members", "vale.md"), "# facts\n");
      await fs.writeFile(path.join(root, "private", ".memory", "members", "ghost.md"), "# facts\n");
      const runner = syncHostRunner({ boardName: "squad-alpha" });
      const out: unknown[] = [];
      const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: runner });
      await cli.run("clawsquads doctor", { manifest, json: true, sync: true });
      const doc = out[0] as { findings: { code: string; message: string }[] };
      const found = doc.findings.filter((f) => f.code === "memory-sync");
      expect(found).toHaveLength(1);
      expect(found[0]!.message).toMatch(/"ghost".*no longer a member/);
    });

    it("a CLI failure leaves board absent; the doctor still runs and returns its other findings", async () => {
      const root = await tempRoot();
      const manifest = await writeManifest(root, { ephemerals: [] });
      const runner = syncHostRunner({ workboardCode: 1 });
      const out: unknown[] = [];
      const cli = cliHarness({ writeJson: (v) => out.push(v), runClawCommand: runner });
      await cli.run("clawsquads doctor", { manifest, json: true, sync: true });
      const doc = out[0] as { ok: boolean; findings: { code: string }[] };
      expect(doc.findings.some((f) => f.code === "board-sync")).toBe(false);
      expect(doc.findings.map((f) => f.code)).toEqual(expect.arrayContaining(["no-profile"]));
    });
  });
});
