import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { PANEL_APP_SOURCE } from "../../src/control-ui/panel/panel-app.js";
import { buildPanelSnapshot } from "../../src/control-ui/panel/panel-data.js";
import { createSwrCache } from "../../src/control-ui/data/stores/swr-cache.js";
import { extractFunction } from "../helpers/runtime-source.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import { readSquadStatus } from "../../src/squad/health/squad-status.js";

const roots: string[] = [];

async function tempRoot(): Promise<string> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-host-squad-")));
  roots.push(root);
  return root;
}

afterEach(async () => {
  while (roots.length) {
    const root = roots.pop();
    if (root) await fs.rm(root, { recursive: true, force: true });
  }
});

/** A squad built only from host agents, the way CREATE "Agents on this gateway" writes it. */
function hostSquad(root: string): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "host-squad",
    sharedDir: path.join(root, "shared"),
    privateRoot: path.join(root, "private"),
    sandbox: { enabled: false },
    coordinator: { id: "lead", source: "host" },
    specialists: [{ id: "helper", source: "host" }],
  });
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.manifest;
}

async function hostWorkspaces(root: string): Promise<Record<string, string>> {
  const lead = path.join(root, "host", "lead");
  const helper = path.join(root, "host", "helper");
  await fs.mkdir(lead, { recursive: true });
  await fs.mkdir(helper, { recursive: true });
  return { lead, helper };
}

describe("host-agent squad status", () => {
  it("panel snapshot reads host workspaces from the host roster and reports the squad installed", async () => {
    const root = await tempRoot();
    const ws = await hostWorkspaces(root);
    const snapshot = await buildPanelSnapshot({
      manifest: hostSquad(root),
      manifestPath: path.join(root, "squad.json"),
      memoryDir: path.join(root, "memory"),
      squads: [],
      presets: [],
      archetypes: async () => [],
      hostAgents: async () => [
        { id: "lead", workspace: ws.lead, model: "openai/gpt-6.1-sol" },
        { id: "helper", workspace: ws.helper },
      ],
    });
    if (!snapshot.configured) throw new Error("expected a configured snapshot");
    expect(snapshot.members.map((m) => [m.id, m.workspaceState])).toEqual([
      ["lead", "present"],
      ["helper", "present"],
    ]);
    expect(snapshot.installed).toBe(true);
  });

  it("the live cache's peek serves the last good value and never starts a build", async () => {
    let builds = 0;
    const cache = createSwrCache<string>(1000, async (key) => {
      builds += 1;
      return `roster:${key}`;
    });
    expect(cache.peek("career")).toBeUndefined();
    expect(builds).toBe(0);
    await cache.get("career");
    expect(cache.peek("career")).toBe("roster:career");
    expect(builds).toBe(1);
  });

  it("panel snapshot without a host roster cannot place host workspaces", async () => {
    const root = await tempRoot();
    const snapshot = await buildPanelSnapshot({
      manifest: hostSquad(root),
      manifestPath: path.join(root, "squad.json"),
      memoryDir: path.join(root, "memory"),
      squads: [],
      presets: [],
      archetypes: async () => [],
      hostAgents: async () => {
        throw new Error("host roster not ready");
      },
    });
    if (!snapshot.configured) throw new Error("expected a configured snapshot");
    expect(snapshot.members.every((m) => m.workspaceState === "missing")).toBe(true);
    expect(snapshot.installed).toBe(false);
  });
});
