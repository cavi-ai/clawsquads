// Turns a squad manifest into the Workboard board it owns. Workboard creates a board implicitly the
// first time a card names it, but with no name of its own — so `assign` upserts the board's identity
// (best-effort, alongside card creation) rather than leaving it as a bare id. Pure so the shape is
// testable without a host.

import path from "node:path";

import { listProjects, type SquadManifest } from "../manifest/squad-manifest.js";

export type BoardUpsertSpec = {
  id: string;
  name: string;
  icon?: string;
  color?: string;
  orchestration?: { defaultAssignee: string };
  /** Where an unassigned or ad-hoc card runs: the board's own metadata field, not an orchestration key. */
  defaultWorkspace?: { kind: "dir"; path: string };
};

/** `{ id: boardId, name: manifest.name ?? manifest.id }`; the coordinator picks up unassigned cards
 * (`orchestration.defaultAssignee`) — `autoDecompose` stays off, a squad decides its own steps.
 * `defaultWorkspace` is the squad's single project folder when it declares exactly one, else its
 * shared dir. icon/color are unused until a skin binds them. */
export function buildBoardUpsert(manifest: SquadManifest, boardId: string): BoardUpsertSpec {
  return {
    id: boardId,
    name: manifest.name ?? manifest.id,
    orchestration: { defaultAssignee: manifest.coordinator.id },
    // OpenShell workers keep private workspaces. Passing the host team directory here
    // would turn it into a workspace mirror outside the handoff contract.
    ...(manifest.sandbox.enabled && manifest.sandbox.backend === "openshell"
      ? {} : { defaultWorkspace: { kind: "dir" as const, path: boardWorkspacePath(manifest) } }),
  };
}

function boardWorkspacePath(manifest: SquadManifest): string {
  const projects = listProjects(manifest);
  return path.resolve(projects.length === 1 ? projects[0]!.path : manifest.sharedDir);
}
