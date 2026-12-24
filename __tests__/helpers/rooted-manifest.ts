// A two-member squad whose folders sit under one root.
import path from "node:path";
import { type SquadManifest, parseSquadManifest } from "../../src/manifest/squad-manifest.js";

export function manifestFor(root: string, overrides: Record<string, unknown> = {}): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: path.join(root, "shared"),
    privateRoot: path.join(root, "private"),
    coordinator: { id: "member-one", role: "planner" },
    specialists: [{ id: "member-two" }],
    ...overrides,
  });
  if (!result.ok) {
    throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  }
  return result.manifest;
}
