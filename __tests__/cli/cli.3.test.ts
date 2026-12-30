import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { type LedgerRun } from "../../src/ledger/store.js";
import type { SquadManifest } from "../../src/manifest/squad-manifest.js";
import { buildCli, roots, tempRoot, writeManifest, tempLedger, mkLedgerRun, mkLedgerStamp } from "../helpers/cli-fixtures.js";

afterEach(async () => {
  process.exitCode = undefined;
  while (roots.length) {
    const root = roots.pop();
    if (root) {
      await fs.rm(root, { recursive: true, force: true });
    }
  }
});

describe("clawsquads ledger backfill", () => {
  it("fills in cost for runs the ledger has tokens for but no cost, via `sessions.usage`", async () => {
    const root = await tempRoot();
    const ledger = await tempLedger(root);
    ledger.recordRun(mkLedgerRun({ cardId: "c1", boardId: "squad-alpha", sessionKey: "sess-1", tokens: 500, missingCost: true, cost: null }));
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValue({
      code: 0,
      stdout: JSON.stringify({ sessions: [{ usage: { totalCost: 1.5, missingCostEntries: 0 } }] }),
      stderr: "",
    });
    const cli = buildCli({}, { ledger, runClawCommand: run });
    await cli.run("clawsquads ledger backfill", { json: true });

    expect(JSON.parse(cli.stdout[0]!)).toEqual({ backfilled: 1, errors: [] });
    expect(ledger.getRun("c1")).toMatchObject({ tokens: 500, cost: 1.5, missingCost: false });
    ledger.close();
  });

  it("leaves a run with cost already recorded untouched, and collects a per-run error without stopping the batch", async () => {
    const root = await tempRoot();
    const ledger = await tempLedger(root);
    ledger.recordRun(mkLedgerRun({ cardId: "has-cost", sessionKey: "sess-ok", missingCost: false, cost: 2 }));
    ledger.recordRun(mkLedgerRun({ cardId: "no-cost", sessionKey: "sess-bad", tokens: 9, missingCost: true, cost: null }));
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValue({
      code: 1,
      stdout: "",
      stderr: JSON.stringify({ error: { message: "no such session" } }),
    });
    const cli = buildCli({}, { ledger, runClawCommand: run });
    await cli.run("clawsquads ledger backfill", { json: true });

    expect(JSON.parse(cli.stdout[0]!)).toEqual({ backfilled: 0, errors: ["no-cost: no such session"] });
    expect(process.exitCode).toBe(1);
    expect(run).toHaveBeenCalledTimes(1); // only the missing-cost run spawned a call
    ledger.close();
  });

  it("--squad limits backfill to one board's runs", async () => {
    const root = await tempRoot();
    const ledger = await tempLedger(root);
    ledger.recordRun(mkLedgerRun({ cardId: "in-squad", boardId: "squad-alpha", sessionKey: "s1", missingCost: true, cost: null }));
    ledger.recordRun(mkLedgerRun({ cardId: "other-squad", boardId: "squad-beta", sessionKey: "s2", missingCost: true, cost: null }));
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValue({
      code: 0,
      stdout: JSON.stringify({ sessions: [{ usage: { totalCost: 1, missingCostEntries: 0 } }] }),
      stderr: "",
    });
    const cli = buildCli({}, { ledger, runClawCommand: run });
    await cli.run("clawsquads ledger backfill", { squad: "squad-alpha", json: true });

    expect(JSON.parse(cli.stdout[0]!)).toEqual({ backfilled: 1, errors: [] });
    expect(ledger.getRun("in-squad")).toMatchObject({ cost: 1 });
    expect(ledger.getRun("other-squad")).toMatchObject({ cost: null });
    ledger.close();
  });
});

describe("clawsquads ledger compare", () => {
  function threeRuns(stampId: string, tokens: number): LedgerRun[] {
    return [0, 1, 2].map((i) => mkLedgerRun({ cardId: `${stampId}-${i}`, stampId, tokens }));
  }

  it("compares a member's two latest stamps and reports a verdict", async () => {
    const root = await tempRoot();
    const ledger = await tempLedger(root);
    const before = ledger.recordStamp(mkLedgerStamp({ at: 1_000 }));
    const after = ledger.recordStamp(
      mkLedgerStamp({ at: 2_000, skills: [{ name: "s1", sha256: "y" }] }),
    );
    for (const run of threeRuns(before.id, 100)) ledger.recordRun(run);
    for (const run of threeRuns(after.id, 50)) ledger.recordRun(run);

    const cli = buildCli({}, { ledger });
    await cli.run("clawsquads ledger compare", { member: "member-one", json: true });
    const parsed = JSON.parse(cli.stdout[0]!) as { comparison: { verdict: string } };
    expect(parsed.comparison.verdict).toBe("better");
    ledger.close();
  });

  it("names the squad's version and manifest revision on each side", async () => {
    const root = await tempRoot();
    const ledger = await tempLedger(root);
    const before = ledger.recordStamp(mkLedgerStamp({ at: 1_000, squad: { version: "0.1.0", digest: "a".repeat(64), rev: 2 } }));
    const after = ledger.recordStamp(mkLedgerStamp({ at: 2_000, squad: { version: "0.2.0", digest: "b".repeat(64), rev: 3 } }));
    for (const run of threeRuns(before.id, 100)) ledger.recordRun(run);
    for (const run of threeRuns(after.id, 50)) ledger.recordRun(run);

    const cli = buildCli({}, { ledger });
    await cli.run("clawsquads ledger compare", { member: "member-one" });
    expect(cli.logged.at(-1)).toBe(`member-one: ${before.id.slice(0, 8)} (version 0.1.0, revision 2) -> ${after.id.slice(0, 8)} (version 0.2.0, revision 3): better`);
    await cli.run("clawsquads ledger compare", { member: "member-one", json: true });
    expect((JSON.parse(cli.stdout[0]!) as { after: { squad?: unknown } }).after.squad).toEqual({ version: "0.2.0", digest: "b".repeat(64), rev: 3 });
    ledger.close();
  });

  it("refuses to compare with fewer than two stamps", async () => {
    const root = await tempRoot();
    const ledger = await tempLedger(root);
    ledger.recordStamp(mkLedgerStamp());
    const cli = buildCli({}, { ledger });
    await expect(cli.run("clawsquads ledger compare", { member: "member-one" })).rejects.toThrow(
      /at least two stamps/,
    );
    ledger.close();
  });
});

describe("clawsquads profile-mcp and profile export/import", () => {
  it("profiles a tool list file with profile-mcp", async () => {
    const root = await tempRoot();
    const file = path.join(root, "tools.json");
    const tools = Array.from({ length: 28 }, (_, i) => `daw__track_op_${i}`);
    await fs.writeFile(file, JSON.stringify({ tools }), "utf8");
    const cli = buildCli();
    await cli.run("clawsquads profile-mcp", { file, maxPerProfile: "15", maxProfiles: "2", json: true });
    const parsed = JSON.parse(cli.stdout[0]!) as { summary: { totalTools: number; profileCount: number } };
    expect(parsed.summary.totalTools).toBe(28);
    expect(parsed.summary.profileCount).toBe(2);
  });

  it("accepts MCP tools/list object JSON and merges ephemerals into manifest with --write", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root);
    const file = path.join(root, "mcp-list.json");
    await fs.writeFile(
      file,
      JSON.stringify({
        jsonrpc: "2.0",
        result: { tools: [{ name: "audio__gain_set" }, { name: "audio__pan_set" }, { name: "video__cut_clip" }] },
      }),
      "utf8",
    );
    const cli = buildCli();
    await cli.run("clawsquads profile-mcp", { file, manifest: manifestPath, write: true, maxPerProfile: "10", json: true });
    const out = JSON.parse(cli.stdout[0]!) as { written: boolean; added: string[]; summary: { totalTools: number } };
    expect(out.written).toBe(true);
    expect(out.summary.totalTools).toBe(3);
    expect(out.added.length).toBeGreaterThan(0);
    const updated = JSON.parse(await fs.readFile(manifestPath, "utf8")) as SquadManifest;
    const profile = updated.ephemerals.find((e) => e.id === out.added[0])!;
    profile.tools = { ...profile.tools, deny: ["exec"] };
    profile.model = "acme/review";
    profile.openshellPolicy = { landlock: "hard_requirement" };
    await fs.writeFile(manifestPath, JSON.stringify(updated), "utf8");

    await cli.run("clawsquads profile-mcp", { file, manifest: manifestPath, write: true, maxPerProfile: "10", json: true });
    const saved = JSON.parse(await fs.readFile(manifestPath, "utf8")) as SquadManifest;
    expect(saved.ephemerals.find((entry) => entry.id === profile.id)).toMatchObject({
      model: "acme/review",
      tools: { allow: profile.tools.allow, deny: ["exec"] },
      openshellPolicy: { landlock: "hard_requirement" },
    });
  });

  it("resolves preset handoffs under the selected directory for init --backend off", async () => {
    const root = await tempRoot();
    const manifest = path.join(root, "starter.json");
    const shared = path.join(root, "team files");
    await buildCli().run("clawsquads init", {
      id: "demo", preset: "starter-squad", backend: "off", shared, manifest, json: true,
    });
    const saved = JSON.parse(await fs.readFile(manifest, "utf8"));
    expect(saved.sandbox).toEqual({ enabled: false });
    const [plan, research] = saved.workflows[0].steps;
    expect(plan.outputs).toEqual([path.join(shared, "starter", "plan.md")]);
    expect(research.inputs).toEqual(plan.outputs);
  });

  it("supports init --backend openshell --openshell-presets github,npm", async () => {
    const root = await tempRoot();
    const manifestPath = path.join(root, "os-squad.json");
    const cli = buildCli();
    await cli.run("clawsquads init", {
      id: "os-team",
      preset: "marketing-growth",
      shared: path.join(root, "shared"),
      private: path.join(root, "private"),
      manifest: manifestPath,
      backend: "openshell",
      openshellPresets: "github,npm",
      json: true,
    });
    const written = JSON.parse(await fs.readFile(manifestPath, "utf8")) as {
      sandbox: { enabled: boolean; backend: string; openshellPolicy: { presets: string[] } };
    };
    expect(written.sandbox).toMatchObject({
      enabled: true,
      backend: "openshell",
      openshellPolicy: { presets: ["github", "npm"] },
    });
  });

  it("exports a squad bundle and imports a portable profile with --write", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root);
    const exportPath = path.join(root, "bundle.json");
    const cli = buildCli();
    await cli.run("clawsquads profile export", { manifest: manifestPath, out: exportPath, json: true });
    const bundle = JSON.parse(await fs.readFile(exportPath, "utf8")) as { version: number; squadId: string; profiles: unknown[] };
    expect(bundle.version).toBe(1);
    expect(bundle.squadId).toBe("squad-alpha");
    expect(bundle.profiles).toHaveLength(2);

    const profileFile = path.join(root, "mixer.json");
    await fs.writeFile(
      profileFile,
      JSON.stringify({
        version: 1,
        id: "mixer",
        brief: "Mix audio stems",
        providers: { daw: { set_gain: {} } },
        hostTools: ["Read"],
      }),
      "utf8",
    );
    const cli2 = buildCli();
    await cli2.run("clawsquads profile import", {
      file: profileFile,
      manifest: manifestPath,
      tier: "ephemeral",
      write: true,
      json: true,
    });
    const updated = JSON.parse(await fs.readFile(manifestPath, "utf8")) as { ephemerals: Array<{ id: string; tools: { allow: string[] } }> };
    expect(updated.ephemerals).toHaveLength(1);
    expect(updated.ephemerals[0]).toMatchObject({
      id: "mixer",
      tools: { allow: ["Read", "mcp__daw__set_gain"] },
    });
  });

  it("imports the ephemeral name without replacing its emoji", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root, {
      ephemerals: [{ id: "scout", purpose: "Check changes", identity: { emoji: "🔍" } }],
    });
    const file = path.join(root, "scout.json");
    await fs.writeFile(file, JSON.stringify({ version: 1, id: "scout", identity: { name: "Sky" }, role: "Reviewer" }));
    await buildCli().run("clawsquads profile import", { file, manifest: manifestPath, tier: "ephemeral", write: true });
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8")) as SquadManifest;
    expect(manifest.ephemerals[0]?.identity).toEqual({ name: "Sky", emoji: "🔍" });
    expect(manifest.ephemerals[0]?.role).toBe("Reviewer");
  });

  it("imports a selected bundle profile while keeping the existing member's template and restrictions", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root);
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    const member = manifest.specialists[0];
    Object.assign(member, {
      source: "template", template: "stock:builder", tools: { allow: ["read"], deny: ["exec"] },
    });
    await fs.writeFile(manifestPath, JSON.stringify(manifest));
    const bundlePath = path.join(root, "profiles.json");
    const cli = buildCli();
    await cli.run("clawsquads profile export", { manifest: manifestPath, out: bundlePath });
    await cli.run("clawsquads profile import", {
      manifest: manifestPath, file: bundlePath, profileId: member.id, tier: "specialist", write: true,
    });
    const updated = JSON.parse(await fs.readFile(manifestPath, "utf8"));
    expect(updated.specialists[0]).toMatchObject(member);
  });

  it("clawsquads voice recover restores recorded TTS without external voice config", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root);
    const ledgerPath = path.join(root, "state", "ledger.sqlite");
    const statePath = path.join(root, "state", "voice-setups.json");
    const applied = { auto: "off", provider: "openai", providers: { openai: { voiceId: "alloy" } } };
    let liveTts: Record<string, unknown> | undefined = structuredClone(applied);
    await fs.mkdir(path.dirname(statePath), { recursive: true });
    await fs.writeFile(
      statePath,
      JSON.stringify({ "default:member-one": { previous: null, applied, state: "configured" } }),
      "utf8",
    );
    const cli = buildCli(
      { manifestPath, ledgerPath },
      {
        runClawCommand: async (args) => {
          if (args[0] === "config" && args[1] === "get") {
            return { code: 0, stderr: "", stdout: JSON.stringify({ tts: liveTts }) };
          }
          return { code: 1, stdout: "", stderr: "unexpected" };
        },
        mutateConfig: async ({ mutate }) => {
          const draft: Record<string, unknown> = {
            agents: { entries: { "member-one": { tts: structuredClone(liveTts) } } },
          };
          mutate(draft);
          const entry = ((draft.agents as Record<string, unknown>).entries as Record<string, Record<string, unknown>>)["member-one"]!;
          liveTts = entry.tts as Record<string, unknown> | undefined;
          return {} as never;
        },
      },
    );
    await cli.run("clawsquads voice recover", { member: "member-one", json: true });
    expect(liveTts).toBeUndefined();
    const out = JSON.parse(cli.stdout[0]!) as { configuration: string; canRestore: boolean };
    expect(out.configuration).toBe("not_configured");
    expect(out.canRestore).toBe(false);
  });

  it("clawsquads openshell-policy --write --lint writes policies and reports lint results", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root);
    const cli = buildCli({ manifestPath });
    await cli.run("clawsquads openshell-policy", {
      manifest: manifestPath,
      write: true,
      lint: true,
      json: true,
    });
    const out = JSON.parse(cli.stdout[0]!) as {
      written?: { dir: string; mergedPath: string; files: string[] };
      lint?: Array<{ memberId: string; ok: boolean; skipped?: boolean }>;
    };
    expect(out.written?.files.length).toBeGreaterThanOrEqual(2);
    expect(await fs.readFile(out.written!.mergedPath, "utf8")).toContain("version: 1");
    expect(out.lint?.every((r) => r.ok || r.skipped === true)).toBe(true);
  });
});
