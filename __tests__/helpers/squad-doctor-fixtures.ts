// The healthy squad the doctor tests start from.
import { type SquadManifest, parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { DIRECTOR_ORCHESTRATOR_TOOLS } from "../../src/profiles/director-profiles.js";
import { runSquadDoctor } from "../../src/squad/health/squad-doctor.js";

/** A manifest the method fully approves; each case breaks exactly one rule. */
export function good(overrides: Record<string, unknown> = {}): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/srv/squads/squad-alpha/shared",
    privateRoot: "/srv/squads/squad-alpha/private",
    coordinator: {
      id: "atlas",
      role: "planner",
      tools: { allow: [...DIRECTOR_ORCHESTRATOR_TOOLS] },
      identity: { emoji: "🧭" },
    },
    specialists: [
      { id: "vale", role: "builder", domain: "delivery", identity: { emoji: "🔨" } },
      { id: "rue", role: "reviewer", domain: "review", identity: { emoji: "🔍" } },
    ],
    ephemerals: [{ id: "scout", purpose: "read-only survey", model: "anthropic/claude-sonnet-4-6", identity: { emoji: "🛰️" } }],
    sandbox: { enabled: true },
    ...overrides,
  });
  if (!result.ok) throw new Error(`fixture invalid: ${result.errors.join("; ")}`);
  return result.manifest;
}

export const codes = (m: SquadManifest, ctx = {}) => runSquadDoctor(m, ctx).findings.map((f) => f.code);
