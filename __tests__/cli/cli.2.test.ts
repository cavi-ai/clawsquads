import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ClawCommandResult } from "../../src/runners/claws-add-runner.js";
import { type ClawsquadsCliDeps } from "../../src/cli.js";
import { openLedger, type Ledger } from "../../src/ledger/store.js";
import { manifestDigest } from "../../src/manifest/squad-history.js";
import { readSquadManifest } from "../../src/manifest/squad-manifest-file.js";
import { buildCli, roots, tempRoot, writeManifest, ok, tempLedger, mkLedgerRun, mkLedgerStamp } from "../helpers/cli-fixtures.js";

afterEach(async () => {
  while (roots.length) {
    const root = roots.pop();
    if (root) {
      await fs.rm(root, { recursive: true, force: true });
    }
  }
});

describe("clawsquads up", () => {
  /**
   * Dispatches on the real `up` call shape instead of a fixed call sequence, so the ledger sampler's
   * extra calls (best-effort, after a complete install) never break the test. `agentsList` may be a
   * single answer (repeated) or a sequence (status read #1, then the post-install verify).
   */
  function upRunner(opts: {
    agentsList: ClawCommandResult | ClawCommandResult[];
    add?: (memberId: string) => ClawCommandResult;
    configGet?: (memberId: string) => ClawCommandResult;
  }) {
    const agentsListSeq = Array.isArray(opts.agentsList) ? opts.agentsList : [opts.agentsList];
    let agentsListCalls = 0;
    return vi.fn(async (args: string[]): Promise<ClawCommandResult> => {
      if (args[0] === "agents" && args[1] === "list") {
        const i = Math.min(agentsListCalls, agentsListSeq.length - 1);
        agentsListCalls += 1;
        return agentsListSeq[i]!;
      }
      if (args[0] === "agents" && args[1] === "add") {
        return opts.add ? opts.add(args[2]!) : ok("{}");
      }
      if (args[0] === "agents" && args[1] === "set-identity") {
        return ok("{}");
      }
      if (args[0] === "config" && args[1] === "get") {
        const memberId = String(args[2]).replace("agents.entries.", "");
        return opts.configGet ? opts.configGet(memberId) : ok('{"id":"x"}');
      }
      // Ledger-sampler calls after a complete install: best-effort, never checked here.
      return fail("", `unhandled ${args.join(" ")}`);
    });
  }

  function upDeps(root: string, run: ClawCommandRunner, readBack = false): Promise<ClawsquadsCliDeps> {
    return tempLedger(root).then((ledger) => ({
      runClawCommand: run,
      ledger,
      mutateConfig: async (params) => {
        const draft = {};
        await params.mutate(draft, {} as never);
        return { persistedSourceConfig: readBack ? undefined : draft } as never;
      },
    }));
  }

  it("re-registers an orphaned member with agents add over its existing workspace, keeping its files", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root);
    await fs.mkdir(path.join(root, "private", "member-one"), { recursive: true });
    const orphan = path.join(root, "private", "member-two");
    await fs.mkdir(orphan, { recursive: true });
    await fs.writeFile(path.join(orphan, "SOUL.md"), "kept\n");
    // Read #1: only member-one is in the host roster, so member-two is orphaned. Read #2
    // (post-install verify): the adopt succeeded, so the host now has both.
    const run = upRunner({
      agentsList: [ok('[{"id":"member-one"}]'), ok('[{"id":"member-one"},{"id":"member-two"}]')],
      configGet: () => ok('{"id":"x"}'),
    });
    const cli = buildCli({}, await upDeps(root, run));
    await cli.run("clawsquads up", { manifest: manifestPath, json: true });

    const adds = run.mock.calls.filter((c) => c[0][0] === "agents" && c[0][1] === "add").map((c) => c[0]);
    expect(adds.map((args) => args[2])).toEqual(["member-two"]);
    expect(adds[0]).toEqual(expect.arrayContaining(["--workspace", orphan]));
    await expect(fs.readFile(path.join(orphan, "SOUL.md"), "utf8")).resolves.toBe("kept\n");
    expect((JSON.parse(cli.stdout[0]!) as { adopted: string[] }).adopted).toEqual(["member-two"]);
  });

  it("fails with the unwritten error when config get reports the host dropped a written member", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root);
    // Empty roster, no workspaces on disk: both members are fresh installs.
    const run = upRunner({
      agentsList: ok("[]"),
      configGet: () => ok('{"member-two":{}}'),
    });
    const cli = buildCli({}, await upDeps(root, run, true));
    await expect(cli.run("clawsquads up", { manifest: manifestPath, json: true })).rejects.toThrow(
      /the host's config writer dropped the entries/,
    );
  });

  it("prints an adopted human line for each re-added orphan", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root);
    await fs.mkdir(path.join(root, "private", "member-one"), { recursive: true });
    await fs.mkdir(path.join(root, "private", "member-two"), { recursive: true });
    const run = upRunner({
      // Read #1: empty roster (both workspaces present -> both orphaned). Read #2 (post-install
      // verify): the host now has both, so the run finishes with installedComplete.
      agentsList: [ok("[]"), ok('[{"id":"member-one"},{"id":"member-two"}]')],
      configGet: () => ok('{"id":"x"}'),
    });
    const cli = buildCli({}, await upDeps(root, run));
    await cli.run("clawsquads up", { manifest: manifestPath });
    expect(cli.output()).toContain("adopted member-one (workspace kept, agent re-registered)");
    expect(cli.output()).toContain("adopted member-two (workspace kept, agent re-registered)");
  });
  it("says the orphan check was skipped when agents list fails", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root);
    await fs.mkdir(path.join(root, "private", "member-one"), { recursive: true });
    await fs.mkdir(path.join(root, "private", "member-two"), { recursive: true });
    const run = upRunner({
      agentsList: fail("", "agents list exploded"),
      configGet: () => ok('{"id":"x"}'),
    });
    const cli = buildCli({}, await upDeps(root, run));
    await cli.run("clawsquads up", { manifest: manifestPath });
    expect(cli.output()).toContain("host roster unavailable (agents list exploded); orphan check skipped");
  });
  it("adds a template member with templates add from its source, resolved against the manifest", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root, {
      specialists: [{ id: "member-two", source: "template", template: "./templates/member-two" }],
    });
    await fs.mkdir(path.join(root, "private", "member-one"), { recursive: true });
    const hostPicked = path.join(root, "workspace-member-two");
    await fs.mkdir(hostPicked, { recursive: true });
    const run = upRunner({
      agentsList: [
        ok('[{"id":"member-one"}]'),
        ok(`[{"id":"member-one"},{"id":"member-two","workspace":${JSON.stringify(hostPicked)}}]`),
      ],
    });
    const templatesAdd = vi.fn(async (args: string[]) => (args[0] === "templates" ? ok('{"status":"complete","agentId":"member-two"}') : run(args)));
    const cli = buildCli({}, await upDeps(root, templatesAdd));
    await cli.run("clawsquads up", { manifest: manifestPath, json: true });
    expect(templatesAdd.mock.calls.filter((c) => c[0][0] === "templates").map((c) => c[0])).toEqual([
      ["templates", "add", path.join(root, "templates", "member-two"), "--agent-id", "member-two", "--json"],
    ]);
    expect(templatesAdd.mock.calls.some((c) => c[0][0] === "agents" && c[0][1] === "add")).toBe(false);
    const parsed = JSON.parse(cli.stdout[0]!) as { installed: string[]; installedComplete: boolean };
    expect(parsed.installed).toEqual(["member-two"]);
    expect(parsed.installedComplete).toBe(true);
  });

  it("attaches a host-source member already in the roster, alongside an already-installed agent member", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root, { specialists: [{ id: "member-two", source: "host" }] });
    await fs.mkdir(path.join(root, "private", "member-one"), { recursive: true });
    const hostWorkspace = path.join(root, "host-owned", "member-two");
    await fs.mkdir(hostWorkspace, { recursive: true });
    const run = upRunner({
      agentsList: ok(
        `[{"id":"member-one"},{"id":"member-two","workspace":${JSON.stringify(hostWorkspace)}}]`,
      ),
    });
    const cli = buildCli({}, await upDeps(root, run));
    await cli.run("clawsquads up", { manifest: manifestPath, json: true });
    const parsed = JSON.parse(cli.stdout[0]!) as {
      attached: string[];
      installed: string[];
      skipped: string[];
    };
    expect(parsed.attached).toEqual(["member-two"]);
    expect(parsed.skipped).toEqual(["member-one"]);
    expect(parsed.installed).toEqual([]);
    // Never created by the squad: no `agents add` call names it.
    expect(run.mock.calls.some((c) => c[0][0] === "agents" && c[0][1] === "add")).toBe(false);
  });

  it("fails up at a host-source member missing from the roster, naming it and never calling agents add", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root, { specialists: [{ id: "member-two", source: "host" }] });
    await fs.mkdir(path.join(root, "private", "member-one"), { recursive: true });
    const run = upRunner({ agentsList: ok('[{"id":"member-one"}]') });
    const cli = buildCli({}, await upDeps(root, run));
    await expect(cli.run("clawsquads up", { manifest: manifestPath, json: true })).rejects.toThrow(
      /up stopped at member-two: host agent "member-two" is not in the roster \(agents list\)/,
    );
    expect(run.mock.calls.some((c) => c[0][0] === "agents" && c[0][1] === "add")).toBe(false);
  });

  it("reports served:true when the manifest lives under squadsDir", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root);
    await fs.mkdir(path.join(root, "private", "member-one"), { recursive: true });
    await fs.mkdir(path.join(root, "private", "member-two"), { recursive: true });
    const run = upRunner({ agentsList: ok('[{"id":"member-one"},{"id":"member-two"}]') });
    const cli = buildCli({ squadsDir: root }, await upDeps(root, run));
    await cli.run("clawsquads up", { manifest: manifestPath, json: true });
    const parsed = JSON.parse(cli.stdout[0]!) as { served: boolean };
    expect(parsed.served).toBe(true);
  });

  it("reports served:false and prints the not-served note when the manifest is outside squadsDir and unnamed by config", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root);
    await fs.mkdir(path.join(root, "private", "member-one"), { recursive: true });
    await fs.mkdir(path.join(root, "private", "member-two"), { recursive: true });
    const run = upRunner({ agentsList: ok('[{"id":"member-one"},{"id":"member-two"}]') });
    const cli = buildCli({}, await upDeps(root, run));
    await cli.run("clawsquads up", { manifest: manifestPath, json: true });
    const parsed = JSON.parse(cli.stdout[0]!) as { served: boolean };
    expect(parsed.served).toBe(false);

    const cliHuman = buildCli({}, await upDeps(root, run));
    await cliHuman.run("clawsquads up", { manifest: manifestPath });
    expect(cliHuman.output()).toContain(
      "not served by the gateway: move it under",
    );
    expect(cliHuman.output()).toContain("plugins.entries.clawsquads.config.manifestPath");
  });

  it("reports served:true when the plugin config manifestPath names the outside manifest", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root);
    await fs.mkdir(path.join(root, "private", "member-one"), { recursive: true });
    await fs.mkdir(path.join(root, "private", "member-two"), { recursive: true });
    const run = upRunner({ agentsList: ok('[{"id":"member-one"},{"id":"member-two"}]') });
    const cli = buildCli({ manifestPath }, await upDeps(root, run));
    await cli.run("clawsquads up", { manifest: manifestPath, json: true });
    const parsed = JSON.parse(cli.stdout[0]!) as { served: boolean };
    expect(parsed.served).toBe(true);
  });
});

describe("clawsquads status", () => {
  it("reports members before anything is applied", async () => {
    const root = await tempRoot();
    const cli = buildCli();
    await cli.run("clawsquads status", { manifest: await writeManifest(root) });
    expect(cli.output()).toContain("member-one");
  });

  it("emits JSON on stdout when asked, and nothing on the logger", async () => {
    const root = await tempRoot();
    const cli = buildCli();
    await cli.run("clawsquads status", { manifest: await writeManifest(root), json: true });
    expect(cli.stdout).toHaveLength(1);
    expect(() => JSON.parse(cli.stdout[0]!)).not.toThrow();
    expect(cli.logged).toHaveLength(0);
  });

  it("checks the host roster: members carry agentState, and a present workspace with no host agent is orphaned", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root);
    await fs.mkdir(path.join(root, "private", "member-two"), { recursive: true });
    const run = vi
      .fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(ok('[{"id":"member-one"}]'));
    const cli = buildCli({}, { runClawCommand: run });
    await cli.run("clawsquads status", { manifest: manifestPath, json: true });
    expect(run).toHaveBeenCalledWith(["agents", "list", "--json"]);
    const parsed = JSON.parse(cli.stdout[0]!) as {
      members: Array<{ id: string; agentState: string }>;
      orphaned: string[];
    };
    expect(parsed.members.find((m) => m.id === "member-one")?.agentState).toBe("registered");
    expect(parsed.members.find((m) => m.id === "member-two")?.agentState).toBe("missing");
    expect(parsed.orphaned).toEqual(["member-two"]);
  });
});
const fail = (stdout: string, stderr = ""): ClawCommandResult => ({ code: 1, stdout, stderr });

describe("clawsquads assign", () => {
  it("refuses new CLI cards when the squad has reached its token limit", async () => {
    const root = await tempRoot();
    const ledger = await tempLedger(root);
    const now = Date.now();
    try {
      ledger.recordAgentRun({ runId: "spent", member: "member-one", squadId: "squad-alpha", startedAt: now - 1000,
        endedAt: now, success: true, inputTokens: 100, outputTokens: 0, tokens: 100, calls: 1 });
      const cli = buildCli({}, { ledger });
      await expect(cli.run("clawsquads assign", {
        manifest: await writeManifest(root, { budget: { tokens: 100, period: "day" } }),
        member: "member-two", task: "Review",
      })).rejects.toThrow(/over its budget/);
    } finally {
      ledger.close();
    }
  });

  it("reports board.upserted true alongside the created card", async () => {
    const root = await tempRoot();
    const run = vi
      .fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(ok('{"id":"card-1"}'))
      .mockResolvedValueOnce(ok('{"board":{"id":"squad-alpha","name":"squad-alpha"}}'));
    const cli = buildCli({}, { runClawCommand: run });
    await cli.run("clawsquads assign", {
      manifest: await writeManifest(root),
      member: "member-one",
      task: "triage inbox",
      json: true,
    });
    const parsed = JSON.parse(cli.stdout[0]!) as { cardId: string; board: { upserted: boolean } };
    expect(parsed.cardId).toBe("card-1");
    expect(parsed.board).toEqual({ upserted: true });
  });

  it("reports board.upserted false, with the reason, but does not fail the assign", async () => {
    const root = await tempRoot();
    const run = vi
      .fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(ok('{"id":"card-1"}'))
      .mockResolvedValueOnce(fail('{"message":"upsert unsupported"}'));
    const cli = buildCli({}, { runClawCommand: run });
    await cli.run("clawsquads assign", {
      manifest: await writeManifest(root),
      member: "member-one",
      task: "triage inbox",
      json: true,
    });
    const parsed = JSON.parse(cli.stdout[0]!) as { cardId: string; board: { upserted: boolean; reason?: string } };
    expect(parsed.cardId).toBe("card-1");
    expect(parsed.board).toEqual({ upserted: false, reason: "upsert unsupported" });
  });
});

describe("clawsquads identity set", () => {
  /** Simulates `up` having installed a member: its workspace exists on disk. */
  async function provisionMember(root: string, memberId: string): Promise<void> {
    await fs.mkdir(path.join(root, "private", memberId), { recursive: true });
  }

  it("rejects a member id the manifest does not know", async () => {
    const root = await tempRoot();
    const cli = buildCli();
    await expect(
      cli.run("clawsquads identity set", {
        manifest: await writeManifest(root),
        member: "nope",
        emoji: "🔥",
      }),
    ).rejects.toThrow(/not a member of squad/);
  });

  it("allows name and emoji on an ephemeral profile while refusing avatar and theme", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root, {
      ephemerals: [{ id: "method-man", purpose: "Frontend UI" }],
    });
    const cli = buildCli();
    await cli.run("clawsquads identity set", {
      manifest: manifestPath,
      member: "method-man",
      name: "Method Man",
      emoji: "🧐",
      json: true,
    });
    const updated = await readSquadManifest(manifestPath);
    expect(updated.ephemerals[0]?.identity).toEqual({ name: "Method Man", emoji: "🧐" });
    await expect(
      cli.run("clawsquads identity set", { manifest: manifestPath, member: "method-man", avatar: "https://example.com/a.png" }),
    ).rejects.toThrow(/ephemeral profiles accept only --name and --emoji/);
    await expect(
      cli.run("clawsquads identity set", { manifest: manifestPath, member: "method-man", theme: "dark" }),
    ).rejects.toThrow(/ephemeral profiles accept only --name and --emoji/);
  });

  it("writes the manifest only for an unprovisioned member, without shelling the host", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root);
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>();
    const cli = buildCli({}, { runClawCommand: run });
    await cli.run("clawsquads identity set", {
      manifest: manifestPath,
      member: "member-one",
      name: "Atlas",
      emoji: "🧭",
      json: true,
    });
    expect(run).not.toHaveBeenCalled();
    expect(JSON.parse(cli.stdout[0]!)).toEqual({ manifest: "written", host: "skipped: not provisioned" });
    const written = JSON.parse(await fs.readFile(manifestPath, "utf8")) as {
      coordinator: { identity?: { name?: string; emoji?: string } };
    };
    expect(written.coordinator.identity).toEqual({ name: "Atlas", emoji: "🧭" });
  });

  it("shells agents set-identity for a provisioned member and reports both writes", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root);
    await provisionMember(root, "member-one");
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>().mockResolvedValueOnce(ok("{}"));
    const cli = buildCli({}, { runClawCommand: run });
    await cli.run("clawsquads identity set", {
      manifest: manifestPath,
      member: "member-one",
      name: "Atlas",
      theme: "midnight",
      emoji: "🧭",
      avatar: "data:image/png;base64,aGVsbG8=",
      json: true,
    });
    expect(run).toHaveBeenCalledWith([
      "agents", "set-identity", "--agent", "member-one",
      "--name", "Atlas", "--theme", "midnight", "--emoji", "🧭",
      "--avatar", "data:image/png;base64,aGVsbG8=", "--json",
    ]);
    expect(JSON.parse(cli.stdout[0]!)).toEqual({ manifest: "written", host: "written" });
  });

  it("reports a host failure without losing the manifest write", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root);
    await provisionMember(root, "member-one");
    const run = vi
      .fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce(fail('{"message":"agent not found"}'));
    const cli = buildCli({}, { runClawCommand: run });
    await cli.run("clawsquads identity set", {
      manifest: manifestPath,
      member: "member-one",
      emoji: "🧭",
      json: true,
    });
    expect(JSON.parse(cli.stdout[0]!)).toEqual({ manifest: "written", host: "failed: agent not found" });
    const written = JSON.parse(await fs.readFile(manifestPath, "utf8")) as {
      coordinator: { identity?: { emoji?: string } };
    };
    expect(written.coordinator.identity?.emoji).toBe("🧭");
  });

  it("refuses a file-path avatar for a provisioned member before writing anything", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root);
    await provisionMember(root, "member-one");
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>();
    const cli = buildCli({}, { runClawCommand: run });
    await expect(
      cli.run("clawsquads identity set", {
        manifest: manifestPath,
        member: "member-one",
        avatar: "avatars/atlas.png",
      }),
    ).rejects.toThrow(/provisioned members take a data URI or URL/);
    expect(run).not.toHaveBeenCalled();
    const written = JSON.parse(await fs.readFile(manifestPath, "utf8")) as {
      coordinator: { identity?: unknown };
    };
    expect(written.coordinator.identity).toBeUndefined();
  });

  it("accepts a file-path avatar for an unprovisioned member", async () => {
    const root = await tempRoot();
    const manifestPath = await writeManifest(root);
    const cli = buildCli();
    await cli.run("clawsquads identity set", {
      manifest: manifestPath,
      member: "member-one",
      avatar: "avatars/atlas.png",
      json: true,
    });
    expect(JSON.parse(cli.stdout[0]!)).toEqual({ manifest: "written", host: "skipped: not provisioned" });
  });
});

async function brokenLedger(root: string): Promise<Ledger> {
  const file = path.join(root, "not-a-database.sqlite");
  await fs.writeFile(file, "garbage bytes, not a sqlite file");
  return openLedger(file, { logger: { error: () => {} } });
}

describe("clawsquads ledger: missing store", () => {
  it.each([
    ["clawsquads ledger report", {}],
    ["clawsquads ledger stamp", {}],
    ["clawsquads ledger export", { out: "/dev/null/x.jsonl" }],
    ["clawsquads ledger compare", { member: "member-one" }],
    ["clawsquads ledger backfill", {}],
  ])("%s prints ok:false and exits 1 without doing any work", async (command, opts) => {
    const root = await tempRoot();
    const ledger = await brokenLedger(root);
    const run = vi.fn<(args: string[]) => Promise<ClawCommandResult>>();
    const cli = buildCli({}, { ledger, runClawCommand: run });
    const previousExitCode = process.exitCode;
    try {
      await cli.run(command, { manifest: await writeManifest(root), json: true, ...opts });
      expect(JSON.parse(cli.stdout[0]!)).toMatchObject({ ok: false });
      expect(process.exitCode).toBe(1);
      expect(run).not.toHaveBeenCalled();
    } finally {
      process.exitCode = previousExitCode;
      ledger.close();
    }
  });
});

describe("clawsquads ledger report", () => {
  it("summarizes recorded runs per member as one JSON document", async () => {
    const root = await tempRoot();
    const ledger = await tempLedger(root);
    ledger.recordRun(mkLedgerRun({ cardId: "c1", completedAt: 1_100, tokens: 100, cost: 1, missingCost: false }));
    ledger.recordRun(mkLedgerRun({ cardId: "c2", completedAt: 1_200, tokens: 300, cost: 3, missingCost: false }));
    const cli = buildCli({}, { ledger });
    await cli.run("clawsquads ledger report", { json: true });
    const parsed = JSON.parse(cli.stdout[0]!) as { totals: { runs: number; tokens: number } };
    expect(parsed.totals).toEqual({ runs: 2, completed: 2, failed: 0, tokens: 400, cost: 4, missingCost: 0 });
    ledger.close();
  });

  it("--member limits the report to one member's runs", async () => {
    const root = await tempRoot();
    const ledger = await tempLedger(root);
    ledger.recordRun(mkLedgerRun({ cardId: "c1", member: "member-one" }));
    ledger.recordRun(mkLedgerRun({ cardId: "c2", member: "member-two" }));
    const cli = buildCli({}, { ledger });
    await cli.run("clawsquads ledger report", { member: "member-one", json: true });
    const parsed = JSON.parse(cli.stdout[0]!) as { members: Array<{ member: string }> };
    expect(parsed.members.map((m) => m.member)).toEqual(["member-one"]);
    ledger.close();
  });

  it("prints a human table, and nothing on stdout, without --json", async () => {
    const root = await tempRoot();
    const ledger = await tempLedger(root);
    ledger.recordRun(mkLedgerRun());
    const cli = buildCli({}, { ledger });
    await cli.run("clawsquads ledger report", {});
    expect(cli.stdout).toHaveLength(0);
    expect(cli.output()).toContain("member-one");
    ledger.close();
  });

  it("--squad limits the report to one board's runs", async () => {
    const root = await tempRoot();
    const ledger = await tempLedger(root);
    ledger.recordRun(mkLedgerRun({ cardId: "c1", boardId: "squad-alpha", tokens: 100 }));
    ledger.recordRun(mkLedgerRun({ cardId: "c2", boardId: "squad-beta", tokens: 300 }));
    const cli = buildCli({}, { ledger });
    await cli.run("clawsquads ledger report", { squad: "squad-alpha", json: true });
    const parsed = JSON.parse(cli.stdout[0]!) as { totals: { runs: number; tokens: number } };
    expect(parsed.totals.runs).toBe(1);
    expect(parsed.totals.tokens).toBe(100);
    ledger.close();
  });
});

describe("clawsquads ledger stamp", () => {
  it("stamps every standing member and reports the stamp ids", async () => {
    const root = await tempRoot();
    const ledger = await tempLedger(root);
    const run = vi
      .fn<(args: string[]) => Promise<ClawCommandResult>>()
      .mockResolvedValueOnce({ code: 0, stdout: '{"records":[]}', stderr: "" })
      .mockResolvedValueOnce({ code: 0, stdout: '{"skills":[]}', stderr: "" });
    const manifest = await writeManifest(root, { specialists: [] });
    const cli = buildCli({}, { ledger, runClawCommand: run });
    await cli.run("clawsquads ledger stamp", { manifest, json: true });

    const parsed = JSON.parse(cli.stdout[0]!) as { stamped: Record<string, string> };
    expect(Object.keys(parsed.stamped)).toEqual(["member-one"]);
    expect(ledger.latestStamp("member-one")?.id).toBe(parsed.stamped["member-one"]);
    expect(ledger.latestStamp("member-one")?.squad).toEqual({ version: "0.1.0", digest: manifestDigest(await fs.readFile(manifest, "utf8")), rev: 1 });
    ledger.close();
  });
});

describe("clawsquads ledger export", () => {
  it("writes one JSON line per run plus a trailing stamps line", async () => {
    const root = await tempRoot();
    const ledger = await tempLedger(root);
    ledger.recordRun(mkLedgerRun({ cardId: "c1" }));
    ledger.recordRun(mkLedgerRun({ cardId: "c2" }));
    ledger.recordStamp(mkLedgerStamp());
    const outPath = path.join(root, "export.jsonl");
    const cli = buildCli({}, { ledger });
    await cli.run("clawsquads ledger export", { out: outPath, json: true });

    expect(JSON.parse(cli.stdout[0]!)).toEqual({ out: outPath, runs: 2, stamps: 1 });
    const lines = (await fs.readFile(outPath, "utf8")).trim().split("\n");
    expect(lines).toHaveLength(3);
    expect(JSON.parse(lines[0]!)).toHaveProperty("cardId");
    expect(JSON.parse(lines[1]!)).toHaveProperty("cardId");
    expect(JSON.parse(lines[2]!)).toHaveProperty("stamps");
    ledger.close();
  });
});
