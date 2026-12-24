// The squads and the host catalog the panel-model tests share.
import type { Catalog } from "../../src/control-ui/data/catalog.js";
import { type SquadManifest, parseSquadManifest } from "../../src/manifest/squad-manifest.js";

export function manifest(): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/s/shared",
    privateRoot: "/s/private",
    coordinator: { id: "atlas", role: "commander", identity: { emoji: "🧭" } },
    specialists: [{ id: "scout-specialist", role: "builder", domain: "delivery", model: "opus", extraSharedRoots: ["/s/refs", "/s/logs"], identity: { emoji: "🔨" } }],
    ephemerals: [
      {
        id: "scribe",
        purpose: "note taking",
        model: "haiku",
        thinking: "low",
        tools: { allow: ["read"], deny: ["write"] },
        skills: ["docs"],
        sharedRoots: ["/s/refs"],
        runTimeoutSeconds: 120,
        identity: { emoji: "🛰️" },
      },
      { id: "runner", purpose: "run tests" },
    ],
    ui: { skin: "noir", dashboards: ["ops"] },
  });
  if (!result.ok) throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  return result.manifest;
}

export function snapshot() {
  return { manifest: manifest(), members: [], ephemerals: [] };
}

/** A minimal valid manifest carrying only the given `ui` block — for victory tests that need ui
 * shapes the shared `manifest()` fixture (skin + dashboards, no victory) does not cover. */
export function manifestWithUi(ui: Record<string, unknown>): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/s/shared",
    privateRoot: "/s/private",
    coordinator: { id: "atlas" },
    specialists: [],
    ephemerals: [],
    ui,
  });
  if (!result.ok) throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  return result.manifest;
}

export function catalogWithAgents(agents: Catalog["agents"]): Catalog {
  return {
    at: 0,
    squadsDir: "/s",
    home: "/home/op",
    presets: [],
    roles: [],
    domains: [],
    squads: [],
    models: { ok: true, data: [], ms: 0 },
    agents,
    skills: { ok: true, data: { agent: "atlas", list: [] }, ms: 0 },
    sandbox: { ok: true, data: {}, ms: 0 },
  };
}
