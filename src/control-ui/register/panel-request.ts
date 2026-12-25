// What the panel's routes share: the cross-site proof and JSON answer of a read, and the snapshot a
// route answers with for one squad.
import type { IncomingMessage, ServerResponse } from "node:http";

import type { SquadManifest } from "../../manifest/squad-manifest.js";
import { authorizedSharedIds } from "../../squad/squad-registry.js";
import { buildPanelSnapshot, type PanelSnapshot } from "../panel/panel-data.js";
import { denyRead, readCorsFor } from "./http-helpers.js";
import type { PanelRouteContext } from "./types.js";

export type ReadReply = {
  /** The headers the plugin frame (opaque `Origin: null`) needs to be handed the answer. */
  cors: Record<string, string>;
  json: (status: number, body: unknown) => true;
};

/**
 * A read that carries an Origin header is a cross-site fetch, so it must present the read token
 * minted into the page's own snapshot; one with no Origin header (curl, same-origin navigation) is
 * checked by the gateway's auth alone. Refused: answers 401 and returns null.
 */
export function guardRead(
  ctx: Pick<PanelRouteContext, "readAllowed">,
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
): ReadReply | null {
  if (!ctx.readAllowed(req, url)) {
    denyRead(req, res);
    return null;
  }
  const cors = readCorsFor(req);
  return {
    cors,
    json: (status, body) => {
      res.writeHead(status, { ...cors, "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
      return true;
    },
  };
}

export type SnapshotInput = {
  manifest: SquadManifest | null;
  manifestPath: string | undefined;
  /** The digest of the manifest the route just wrote. */
  manifestDigest?: string;
  /** Why no squad is shown. */
  reason?: string | undefined;
  /** The squad id the request named when no squad answers to it. */
  unknownSquad?: string | undefined;
  /** Findings the route already holds; absent runs the doctor without the sync facts. */
  doctor?: Awaited<ReturnType<PanelRouteContext["doctorFor"]>>;
};

export type SnapshotFor = (input: SnapshotInput) => Promise<PanelSnapshot>;

type SnapshotOptions = Parameters<typeof buildPanelSnapshot>[0];

/** What a snapshot is built from that no route reads on its own. */
export type SnapshotParts = Pick<PanelRouteContext, "deps" | "registry" | "items" | "doctorFor" | "workflowProposalsFor" | "getVoices"> & {
  archetypes: NonNullable<SnapshotOptions["archetypes"]>;
  hostIdentity: NonNullable<SnapshotOptions["hostIdentity"]>;
  presets: () => Promise<NonNullable<SnapshotOptions["presets"]>>;
  hostAgentsFor: (manifest: SquadManifest) => NonNullable<SnapshotOptions["hostAgents"]>;
  skillChangesFor: (manifest: SquadManifest) => NonNullable<SnapshotOptions["skillChanges"]>;
  workflowGradesFor: (manifest: SquadManifest) => NonNullable<SnapshotOptions["workflowGrades"]>;
  readHostConfig?: () => unknown;
};

/** The one snapshot every route answers with. The Workboard half of the doctor is left to `?doctor=1` (`syncPending`). */
export function createSnapshotFor(parts: SnapshotParts): SnapshotFor {
  return async ({ manifest, manifestPath, manifestDigest, reason, unknownSquad, doctor }) =>
    buildPanelSnapshot({
      manifest,
      ...(manifestDigest !== undefined ? { manifestDigest } : {}),
      ...(manifest ? { hostAgents: parts.hostAgentsFor(manifest), authorizedSharedMembers: authorizedSharedIds(parts.registry, manifest) } : {}),
      manifestPath,
      memoryDir: parts.deps.memoryDir,
      archetypes: parts.archetypes,
      hostIdentity: parts.hostIdentity,
      squads: parts.items(),
      squadsDir: parts.registry.squadsDir,
      presets: await parts.presets(),
      doctor: doctor ?? (manifest ? await parts.doctorFor(manifest) : []),
      skillChanges: manifest ? parts.skillChangesFor(manifest) : [],
      workflowGrades: manifest ? parts.workflowGradesFor(manifest) : {},
      workflowProposals: manifest ? await parts.workflowProposalsFor(manifest) : [],
      ...(parts.readHostConfig ? { hostConfig: parts.readHostConfig() } : {}),
      syncPending: true,
      ...(reason ? { reason } : {}),
      ...(unknownSquad !== undefined ? { unknownSquad } : {}),
      getVoices: parts.getVoices,
    });
}
