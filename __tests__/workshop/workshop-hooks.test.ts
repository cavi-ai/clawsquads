import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { OpenClawPluginApi, PluginHookSkillChangedEvent } from "../../api.js";
import { applySkillChanged, recordSkillChange, registerSkillWorkshopHooks } from "../../src/workshop/hooks.js";
import { openLedger, type Ledger } from "../../src/ledger/store.js";
import { listFirstClassMembers, parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";

const roots: string[] = [];
async function tempLedger(): Promise<Ledger> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-workshop-")));
  roots.push(dir);
  return openLedger(path.join(dir, "ledger.sqlite"));
}
afterEach(async () => {
  while (roots.length) {
    const dir = roots.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

function manifest(): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/srv/a/shared",
    privateRoot: "/srv/a/private",
    coordinator: { id: "atlas" },
    specialists: [{ id: "vale" }],
  });
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.manifest;
}

function changedEvent(overrides: Partial<PluginHookSkillChangedEvent> = {}): PluginHookSkillChangedEvent {
  return {
    action: "updated",
    source: "workshop",
    occurredAt: "2026-09-07T00:00:00.000Z",
    ...overrides,
  };
}

function artifact(name: string, contentSha256: string, treeSha256 = contentSha256) {
  return {
    name,
    skillKey: name,
    skillFile: `/skills/${name}/SKILL.md`,
    skillDir: `/skills/${name}`,
    source: "local",
    revision: { contentSha256, treeSha256 },
  };
}

const workspaceOwner = (dir: string) => (dir === "/srv/a/private/atlas" ? "atlas" : undefined);

describe("applySkillChanged", () => {
  it("restamps every standing member whose latest stamp lists the changed skill", async () => {
    const store = await tempLedger();
    store.recordStamp({ member: "atlas", at: 1, skills: [{ name: "triage", sha256: "old-sha" }] });
    store.recordStamp({ member: "vale", at: 1, skills: [{ name: "other-skill", sha256: "z" }] });

    const event = changedEvent({ after: artifact("triage", "new-sha") });
    const result = applySkillChanged(store, listFirstClassMembers(manifest()), event, 2);

    expect(result).toEqual({ skillName: "triage", stamped: 1 });
    const atlasLatest = store.latestStamp("atlas")!;
    expect(atlasLatest.skills).toEqual([{ name: "triage", sha256: "new-sha" }]);
    expect(atlasLatest.at).toBe(2);
    // vale never listed "triage", so vale's stamp is untouched — still the original one recorded at t=1.
    expect(store.latestStamp("vale")!.at).toBe(1);
    expect(store.latestStamp("vale")!.skills).toEqual([{ name: "other-skill", sha256: "z" }]);
  });

  it("keeps the squad of the stamp it replaces", async () => {
    const store = await tempLedger();
    const squad = { version: "0.2.0", digest: "d".repeat(64), rev: 3 };
    store.recordStamp({ member: "atlas", at: 1, skills: [{ name: "triage", sha256: "old-sha" }], squad });

    applySkillChanged(store, listFirstClassMembers(manifest()), changedEvent({ after: artifact("triage", "new-sha") }), 2);

    expect(store.latestStamp("atlas")).toMatchObject({ at: 2, skills: [{ name: "triage", sha256: "new-sha" }], squad });
  });

  it("drops the skill entry entirely on removal", async () => {
    const store = await tempLedger();
    store.recordStamp({ member: "atlas", at: 1, skills: [{ name: "triage", sha256: "old-sha" }, { name: "kept", sha256: "k" }] });

    const event = changedEvent({ action: "removed", before: artifact("triage", "old-sha") });
    const result = applySkillChanged(store, listFirstClassMembers(manifest()), event, 2);

    expect(result).toEqual({ skillName: "triage", stamped: 1 });
    expect(store.latestStamp("atlas")!.skills).toEqual([{ name: "kept", sha256: "k" }]);
  });

  it("leaves every member alone when nobody's latest stamp lists the skill", async () => {
    const store = await tempLedger();
    store.recordStamp({ member: "atlas", at: 1, skills: [{ name: "other-skill", sha256: "z" }] });

    const event = changedEvent({ after: artifact("triage", "new-sha") });
    const result = applySkillChanged(store, listFirstClassMembers(manifest()), event, 2);

    expect(result).toEqual({ skillName: "triage", stamped: 0 });
    expect(store.latestStamp("atlas")!.at).toBe(1);
  });

  it("does nothing when no member has ever been stamped", async () => {
    const store = await tempLedger();
    const event = changedEvent({ after: artifact("triage", "new-sha") });
    expect(applySkillChanged(store, listFirstClassMembers(manifest()), event, 2)).toEqual({ skillName: "triage", stamped: 0 });
  });
});

describe("recordSkillChange", () => {
  it("records the change against the member that owns the workspace", async () => {
    const store = await tempLedger();
    recordSkillChange(store, changedEvent({ after: artifact("triage", "new-sha") }), { workspaceDir: "/srv/a/private/atlas" }, workspaceOwner);
    expect(store.listSkillChanges(["atlas"])).toEqual([
      {
        id: "2026-09-07T00:00:00.000Z:atlas:triage:updated",
        agentId: "atlas",
        skillName: "triage",
        action: "updated",
        source: "workshop",
        occurredAt: "2026-09-07T00:00:00.000Z",
      },
    ]);
  });

  it("prefers ctx.agentId over the workspace lookup", async () => {
    const store = await tempLedger();
    recordSkillChange(store, changedEvent({ after: artifact("triage", "x") }), { workspaceDir: "/elsewhere", agentId: "vale" }, workspaceOwner);
    expect(store.listSkillChanges(["vale"]).map((row) => row.skillName)).toEqual(["triage"]);
  });

  it("names the removed skill from `before` and records nothing for a workspace no agent owns", async () => {
    const store = await tempLedger();
    recordSkillChange(store, changedEvent({ action: "removed", before: artifact("triage", "x") }), { workspaceDir: "/srv/a/private/atlas" }, workspaceOwner);
    expect(store.listSkillChanges(["atlas"]).map((row) => row.action)).toEqual(["removed"]);
    recordSkillChange(store, changedEvent({ after: artifact("other", "y") }), { workspaceDir: "/nowhere" }, workspaceOwner);
    expect(store.listSkillChanges(["atlas", "vale"])).toHaveLength(1);
  });

  it("never throws even when the store throws", () => {
    const throwing = { recordSkillChange() { throw new Error("boom"); } } as unknown as Ledger;
    expect(() =>
      recordSkillChange(throwing, changedEvent({ after: artifact("triage", "x") }), { workspaceDir: "/srv/a/private/atlas" }, workspaceOwner),
    ).not.toThrow();
  });
});

describe("registerSkillWorkshopHooks", () => {
  type ChangedHandler = (event: PluginHookSkillChangedEvent, ctx: { workspaceDir: string; agentId?: string }) => void;

  function harness(manifests: SquadManifest[], store: Ledger) {
    const hooks = new Map<string, ChangedHandler>();
    const logs: string[] = [];
    const api = {
      on(name: string, handler: ChangedHandler) {
        hooks.set(name, handler);
      },
      logger: { info: (m: string) => logs.push(m), warn() {}, error() {}, debug() {} },
    } as unknown as OpenClawPluginApi;
    registerSkillWorkshopHooks(api, { listManifests: () => manifests, store, now: () => 42, agentForWorkspace: workspaceOwner });
    return { hooks, logs };
  }

  it("subscribes to skill_changed only: the removed proposal hooks are not registered", async () => {
    const store = await tempLedger();
    expect([...harness([manifest()], store).hooks.keys()]).toEqual(["skill_changed"]);
  });

  it("skill_changed restamps, records the change, and logs one line per event, even when nothing matched", async () => {
    const store = await tempLedger();
    store.recordStamp({ member: "atlas", at: 1, skills: [{ name: "triage", sha256: "old-sha" }] });
    const { hooks, logs } = harness([manifest()], store);
    const handler = hooks.get("skill_changed")!;

    handler(changedEvent({ after: artifact("triage", "new-sha") }), { workspaceDir: "/srv/a/private/atlas" });
    expect(store.latestStamp("atlas")!.skills).toEqual([{ name: "triage", sha256: "new-sha" }]);
    expect(store.listSkillChanges(["atlas"]).map((row) => row.skillName)).toEqual(["triage"]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("triage");

    handler(changedEvent({ after: artifact("nonexistent-skill", "x") }), { workspaceDir: "/srv/a/private/atlas" });
    expect(logs).toHaveLength(2);
    expect(logs[1]).toContain("restamped 0 member(s)");
  });

  it("skill_changed is a no-op, not a throw, when no manifest is configured", async () => {
    const store = await tempLedger();
    const handler = harness([], store).hooks.get("skill_changed")!;
    expect(() => handler(changedEvent({ after: artifact("triage", "new-sha") }), { workspaceDir: "/nowhere" })).not.toThrow();
  });

  it("changes only the owning workspace's fingerprint when two members have the same skill", async () => {
    const store = await tempLedger();
    for (const member of ["atlas", "vale"]) {
      store.recordStamp({ member, at: 1, skills: [{ name: "triage", sha256: "before" }] });
    }
    const { hooks } = harness([manifest()], store);
    hooks.get("skill_changed")!(changedEvent({ after: { ...artifact("triage", "new"), source: "openclaw-workspace" } }),
      { workspaceDir: "/srv/a/private/atlas" });
    expect(store.latestStamp("atlas")?.skills[0]?.sha256).toBe("new");
    expect(store.latestStamp("vale")?.skills[0]?.sha256).toBe("before");
  });

  it("skill_changed restamps the members of every squad that carries the skill", async () => {
    const store = await tempLedger();
    const alpha = manifest();
    const beta = { ...manifest(), id: "squad-beta", coordinator: { ...manifest().coordinator, id: "b-one" }, specialists: [] } as SquadManifest;
    store.recordStamp({ member: "atlas", at: 1, skills: [{ name: "shared-skill", sha256: "old-sha" }] });
    store.recordStamp({ member: "b-one", at: 1, skills: [{ name: "shared-skill", sha256: "old-sha" }] });

    const { hooks, logs } = harness([alpha, beta], store);
    hooks.get("skill_changed")!(changedEvent({ after: artifact("shared-skill", "new-sha") }), { workspaceDir: "/nowhere" });

    expect(logs.join("\n")).toContain("squad-alpha");
    expect(logs.join("\n")).toContain("squad-beta");
  });

  it("appends newly created workspace skills to the owning member's latest stamp", async () => {
    const store = await tempLedger();
    store.recordStamp({ member: "atlas", at: 1, skills: [{ name: "existing", sha256: "e1" }] });
    store.recordStamp({ member: "vale", at: 1, skills: [{ name: "existing", sha256: "e2" }] });

    const { hooks } = harness([manifest()], store);
    hooks.get("skill_changed")!(
      changedEvent({ action: "created", after: { ...artifact("brand-new", "new-sha"), source: "openclaw-workspace" } }),
      { workspaceDir: "/srv/a/private/atlas" },
    );
    expect(store.latestStamp("atlas")?.skills).toEqual([
      { name: "brand-new", sha256: "new-sha" },
      { name: "existing", sha256: "e1" },
    ]);
    expect(store.latestStamp("vale")?.skills).toEqual([{ name: "existing", sha256: "e2" }]);
  });
});
