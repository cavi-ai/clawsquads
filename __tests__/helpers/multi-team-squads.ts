import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";

export function mustParse(raw: unknown): SquadManifest {
  const parsed = parseSquadManifest(raw);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

export function baseSquads() {
  const home = mustParse({
    schemaVersion: 1,
    id: "shared-services",
    sharedDir: "/srv/shared-services/shared",
    privateRoot: "/srv/shared-services/private",
    coordinator: { id: "services-lead", role: "coordinator" },
    specialists: [
      { id: "scout", role: "researcher", domain: "research", sharedWith: ["alpha-team"] },
      { id: "sage", role: "librarian", domain: "library", sharedWith: ["*"] },
      { id: "private-ops", role: "operator", domain: "ops" },
    ],
  });
  const alpha = mustParse({
    schemaVersion: 1,
    id: "alpha-team",
    sharedDir: "/srv/alpha-team/shared",
    privateRoot: "/srv/alpha-team/private",
    coordinator: { id: "alpha-lead", role: "coordinator" },
    specialists: [{ id: "alpha-dev", role: "builder", domain: "delivery" }],
    sharedMembers: [
      { id: "scout", homeSquad: "shared-services", role: "researcher", domain: "research" },
    ],
  });
  const beta = mustParse({
    schemaVersion: 1,
    id: "beta-team",
    sharedDir: "/srv/beta-team/shared",
    privateRoot: "/srv/beta-team/private",
    coordinator: { id: "beta-lead", role: "coordinator" },
    specialists: [{ id: "beta-dev", role: "builder", domain: "delivery" }],
    sharedMembers: [
      // Unauthorized: scout only shares with alpha-team.
      { id: "scout", homeSquad: "shared-services", role: "researcher" },
    ],
  });
  return { home, alpha, beta };
}
