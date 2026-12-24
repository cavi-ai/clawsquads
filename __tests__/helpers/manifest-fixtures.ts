// Squad manifests and manifest inputs that several suites share.
import { type SquadManifest, parseSquadManifest } from "../../src/manifest/squad-manifest.js";

export function manifest(): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/srv/squads/alpha/shared",
    privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "member-one" },
    specialists: [{ id: "member-two", domain: "delivery" }],
  });
  if (!result.ok) throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  return result.manifest;
}

export function manifestJson(name: string): string {
  return JSON.stringify({
    schemaVersion: 1, id: "squad-alpha", name,
    sharedDir: "/srv/a/shared", privateRoot: "/srv/a/private",
    coordinator: { id: "member-one" },
  });
}

/** A manifest input with a coordinator, one specialist and one ephemeral. */
export const rosterInput = {
  schemaVersion: 1,
  id: "s",
  sharedDir: "/s/shared",
  privateRoot: "/s/private",
  coordinator: { id: "atlas", role: "planner" },
  specialists: [{ id: "vale", role: "builder", domain: "delivery" }],
  ephemerals: [{ id: "scout", purpose: "survey" }],
};

/** A manifest input with a coordinator only. */
export const coordinatorInput = {
  schemaVersion: 1,
  id: "squad-alpha",
  sharedDir: "/srv/squads/alpha/shared",
  privateRoot: "/srv/squads/alpha/private",
  coordinator: { id: "atlas", role: "planner" },
};
