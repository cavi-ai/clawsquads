// The squad the Workshop's suggestion tests start from.
import { type SquadManifest, parseSquadManifest } from "../../src/manifest/squad-manifest.js";

export function squad(extra: Record<string, unknown> = {}): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "crew",
    sharedDir: "/srv/crew/shared",
    privateRoot: "/srv/crew/private",
    coordinator: { id: "atlas", role: "coordinator" },
    specialists: [
      { id: "brick", role: "builder", domain: "delivery" },
      { id: "quill", role: "writer", domain: "words" },
    ],
    ...extra,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}
