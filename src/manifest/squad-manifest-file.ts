// Reading and locating the squad manifest. Path resolution order is config, env, then explicit
// flag, so an operator can pin one squad file per install and still override it per command.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { newSquadSandbox, parseSquadManifest, type SquadManifest } from "./squad-manifest.js";
import { SQUAD_VERSION_DEFAULT } from "./squad-version.js";

export const SQUAD_MANIFEST_ENV_KEY = "CLAWSQUADS_MANIFEST_PATH";

export const manifestDigest = (text: string): string => createHash("sha256").update(text).digest("hex");
const readDigests = new WeakMap<SquadManifest, string>();

/** Both file readers retain the digest of the original bytes, before schema defaults. */
export function rememberManifestRead(manifest: SquadManifest, raw: string): SquadManifest {
  readDigests.set(manifest, manifestDigest(raw));
  return manifest;
}

export function manifestReadDigest(manifest: SquadManifest): string | undefined {
  return readDigests.get(manifest);
}

export type ResolveSquadManifestPathParams = {
  /** Explicit `--manifest` value; wins over config and env. */
  manifestPath?: string;
  configManifestPath?: string;
  env?: NodeJS.ProcessEnv;
};

export function resolveSquadManifestPath(
  params: ResolveSquadManifestPathParams = {},
): string | undefined {
  const env = params.env ?? process.env;
  const candidate =
    params.manifestPath?.trim() ||
    params.configManifestPath?.trim() ||
    env[SQUAD_MANIFEST_ENV_KEY]?.trim();
  return candidate ? path.resolve(candidate) : undefined;
}

export class SquadManifestError extends Error {
  constructor(
    message: string,
    readonly errors: string[] = [],
  ) {
    super(message);
    this.name = "SquadManifestError";
  }
}

/** Reads and validates a squad manifest, reporting every schema problem at once. */
export async function readSquadManifest(manifestPath: string): Promise<SquadManifest> {
  if (!existsSync(manifestPath)) {
    throw new SquadManifestError(`Squad manifest not found: ${manifestPath}`);
  }
  const raw = await fs.readFile(manifestPath, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new SquadManifestError(
      `Squad manifest is not valid JSON: ${manifestPath}`,
      [formatErrorMessage(error)],
    );
  }
  const result = parseSquadManifest(parsed);
  if (!result.ok) {
    throw new SquadManifestError(`Squad manifest is invalid: ${manifestPath}`, result.errors);
  }
  return rememberManifestRead(result.manifest, raw);
}

export type SquadManifestTemplateParams = {
  squadId: string;
  sharedDir: string;
  privateRoot: string;
  coordinatorId: string;
  specialistIds: string[];
  name?: string;
};

/** Starter manifest for `clawsquads init`, written only when no manifest exists yet. */
export function buildSquadManifestTemplate(params: SquadManifestTemplateParams): string {
  const manifest = {
    schemaVersion: 1,
    version: SQUAD_VERSION_DEFAULT,
    id: params.squadId,
    ...(params.name ? { name: params.name } : {}),
    sharedDir: path.resolve(params.sharedDir),
    privateRoot: path.resolve(params.privateRoot),
    sharedMount: "/squad",
    // Roles are omitted rather than seeded empty: `role` must be non-empty when present, so an
    // empty placeholder would make the generated template fail its own validation.
    coordinator: { id: params.coordinatorId },
    specialists: params.specialistIds.map((id) => ({ id })),
    ephemerals: [],
    sandbox: newSquadSandbox(),
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}
