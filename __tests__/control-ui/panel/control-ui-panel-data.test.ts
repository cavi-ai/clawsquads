import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { buildPanelSnapshot } from "../../../src/control-ui/panel/panel-data.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import { resolveMemberWorkspace } from "../../../src/squad/lifecycle/squad-plan.js";
import { resolveSquadMemoryDir } from "../../../src/squad/squad-memory.js";
import { serializeFacts } from "../../../src/memory/fact-format.js";
import { factsFilePath } from "../../../src/memory/paths.js";
import { workflowRevision } from "../../../src/workflow/workflow-run.js";

const roots: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-panel-")));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  while (roots.length) {
    const dir = roots.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

function manifest(privateRoot: string): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    name: "Alpha",
    sharedDir: path.join(privateRoot, "shared"),
    privateRoot,
    coordinator: { id: "member-one", role: "planner" },
    specialists: [
      { id: "member-two", role: "builder", domain: "delivery" },
      { id: "member-three", role: "roving" },
    ],
    ephemerals: [{ id: "scout", purpose: "read-only survey", model: "anthropic/sonnet-4.6" }],
  });
  if (!result.ok) throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  return result.manifest;
}

describe("buildPanelSnapshot", () => {
  it("provides revisions for edits to workflows without approval gates", async () => {
    const root = await tempDir();
    const workflow = { id: "plan", steps: [{ id: "draft", title: "Draft", runner: "member-one" }] };
    const snap = await buildPanelSnapshot({
      manifest: { ...manifest(root), workflows: [workflow] }, squads: [], squadsDir: root, presets: [],
    });
    if (!snap.configured) throw new Error("expected configured");
    expect(snap.workflowRevisions?.plan).toBe(workflowRevision(workflow));
  });

  it("assembles squad, members with provisioned, domains, graph, archetypes and workboard path", async () => {
    const privateRoot = await tempDir();
    const m = manifest(privateRoot);
    await fs.mkdir(path.join(privateRoot, "member-two"), { recursive: true });
    const snap = await buildPanelSnapshot({
      manifest: m, manifestPath: path.join(privateRoot, "squad.json"),
      archetypes: async () => [{ key: "custom:specialist", tier: "specialist", source: "custom" }],
      squads: [], squadsDir: "/srv/squads", presets: [],
    });
    if (!snap.configured) throw new Error("expected configured");
    expect(snap.squad).toMatchObject({ id: "squad-alpha", name: "Alpha", sharedMount: "/squad", sandboxEnabled: true });
    // Agent members: a workspace on disk with no roster read is provisioned; no workspace is not.
    expect(snap.members.map((x) => [x.id, x.provisioned])).toEqual([["member-one", false], ["member-two", true], ["member-three", false]]);
    expect(snap.domains).toEqual([{ id: "delivery", specialists: ["member-two"] }]);
    expect(snap.graph.nodes.map((n) => n.id)).toEqual(["member-one", "member-two", "member-three", "scout"]);
    expect(snap.archetypes).toEqual([{ key: "custom:specialist", tier: "specialist", source: "custom" }]);
    expect(snap.workboard).toEqual({ boardId: "squad-alpha", path: "/workboard/squad-alpha", adapter: "openclaw" });
    expect(snap.ephemerals[0]?.applied.model).toBe("anthropic/sonnet-4.6");
    expect(snap.scopes.map((s) => s.label)).toEqual(["squad", "delivery", "member-one", "delivery/member-two", "member-three"]);
    expect(snap.manifest.id).toBe("squad-alpha");
  });

  it("gives each memory scope its fact count and its three newest facts, newest first", async () => {
    const privateRoot = await tempDir();
    const m = manifest(privateRoot);
    const factsFile = factsFilePath(resolveSquadMemoryDir(m), {});
    await fs.mkdir(path.dirname(factsFile), { recursive: true });
    const fact = (n: number) => ({ id: "f" + n, text: "Fact " + n, createdAt: "2026-01-0" + n + "T00:00:00Z", updatedAt: "2026-01-0" + n + "T00:00:00Z" });
    await fs.writeFile(factsFile, serializeFacts([1, 2, 3, 4].map(fact), {}));
    const snap = await buildPanelSnapshot({ manifest: m, manifestPath: path.join(privateRoot, "squad.json"), archetypes: async () => [], squads: [], squadsDir: "/srv/squads", presets: [] });
    if (!snap.configured) throw new Error("expected configured");
    expect(snap.scopes[0]).toEqual({ label: "squad", factCount: 4, recent: ["Fact 4", "Fact 3", "Fact 2"] });
    expect(snap.scopes[1]).toEqual({ label: "delivery", factCount: 0, recent: [] });
  });

  it("fills a standing member's missing name/emoji from the host, manifest first, and marks the host avatar", async () => {
    const privateRoot = await tempDir();
    const m = manifest(privateRoot);
    m.coordinator.identity = { name: "Atlas" };
    const host = (id: string) => {
      if (id === "member-one") return { name: "Host One", emoji: "H" };
      if (id === "member-two") return { name: "Host Two", emoji: "T", avatar: { kind: "remote" as const, url: "http://h/two.png" } };
      return undefined;
    };
    const snap = await buildPanelSnapshot({
      manifest: m, manifestPath: path.join(privateRoot, "squad.json"), hostIdentity: host,
      squads: [], squadsDir: "/srv/squads", presets: [],
    });
    if (!snap.configured) throw new Error("expected configured");
    expect(snap.members.find((x) => x.id === "member-one")!.identity).toEqual({ name: "Atlas", emoji: "H" });
    const two = snap.members.find((x) => x.id === "member-two")!;
    expect(two.identity).toEqual({ name: "Host Two" });
    expect(two.hasAvatar).toBe(true);
  });

  it("an ephemeral whose id is a host agent takes that agent's avatar and emoji", async () => {
    const privateRoot = await tempDir();
    const m = manifest(privateRoot);
    const withAvatar = await buildPanelSnapshot({
      manifest: m, manifestPath: path.join(privateRoot, "squad.json"),
      hostIdentity: (id) => (id === "scout" ? { emoji: "S", avatar: { kind: "remote", url: "http://h/s.png" } } : undefined),
      squads: [], squadsDir: "/srv/squads", presets: [],
    });
    if (!withAvatar.configured) throw new Error("expected configured");
    expect(withAvatar.ephemerals[0]).toMatchObject({ id: "scout", hasAvatar: true });
    expect(withAvatar.ephemerals[0]!.identity).toBeUndefined();
    const emojiOnly = await buildPanelSnapshot({
      manifest: m, manifestPath: path.join(privateRoot, "squad.json"),
      hostIdentity: (id) => (id === "scout" ? { emoji: "S" } : undefined),
      squads: [], squadsDir: "/srv/squads", presets: [],
    });
    if (!emojiOnly.configured) throw new Error("expected configured");
    expect(emojiOnly.ephemerals[0]!.identity).toEqual({ emoji: "S" });
    const none = await buildPanelSnapshot({ manifest: m, manifestPath: path.join(privateRoot, "squad.json"), squads: [], squadsDir: "/srv/squads", presets: [] });
    if (!none.configured) throw new Error("expected configured");
    expect(none.ephemerals[0]!.identity).toBeUndefined();
    expect(none.ephemerals[0]!.hasAvatar).toBeUndefined();
  });

  it("carries team.name (falling back to id), member identity, and hasAvatar", async () => {
    const privateRoot = await tempDir();
    const m = manifest(privateRoot);
    m.coordinator.identity = { name: "Atlas", emoji: "🦾", avatar: "atlas.png" };
    const manifestPath = path.join(privateRoot, "squad.json");
    await fs.writeFile(path.join(privateRoot, "atlas.png"), Buffer.from("PNGDATA"));
    const snap = await buildPanelSnapshot({ manifest: m, manifestPath, squads: [], squadsDir: "/srv/squads", presets: [] });
    if (!snap.configured) throw new Error("expected configured");
    expect(snap.team).toEqual({ name: "Alpha" });
    const coordinator = snap.members.find((x) => x.id === "member-one")!;
    expect(coordinator.identity).toEqual({ name: "Atlas", emoji: "🦾" });
    expect(coordinator.hasAvatar).toBe(true);
    const noIdentity = snap.members.find((x) => x.id === "member-two")!;
    expect(noIdentity.identity).toBeUndefined();
    expect(noIdentity.hasAvatar).toBe(false);
  });

  it("falls back team.name to the squad id when the manifest has none", async () => {
    const privateRoot = await tempDir();
    const result = parseSquadManifest({
      schemaVersion: 1, id: "squad-noname", sharedDir: path.join(privateRoot, "shared"), privateRoot,
      coordinator: { id: "solo" },
    });
    if (!result.ok) throw new Error(result.errors.join("; "));
    const snap = await buildPanelSnapshot({ manifest: result.manifest, manifestPath: path.join(privateRoot, "squad.json"), squads: [], squadsDir: "/srv/squads", presets: [] });
    if (!snap.configured) throw new Error("expected configured");
    expect(snap.team).toEqual({ name: "squad-noname" });
  });

  it("surfaces an ephemeral's emoji identity when declared", async () => {
    const privateRoot = await tempDir();
    const result = parseSquadManifest({
      schemaVersion: 1, id: "squad-emoji", sharedDir: path.join(privateRoot, "shared"), privateRoot,
      coordinator: { id: "solo" },
      ephemerals: [{ id: "scout", purpose: "survey", identity: { emoji: "🔭" } }],
    });
    if (!result.ok) throw new Error(result.errors.join("; "));
    const snap = await buildPanelSnapshot({ manifest: result.manifest, manifestPath: path.join(privateRoot, "squad.json"), squads: [], squadsDir: "/srv/squads", presets: [] });
    if (!snap.configured) throw new Error("expected configured");
    expect(snap.ephemerals[0]?.identity).toEqual({ emoji: "🔭" });
  });

  it("marks a member provisioned once its workspace exists", async () => {
    const privateRoot = await tempDir();
    const m = manifest(privateRoot);
    await fs.mkdir(resolveMemberWorkspace(m, "member-two"), { recursive: true });
    const snap = await buildPanelSnapshot({ manifest: m, manifestPath: path.join(privateRoot, "squad.json"), squads: [], squadsDir: "/srv/squads", presets: [] });
    if (!snap.configured) throw new Error("expected configured");
    expect(snap.members.map((x) => [x.id, x.provisioned])).toEqual([
      ["member-one", false],
      ["member-two", true],
      ["member-three", false],
    ]);
  });

  it("resolves the skin list and defaults to campfire", async () => {
    const privateRoot = await tempDir();
    const m = manifest(privateRoot);
    const snap = await buildPanelSnapshot({ manifest: m, manifestPath: path.join(privateRoot, "squad.json"), squads: [], squadsDir: "/srv/squads", presets: [] });
    if (!snap.configured) throw new Error("expected configured");
    expect(snap.skins.map((s) => s.id).sort()).toEqual(["arcade", "campfire", "crt", "modern", "openclaw"]);
    expect(snap.skin.id).toBe("openclaw");
    expect(snap.skinsSkipped).toEqual([]);
  });

  it("honours manifest.ui.skin", async () => {
    const privateRoot = await tempDir();
    const result = parseSquadManifest({
      schemaVersion: 1, id: "squad-alpha", sharedDir: path.join(privateRoot, "shared"), privateRoot,
      coordinator: { id: "member-one" },
      ui: { skin: "modern" },
    });
    if (!result.ok) throw new Error(result.errors.join("; "));
    const snap = await buildPanelSnapshot({ manifest: result.manifest, manifestPath: path.join(privateRoot, "squad.json"), squads: [], squadsDir: "/srv/squads", presets: [] });
    if (!snap.configured) throw new Error("expected configured");
    expect(snap.skin.id).toBe("modern");
  });

  it("lists every known dashboard, and enables overview alone by default", async () => {
    const privateRoot = await tempDir();
    const m = manifest(privateRoot);
    const snap = await buildPanelSnapshot({ manifest: m, manifestPath: path.join(privateRoot, "squad.json"), squads: [], squadsDir: "/srv/squads", presets: [] });
    if (!snap.configured) throw new Error("expected configured");
    expect(snap.dashboards.map((d) => d.id).sort()).toEqual(["cost", "overview", "throughput", "voices"]);
    expect(snap.dashboardsEnabled.map((d) => d.id)).toEqual(["overview"]);
    expect(snap.dashboardsSkipped).toEqual([]);
  });

  it("honours manifest.ui.dashboards, in order, for the enabled list only", async () => {
    const privateRoot = await tempDir();
    const result = parseSquadManifest({
      schemaVersion: 1, id: "squad-alpha", sharedDir: path.join(privateRoot, "shared"), privateRoot,
      coordinator: { id: "member-one" },
      ui: { dashboards: ["throughput", "overview"] },
    });
    if (!result.ok) throw new Error(result.errors.join("; "));
    const snap = await buildPanelSnapshot({ manifest: result.manifest, manifestPath: path.join(privateRoot, "squad.json"), squads: [], squadsDir: "/srv/squads", presets: [] });
    if (!snap.configured) throw new Error("expected configured");
    expect(snap.dashboardsEnabled.map((d) => d.id)).toEqual(["throughput", "overview"]);
    expect(snap.dashboards).toHaveLength(4);
  });

  it("reports an unconfigured install with the reason", async () => {
    expect(await buildPanelSnapshot({ manifest: null, reason: "no manifestPath configured", squads: [], squadsDir: "/srv/squads", presets: [] }))
      .toEqual({
        configured: false, reason: "no manifestPath configured", squads: [], squadsDir: "/srv/squads", presets: [],
        createSkins: expect.arrayContaining([{ id: "campfire", label: "Campfire" }, { id: "openclaw", label: "OpenClaw Native" }]),
      });
  });

  it("defaults skillChanges to empty and carries whatever the caller passes", async () => {
    const privateRoot = await tempDir();
    const m = manifest(privateRoot);
    const manifestPath = path.join(privateRoot, "squad.json");
    const empty = await buildPanelSnapshot({ manifest: m, manifestPath, squads: [], squadsDir: "/srv/squads", presets: [] });
    if (!empty.configured) throw new Error("expected configured");
    expect(empty.skillChanges).toEqual([]);

    const withRows = await buildPanelSnapshot({
      manifest: m,
      manifestPath,
      squads: [],
      squadsDir: "/srv/squads",
      presets: [],
      skillChanges: [{ id: "c1", member: "member-two", skillName: "triage", action: "updated", updatedAt: "t1" }],
    });
    if (!withRows.configured) throw new Error("expected configured");
    expect(withRows.skillChanges).toEqual([{ id: "c1", member: "member-two", skillName: "triage", action: "updated", updatedAt: "t1" }]);
  });

  it("includes effort, persona, and skills on PanelMember when declared", async () => {
    const privateRoot = await tempDir();
    const base = manifest(privateRoot);
    const m = {
      ...base,
      coordinator: {
        ...base.coordinator,
        effort: "xhigh" as const,
        persona: "# Director\nVerify final artifacts.",
        skills: ["skills/qa/SKILL.md"],
      },
    };
    const snap = await buildPanelSnapshot({
      manifest: m,
      manifestPath: path.join(privateRoot, "squad.json"),
      squads: [],
      squadsDir: "/srv/squads",
      presets: [],
    });
    if (!snap.configured) throw new Error("expected configured");
    expect(snap.members[0]).toMatchObject({
      effort: "xhigh",
      persona: "# Director\nVerify final artifacts.",
      skills: ["skills/qa/SKILL.md"],
    });
  });

  it("carries the same cards in wide, tablet and phone wiring layouts", async () => {
    const privateRoot = await tempDir();
    const snap = await buildPanelSnapshot({ manifest: manifest(privateRoot), manifestPath: path.join(privateRoot, "squad.json"), squads: [], squadsDir: "/srv/squads", presets: [] });
    if (!snap.configured) throw new Error("expected configured");
    expect(snap.graph.width).toBeGreaterThan(snap.graphCompact.width);
    expect(snap.graphTablet.width).toBe(640);
    expect(snap.graphTablet.nodes.map((node) => node.id)).toEqual(snap.graph.nodes.map((node) => node.id));
    expect(snap.graphCompact.width).toBeLessThanOrEqual(380);
    expect(snap.graphCompact.nodes.map((node) => node.id)).toEqual(snap.graph.nodes.map((node) => node.id));
    expect(snap.graph.nodes.map((node) => node.id)).toEqual(["member-one", "member-two", "member-three", "scout"]);
  });
});
