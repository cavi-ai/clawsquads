import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { applyLibraryChanges } from "../../src/library/knowledge-setup.js";
import { openLedger } from "../../src/ledger/store.js";
import { hostLibraryConfigFromConfig, LIBRARY_CARD_TITLE, pingMembers, readHostLibraryConfig, runLibrarySetup } from "../../src/library/library-run.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { hostFixture } from "../helpers/host-fixture.js";

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "library-setup-"));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

function manifest() {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "garden",
    name: "Garden Crew",
    sharedDir: path.join(dir, "shared"),
    privateRoot: path.join(dir, "private"),
    coordinator: { id: "lead" },
    specialists: [{ id: "builder" }],
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed));
  return parsed.manifest;
}

describe("runLibrarySetup", () => {
  it("reuses an existing guide but refuses a new one after the budget is spent", async () => {
    const host = hostFixture();
    const squad = manifest();
    const ledger = openLedger(path.join(dir, "ledger.sqlite"));
    try {
      const first = await pingMembers({ ...squad, specialists: [] }, host.run);
      expect(first.created).toHaveLength(1);
      const now = Date.now();
      ledger.recordAgentRun({ runId: "spent", member: "lead", squadId: squad.id, startedAt: now - 1000,
        endedAt: now, success: true, inputTokens: 100, outputTokens: 0, tokens: 100, calls: 1 });
      const result = await pingMembers({ ...squad, budget: { tokens: 100, period: "day" } }, host.run, {}, { ledger });
      expect(result.reused).toEqual(first.created);
      expect(result.failed).toEqual([{ member: "builder", error: expect.stringContaining("budget") }]);
      expect(host.cards).toHaveLength(1);
    } finally {
      ledger.close();
    }
  });

  it("refuses a missing board adapter before changing Knowledge or sending cards to another board", async () => {
    const host = hostFixture();
    const input = { manifest: { ...manifest(), board: { adapter: "missing" } }, mode: "team" as const, run: host.run, mutateConfig: host.mutateConfig };
    const result = await runLibrarySetup(input);
    expect(result.refusals).toMatchObject([{ message: expect.stringContaining("missing") }]);
    expect(host.config).toEqual({});
    expect(host.cards).toEqual([]);
    expect((await runLibrarySetup({ ...input, noPing: true })).refusals).toEqual([]);
  });

  it("uses the manifest's OpenShell board even without a host config", async () => {
    const host = hostFixture();
    const squad = manifest();
    squad.sandbox = { ...squad.sandbox, enabled: true, backend: "openshell" };
    const input = { manifest: squad, mode: "team" as const, run: host.run, mutateConfig: host.mutateConfig, boardStateDir: dir };
    expect((await runLibrarySetup(input)).cards?.created).toHaveLength(2);
    expect((await runLibrarySetup(input)).cards?.reused).toHaveLength(2);
    expect(host.cards).toEqual([]);
  });

  it.each(["status", "list", "create"])("finishes setup after a plugin notice before %s output", async stage => {
    const host = hostFixture();
    const run = async (args: string[]) => {
      const result = await host.run(args);
      const operation = args[0] === "workboard" ? "list" : args[2] === "workboard.cards.create" ? "create" : args[2];
      if (operation === stage) {
        const body = stage === "list" ? { cards: JSON.parse(result.stdout) } : JSON.parse(result.stdout);
        result.stdout = "[plugins] loaded {board}\n" + JSON.stringify(body, null, 2);
      }
      return result;
    };
    const input = { manifest: manifest(), mode: "team" as const, run, mutateConfig: host.mutateConfig };
    const setup = await runLibrarySetup(input);
    expect(setup.refusals).toEqual([]);
    expect(setup.cards?.failed).toEqual([]);
    expect(setup.cards?.created).toHaveLength(2);
    expect((await runLibrarySetup(input)).cards?.reused).toHaveLength(2);
    expect(host.cards).toHaveLength(2);
  });

  it.each(["lead", ["lead", 5], null, {}])("rejects malformed store membership %j on both host read paths", async agents => {
    const stores = { "squad-garden": { agents } };
    const host = hostFixture({ plugins: { entries: { knowledge: { config: { stores } } } } });
    const before = structuredClone(host.config);
    await expect(runLibrarySetup({
      manifest: manifest(), mode: "team", run: host.run, mutateConfig: host.mutateConfig,
    })).rejects.toThrow(/squad-garden\.agents/);
    expect(() => hostLibraryConfigFromConfig(host.config)).toThrow(/squad-garden\.agents/);
    expect(host.config).toEqual(before);
    expect(host.cards).toEqual([]);
  });

  it("does not mistake a memory provider for an empty slot after CLI notices", async () => {
    const host = hostFixture({ plugins: { slots: { memory: "other-memory" }, entries: { knowledge: { enabled: true } } } });
    const run = async (args: string[]) => {
      const result = await host.run(args);
      if (args[0] === "config") result.stdout = "[plugins] loaded\n" + result.stdout;
      return result;
    };
    expect(await readHostLibraryConfig(run)).toEqual(host.config);
    const result = await runLibrarySetup({ manifest: manifest(), mode: "own", run, mutateConfig: host.mutateConfig });
    expect(result.refusals[0]?.code).toBe("memory-slot-taken");
    expect(host.config).toMatchObject({ plugins: { slots: { memory: "other-memory" } } });
    expect(host.cards).toHaveLength(0);
  });

  it.each(["", "not JSON", "42"])("stops before a write on an unreadable memory slot (%j)", async stdout => {
    const host = hostFixture();
    await expect(runLibrarySetup({
      manifest: manifest(), mode: "team", mutateConfig: host.mutateConfig,
      run: async args => args[2] === "plugins.slots.memory" ? { code: 0, stdout, stderr: "" } : host.run(args),
    })).rejects.toThrow(/plugins.slots.memory/);
    expect(host.config).toEqual({});
    expect(host.cards).toHaveLength(0);
  });

  it("does not overwrite a provider changed between the status check and config mutation", async () => {
    const host = hostFixture({ plugins: { slots: { memory: "old-provider" } } });
    const result = await runLibrarySetup({
      manifest: manifest(), mode: "team", switchMemory: true, run: host.run,
      mutateConfig: async params => {
        host.config.plugins = { slots: { memory: "new-provider" } };
        return host.mutateConfig(params);
      },
    });
    expect(result.refusals[0]?.code).toBe("config-changed");
    expect(host.config).toEqual({ plugins: { slots: { memory: "new-provider" } } });
    expect(host.cards).toHaveLength(0);
    await expect(fs.stat(path.join(dir, "shared", "LIBRARY.md"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("finishes the guide and cards without requesting a plugin swap when config already matches", async () => {
    const host = hostFixture({ plugins: { slots: { memory: "knowledge" }, entries: { knowledge: { enabled: true } } } });
    const result = await runLibrarySetup({
      manifest: manifest(), mode: "own", run: host.run, mutateConfig: host.mutateConfig,
      liveSwapRefusal: async () => "other work in progress",
    });
    expect(result.refusals).toEqual([]);
    expect(result.applied).toEqual([]);
    expect(result.file?.state).toBe("written");
    expect(host.cards).toHaveLength(2);
  });

  it("applies the plan, writes LIBRARY.md and creates one card per member", async () => {
    const host = hostFixture();
    const squad = { ...manifest(), sandbox: { enabled: true, backend: "docker" as const } };
    const sandbox = { mode: "all", backend: "docker", docker: { binds: [`${squad.sharedDir}:/squad:rw`] } };
    const hostConfig = { agents: { entries: { lead: { sandbox }, builder: {} } } };
    const result = await runLibrarySetup({ manifest: squad, hostConfig, mode: "team", run: host.run, mutateConfig: host.mutateConfig });

    expect(result.refusals).toEqual([]);
    expect(host.config).toMatchObject({
      plugins: {
        slots: { memory: "knowledge" },
        entries: { knowledge: { enabled: true, config: { stores: { "squad-garden": { agents: ["lead", "builder"] } } } } },
      },
    });
    expect(result.file?.state).toBe("written");
    const guide = await fs.readFile(path.join(dir, "shared", "LIBRARY.md"), "utf8");
    expect(guide).toContain("knowledge_grep");
    expect(host.cards.map((card) => [card.agentId, card.title])).toEqual([
      ["lead", LIBRARY_CARD_TITLE],
      ["builder", LIBRARY_CARD_TITLE],
    ]);
    const notes = host.calls.filter(args => args[2] === "workboard.cards.create").map(args => JSON.parse(args[4]!).notes);
    expect(notes[0]).toContain("Read /squad/LIBRARY.md: how this squad searches, remembers and promotes facts in its library.");
    expect(notes[1]).toContain("shared folder named in your Squad context");
    expect(notes[1]).not.toContain("/squad/");
  });

  it("keeps an edited LIBRARY.md and creates no second card on a re-run", async () => {
    const host = hostFixture();
    const input = { manifest: manifest(), mode: "team" as const, run: host.run, mutateConfig: host.mutateConfig };
    await runLibrarySetup(input);
    const target = path.join(dir, "shared", "LIBRARY.md");
    await fs.writeFile(target, "our own rules\n");

    const second = await runLibrarySetup(input);
    expect(second.applied).toEqual([]);
    expect(second.file?.state).toBe("kept");
    expect(await fs.readFile(target, "utf8")).toBe("our own rules\n");
    expect(second.cards?.created).toEqual([]);
    expect(second.cards?.reused.map((card) => card.member)).toEqual(["lead", "builder"]);
    expect(host.cards).toHaveLength(2);
  });

  it("never sends members to read a directory called LIBRARY.md", async () => {
    const host = hostFixture();
    const target = path.join(dir, "shared", "LIBRARY.md");
    await fs.mkdir(target, { recursive: true });
    const result = await runLibrarySetup({ manifest: manifest(), mode: "team", run: host.run, mutateConfig: host.mutateConfig });
    expect(result.refusals[0]?.message).toContain("LIBRARY.md");
    expect(host.config).toEqual({});
    expect(host.cards).toHaveLength(0);
    expect((await fs.stat(target)).isDirectory()).toBe(true);
  });

  it.each(["symlink", "link"] as const)("rejects a guide that is a %s before changing memory", async kind => {
    const host = hostFixture();
    const target = path.join(dir, "shared", "LIBRARY.md");
    const other = path.join(dir, "other.md");
    await fs.mkdir(path.dirname(target));
    await fs.writeFile(other, "other file");
    await fs[kind](other, target);
    const result = await runLibrarySetup({ manifest: manifest(), mode: "team", run: host.run, mutateConfig: host.mutateConfig });
    expect(result.refusals[0]?.code).toBe("invalid-guide");
    expect(host.config).toEqual({});
    expect(host.cards).toHaveLength(0);
    expect(await fs.readFile(other, "utf8")).toBe("other file");
  });

  it("coalesces guide cards when two setup requests read the board before either has written", async () => {
    const host = hostFixture();
    const squad = manifest();
    const [first, second] = await Promise.all([pingMembers(squad, host.run), pingMembers(squad, host.run)]);
    expect(host.cards).toHaveLength(2);
    expect(first.created).toEqual(second.created);
    expect(first.created.map(card => card.member)).toEqual(["lead", "builder"]);
  });

  it("keeps retries distinct from completed or renamed guide cards", async () => {
    const host = hostFixture();
    const squad = manifest();
    await pingMembers(squad, host.run);
    host.cards[0]!.title = "Another task";
    host.cards[1]!.status = "done";
    await Promise.all([pingMembers(squad, host.run), pingMembers(squad, host.run)]);
    expect(host.cards).toHaveLength(4);
    expect(host.cards.slice(2).map(card => card.agentId)).toEqual(["lead", "builder"]);
  });

  it("asks again once the earlier card is done", async () => {
    const host = hostFixture();
    const input = { manifest: manifest(), mode: "team" as const, run: host.run, mutateConfig: host.mutateConfig };
    await runLibrarySetup(input);
    for (const card of host.cards) card.status = "done";
    const second = await runLibrarySetup(input);
    expect(second.cards?.created.map((card) => card.member)).toEqual(["lead", "builder"]);
  });

  it("replaces an archived card while keeping the other member's live card", async () => {
    const host = hostFixture();
    const input = { manifest: manifest(), mode: "team" as const, run: host.run, mutateConfig: host.mutateConfig };
    await runLibrarySetup(input);
    Object.assign(host.cards[0]!, { metadata: { ...host.cards[0]!.metadata, archivedAt: 1234 } });
    const retry = await runLibrarySetup(input);
    expect(retry.cards?.created).toEqual([{ member: "lead", cardId: "card-3" }]);
    expect(retry.cards?.reused).toEqual([{ member: "builder", cardId: "card-2" }]);
    expect(host.calls.filter(args => args[0] === "workboard").flat()).not.toContain("--include-archived");
  });

  it("does not duplicate guide cards when the board response is unreadable", async () => {
    const host = hostFixture();
    const input = { manifest: manifest(), mode: "team" as const, run: host.run, mutateConfig: host.mutateConfig };
    await runLibrarySetup(input);
    const retry = await runLibrarySetup({
      ...input,
      run: async args => args[0] === "workboard" ? { code: 0, stdout: '{"cards":null}', stderr: "" } : host.run(args),
    });
    expect(retry.cards?.failed.map(row => row.member)).toEqual(["lead", "builder"]);
    expect(host.cards).toHaveLength(2);
  });

  it("reports a matching card without an ID instead of claiming reuse or creating a duplicate", async () => {
    const host = hostFixture();
    host.cards.push({ id: "", agentId: "lead", title: LIBRARY_CARD_TITLE, status: "todo" });
    const result = await runLibrarySetup({ manifest: manifest(), mode: "team", run: host.run, mutateConfig: host.mutateConfig });
    expect(result.cards?.failed).toEqual([{ member: "lead", error: expect.stringContaining("without an ID") }]);
    expect(result.cards?.reused).toEqual([]);
    expect(result.cards?.created.map(card => card.member)).toEqual(["builder"]);
    expect(host.cards).toHaveLength(2);
  });

  it.each([{ enabled: false }, { enabled: true, backend: "openshell" }] as const)(
    "does not direct members to a missing Docker mount with sandbox %j", async sandbox => {
      const host = hostFixture();
      const squad = { ...manifest(), sandbox };
      const result = await runLibrarySetup({ manifest: squad, mode: "team", run: host.run, mutateConfig: host.mutateConfig });
      const guide = await fs.readFile(result.file!.path, "utf8");
      expect(guide).not.toContain("/squad/");
      expect(result.cards?.created).toHaveLength(2);
      for (const args of host.calls.filter(call => call[2] === "workboard.cards.create")) {
        const { notes } = JSON.parse(args[4]!);
        expect(notes).toContain("LIBRARY.md");
        expect(notes).not.toContain("/squad/");
        expect(notes).not.toContain(squad.sharedDir);
      }
    },
  );

  it("creates no cards with noPing", async () => {
    const host = hostFixture();
    const result = await runLibrarySetup({ manifest: manifest(), mode: "own", noPing: true, run: host.run, mutateConfig: host.mutateConfig });
    expect(result.cards).toBeUndefined();
    expect(host.cards).toEqual([]);
    expect(host.calls.some((args) => args[0] === "workboard" || args[2] === "workboard.cards.create")).toBe(false);
  });

  it("writes nothing when a member is in another store", async () => {
    const host = hostFixture({ plugins: { entries: { knowledge: { config: { stores: { research: { agents: ["builder"] } } } } } } });
    const before = structuredClone(host.config);
    const result = await runLibrarySetup({ manifest: manifest(), mode: "team", run: host.run, mutateConfig: host.mutateConfig });
    expect(result.refusals[0]?.code).toBe("member-in-other-store");
    expect(host.config).toEqual(before);
    await expect(fs.stat(path.join(dir, "shared", "LIBRARY.md"))).rejects.toThrow();
    expect(host.cards).toEqual([]);
  });

  it("refuses a plugin swap while the gateway has work in flight and writes nothing", async () => {
    const host = hostFixture({}, { rootRequests: 0, activeRuns: 2 });
    const result = await runLibrarySetup({ manifest: manifest(), mode: "team", run: host.run, mutateConfig: host.mutateConfig });
    expect(result.refusals).toEqual([
      expect.objectContaining({ code: "gateway-busy", message: expect.stringContaining("activeRuns=2") }),
    ]);
    expect(host.config).toEqual({});
    expect(host.cards).toEqual([]);
  });

  it("adds the store without a gateway check when Knowledge is already on", async () => {
    const host = hostFixture(
      { plugins: { slots: { memory: "knowledge" }, entries: { knowledge: { enabled: true } } } },
      { activeRuns: 2 },
    );
    const result = await runLibrarySetup({ manifest: manifest(), mode: "team", noPing: true, run: host.run, mutateConfig: host.mutateConfig });
    expect(result.refusals).toEqual([]);
    expect(result.applied.map((change) => change.path)).toEqual(["plugins.entries.knowledge.config.stores.squad-garden"]);
    expect(host.calls.some((args) => args[0] === "gateway")).toBe(false);
  });
});

describe("applyLibraryChanges", () => {
  it("creates missing parents and leaves siblings", () => {
    const draft: Record<string, unknown> = { plugins: { entries: { other: { enabled: true } } } };
    applyLibraryChanges(draft, [{ path: "plugins.entries.knowledge.enabled", before: undefined, after: true }]);
    expect(draft).toEqual({ plugins: { entries: { other: { enabled: true }, knowledge: { enabled: true } } } });
  });
});
