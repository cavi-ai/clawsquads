import { describe, expect, it } from "vitest";

import {
  applyLibraryChanges,
  formatLibraryPlan,
  libraryStatus,
  libraryStoreKey,
  planLibrary,
  planSwapsPlugin,
  type HostLibraryConfig,
} from "../../src/library/knowledge-setup.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";

function manifestFor(id: string, specialists: string[] = ["builder"]) {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id,
    name: "Garden Crew",
    sharedDir: "/tmp/shared",
    privateRoot: "/tmp/private",
    coordinator: { id: "lead" },
    specialists: specialists.map((member) => ({ id: member })),
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed));
  return parsed.manifest;
}

const KEY_RULE = /^[a-z][a-z0-9-]{0,47}$/;

describe("libraryStoreKey", () => {
  it("is squad-<id> for a short id", () => {
    expect(libraryStoreKey("garden")).toBe("squad-garden");
  });

  it("shortens a long id deterministically to a valid key", () => {
    const long = "a".repeat(48);
    const key = libraryStoreKey(long);
    expect(key).toMatch(KEY_RULE);
    expect(key).toBe(libraryStoreKey(long));
    expect(libraryStoreKey(`${"a".repeat(47)}b`)).not.toBe(key);
  });
});

describe("planLibrary team mode", () => {
  it("uses the squad id when the generated label would exceed the Knowledge limit", () => {
    const manifest = { ...manifestFor("garden"), name: "a".repeat(120) };
    const plan = planLibrary({ manifest, hostConfig: {}, mode: "team" });
    expect(plan.changes.at(-1)?.after).toMatchObject({ label: "garden library" });
    expect(plan.refusals).toEqual([]);
  });

  it("flags digit-leading member ids only for a shared Knowledge store", () => {
    const input = { manifest: manifestFor("garden", ["2nd-reader"]), hostConfig: {} };
    const team = planLibrary({ ...input, mode: "team" });
    expect(team.refusals).toEqual([expect.objectContaining({ message: expect.stringContaining("2nd-reader") })]);
    expect(planLibrary({ ...input, mode: "own" }).refusals).toEqual([]);
  });

  it("counts existing members once and refuses to exceed the 100-agent store limit", () => {
    const agents = Array.from({ length: 99 }, (_, i) => "member-" + i);
    const stores = { "squad-garden": { agents } };
    const hostConfig = { plugins: { entries: { knowledge: { config: { stores } } } } };
    const plan = planLibrary({ manifest: manifestFor("garden"), hostConfig, mode: "team" });
    expect(plan.refusals[0]?.message).toContain("100");
    const fits = planLibrary({ manifest: manifestFor("garden", ["member-0"]), hostConfig, mode: "team" });
    expect(fits.refusals).toEqual([]);
    expect(agents).toHaveLength(99);
  });

  it("enables Knowledge, selects the memory slot and creates one store with every member", () => {
    const plan = planLibrary({ manifest: manifestFor("garden"), hostConfig: {}, mode: "team" });
    expect(plan.refusals).toEqual([]);
    expect(plan.storeKey).toBe("squad-garden");
    expect(plan.changes).toEqual([
      { path: "plugins.entries.knowledge.enabled", before: undefined, after: true },
      { path: "plugins.slots.memory", before: undefined, after: "knowledge" },
      {
        path: "plugins.entries.knowledge.config.stores.squad-garden",
        before: undefined,
        after: { label: "Garden Crew library", agents: ["lead", "builder"] },
      },
    ]);
    expect(planSwapsPlugin(plan)).toBe(true);
  });

  it("changes only the store when Knowledge is already on", () => {
    const host: HostLibraryConfig = {
      plugins: { slots: { memory: "knowledge" }, entries: { knowledge: { enabled: true } } },
    };
    const plan = planLibrary({ manifest: manifestFor("garden"), hostConfig: host, mode: "team" });
    expect(plan.changes.map((change) => change.path)).toEqual(["plugins.entries.knowledge.config.stores.squad-garden"]);
    expect(planSwapsPlugin(plan)).toBe(false);
  });

  it("plans nothing when the host already matches", () => {
    const host: HostLibraryConfig = {
      plugins: {
        slots: { memory: "knowledge" },
        entries: {
          knowledge: {
            enabled: true,
            config: { stores: { "squad-garden": { label: "Garden Crew library", agents: ["lead", "builder"] } } },
          },
        },
      },
    };
    expect(planLibrary({ manifest: manifestFor("garden"), hostConfig: host, mode: "team" }).changes).toEqual([]);
  });

  it("names the store and member when a member is already in another store", () => {
    const host: HostLibraryConfig = {
      plugins: { entries: { knowledge: { config: { stores: { research: { agents: ["builder", "other"] } } } } } },
    };
    const plan = planLibrary({ manifest: manifestFor("garden"), hostConfig: host, mode: "team" });
    expect(plan.refusals).toEqual([
      expect.objectContaining({
        code: "member-in-other-store",
        message: expect.stringContaining("member builder is already listed in store research"),
      }),
    ]);
  });

  it("refuses to replace another memory provider unless switchMemory is given", () => {
    const host: HostLibraryConfig = { plugins: { slots: { memory: "memory-core" } } };
    const refused = planLibrary({ manifest: manifestFor("garden"), hostConfig: host, mode: "team" });
    expect(refused.refusals).toEqual([
      expect.objectContaining({ code: "memory-slot-taken", message: expect.stringContaining("memory-core") }),
    ]);
    expect(refused.changes.some((change) => change.path === "plugins.slots.memory")).toBe(false);

    const switched = planLibrary({ manifest: manifestFor("garden"), hostConfig: host, mode: "team", switchMemory: true });
    expect(switched.refusals).toEqual([]);
    expect(switched.changes).toContainEqual({ path: "plugins.slots.memory", before: "memory-core", after: "knowledge" });
  });

  it("never removes another store or its members when applied", () => {
    const host: HostLibraryConfig = {
      plugins: {
        entries: {
          knowledge: {
            config: { stores: { research: { label: "Research", agents: ["other"] }, "squad-garden": { agents: ["stray"] } } },
          },
        },
      },
    };
    const plan = planLibrary({ manifest: manifestFor("garden"), hostConfig: host, mode: "team" });
    const draft = structuredClone(host) as Record<string, unknown>;
    applyLibraryChanges(draft, plan.changes);
    const stores = (draft as HostLibraryConfig).plugins!.entries!.knowledge!.config!.stores!;
    expect(stores.research).toEqual({ label: "Research", agents: ["other"] });
    expect(stores["squad-garden"]!.agents).toEqual(["stray", "lead", "builder"]);
  });
});

describe("planLibrary own mode", () => {
  it("creates no store and leaves every member isolated", () => {
    const plan = planLibrary({ manifest: manifestFor("garden"), hostConfig: {}, mode: "own" });
    expect(plan.storeKey).toBeUndefined();
    expect(plan.changes.map((change) => change.path)).toEqual([
      "plugins.entries.knowledge.enabled",
      "plugins.slots.memory",
    ]);
  });

  it("refuses a member that sits in a named store, since it would not be isolated", () => {
    const host: HostLibraryConfig = {
      plugins: { entries: { knowledge: { config: { stores: { research: { agents: ["lead"] } } } } } },
    };
    const plan = planLibrary({ manifest: manifestFor("garden"), hostConfig: host, mode: "own" });
    expect(plan.refusals[0]?.message).toContain("member lead is listed in store research");
  });

  it("formats own-mode plans with standing-agent and ephemerals-excluded copy", () => {
    const plan = planLibrary({ manifest: manifestFor("garden"), hostConfig: {}, mode: "own" });
    expect(formatLibraryPlan(plan)[0]).toBe(
      "library for garden: each standing agent keeps its own isolated store (lead, builder; ephemerals excluded)",
    );
  });
});

describe("libraryStatus", () => {
  it("reports enablement, the store and the members it is missing", () => {
    const host: HostLibraryConfig = {
      plugins: {
        slots: { memory: "knowledge" },
        entries: { knowledge: { config: { stores: { "squad-garden": { agents: ["lead"] } } } } },
      },
    };
    expect(libraryStatus(manifestFor("garden"), host)).toEqual({
      squadId: "garden",
      knowledgeEnabled: true,
      memorySlot: "knowledge",
      storeKey: "squad-garden",
      storePresent: true,
      storeMembers: ["lead"],
      missingMembers: ["builder"],
    });
    expect(libraryStatus(manifestFor("garden"), {}).knowledgeEnabled).toBe(false);
  });
});
