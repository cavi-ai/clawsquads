// `clawsquads import`: files the squad an export describes as a pending proposal.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";

import { memberFolder, type MemberFolder } from "../host/member/member-folder.js";
import { withWriteLock } from "../memory/fact-file.js";
import { parseSquadProposalInput, type ProposalSquad, type SquadProposal, type SquadProposalStore } from "../squad/proposals/squad-proposals.js";
import { archiveEntries, MAX_SQUAD_ARCHIVE_BYTES, readSquadArchive, sha256Hex, writeArchiveFiles, type ArchiveEntry, type ArchiveFile } from "./squad-archive.js";
import { SQUAD_EXPORT_FILE } from "./template-export.js";

export type SquadImportResult =
  | { ok: true; proposal: SquadProposal; packages: string[] }
  | { ok: false; errors: string[] };

type SquadExportRead = { ok: true; goal: string; squad: ProposalSquad; packages: string[] } | { ok: false; errors: string[] };

/** The squad an export directory describes, with each packaged member pointed at its package there. */
async function readSquadExport(dir: string): Promise<SquadExportRead> {
  const root = path.resolve(dir);
  const file = path.join(root, SQUAD_EXPORT_FILE);
  let document: { goal?: unknown; squad?: unknown };
  try {
    document = (JSON.parse(await fs.readFile(file, "utf8")) ?? {}) as { goal?: unknown; squad?: unknown };
  } catch (error) {
    return { ok: false, errors: [`cannot read ${file}: ${formatErrorMessage(error)}. Write it with ` + "`openclaw clawsquads export`."] };
  }
  const parsed = parseSquadProposalInput({ goal: document.goal, squad: document.squad }, { portable: true });
  if (!parsed.ok) return { ok: false, errors: parsed.errors };
  const seen = new Set<string>();
  const packages: string[] = [];
  const errors: string[] = [];
  for (const member of [parsed.squad.coordinator, ...parsed.squad.specialists]) {
    if (!member.template?.startsWith("./")) continue;
    const packageDir = path.resolve(root, member.template);
    if (path.dirname(packageDir) !== root) {
      errors.push(`${member.id}: template ${member.template} is not a package in ${root}`);
      continue;
    }
    if (!seen.has(packageDir)) {
      const isPackage = await fs.stat(path.join(packageDir, "package.json")).then((info) => info.isFile(), () => false);
      if (!isPackage) {
        errors.push(`${member.id}: no Template package at ${packageDir}`);
        continue;
      }
      seen.add(packageDir);
      packages.push(packageDir);
    }
    member.template = packageDir;
  }
  if (errors.length) return { ok: false, errors };
  return { ok: true, goal: parsed.goal, squad: parsed.squad, packages };
}

/**
 * Reads the squad an export wrote and files it as a pending proposal, so the doctor and the
 * operator's approval apply as they do to any proposed squad. A member exported as a package is
 * named by that package's path and is added from it when the proposal is approved; the import
 * changes nothing on the host.
 */
export async function importSquadExport(
  dir: string,
  deps: { store: Pick<SquadProposalStore, "put">; proposedBy?: string },
): Promise<SquadImportResult> {
  const read = await readSquadExport(dir);
  if (!read.ok) return read;
  const proposal = await deps.store.put({ goal: read.goal, squad: read.squad }, deps.proposedBy ?? "import");
  return { ok: true, proposal, packages: read.packages };
}

export type SquadExportSource = { kind: "directory" | "archive"; path: string; sha256?: string };
export type SquadExportOpened =
  | { ok: true; dir: string; source: SquadExportSource; close: (keep: boolean) => Promise<void> }
  | { ok: false; errors: string[] };

/** Archive entries that are neither the squad file nor inside a package the squad file names. */
function strayEntries(files: readonly ArchiveFile[]): string[] {
  const squadFile = files.find((file) => file.path === SQUAD_EXPORT_FILE);
  if (!squadFile) return [];
  let squad: { coordinator?: unknown; specialists?: unknown } | undefined;
  try {
    squad = (JSON.parse(squadFile.contents.toString("utf8")) as { squad?: typeof squad } | null)?.squad;
  } catch {
    return [];
  }
  const members: unknown[] = [squad?.coordinator, ...(Array.isArray(squad?.specialists) ? (squad.specialists as unknown[]) : [])];
  const packages = new Set(
    members.flatMap((member) => {
      const template = (member as { template?: unknown } | null | undefined)?.template;
      return typeof template === "string" && template.startsWith("./") ? [template.slice(2).split("/")[0]!] : [];
    }),
  );
  return files.map((file) => file.path).filter((name) => name !== SQUAD_EXPORT_FILE && !packages.has(name.split("/")[0]!));
}

/**
 * Makes an export readable as a directory. A directory is used where it is. An archive is checked
 * against `sha256` when one is given and unpacked: into `importsDir` under its digest when it is to
 * be kept, since an approved proposal adds its members from there, and into a scratch directory otherwise.
 * `close(false)` removes what this call unpacked; a folder an earlier import of the same archive left stays.
 */
type ImportOptions = { importsDir: string; sha256?: string };

export async function openSquadExport(from: string, options: ImportOptions & { keep: boolean }): Promise<SquadExportOpened> {
  const source = path.resolve(from);
  const info = await fs.stat(source).catch(() => undefined);
  if (!info) return { ok: false, errors: [`cannot read ${source}`] };
  const expected = options.sha256?.trim().toLowerCase().replace(/^sha256:/, "");
  if (expected !== undefined && !/^[0-9a-f]{64}$/.test(expected)) {
    return { ok: false, errors: ["--sha256 takes the 64 hex characters of the archive's sha256"] };
  }
  if (info.isDirectory()) {
    if (expected) return { ok: false, errors: [`--sha256 checks an archive, and ${source} is a directory`] };
    return { ok: true, dir: source, source: { kind: "directory", path: source }, close: async () => undefined };
  }
  if (!info.isFile()) return { ok: false, errors: [`${source} is not a regular archive file`] };
  let bytes: Buffer;
  try {
    const folder = await memberFolder(path.dirname(source), { maxBytes: MAX_SQUAD_ARCHIVE_BYTES });
    bytes = await folder.readBytes(path.basename(source));
  } catch (error) {
    return { ok: false, errors: [`cannot read ${source}: ${formatErrorMessage(error)}`] };
  }
  const read = readSquadArchive(bytes);
  if (!read.ok) return read;
  if (expected && expected !== read.sha256) return { ok: false, errors: [`the archive's sha256 is ${read.sha256}, not ${expected}`] };
  const stray = strayEntries(read.files);
  if (stray.length) {
    return { ok: false, errors: [`not part of the squad: ${stray.join(", ")}. A squad archive holds ${SQUAD_EXPORT_FILE} and its members' packages only.`] };
  }
  const remove = (dir: string) => fs.rm(dir, { recursive: true, force: true });
  const archiveSource = { kind: "archive" as const, path: source, sha256: read.sha256 };
  const destination = options.keep ? path.join(options.importsDir, read.sha256) : undefined;
  let unpacked: string | undefined;
  try {
    if (destination) {
      const prior = await fs.lstat(destination).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
      if (prior) {
        if (!prior.isDirectory()) throw new Error(`archive destination is not a directory: ${destination}`);
        const folder = await memberFolder(destination, { maxBytes: MAX_SQUAD_ARCHIVE_BYTES });
        const entries = await filesUnder(folder, destination, destination);
        const expected = new Map(archiveEntries(read.files).map((file) => [file.path, file.sha256]));
        if (entries.length !== expected.size || entries.some((file) => expected.get(file.path) !== file.sha256)) {
          throw new Error(`previously imported files differ from the archive: ${destination}`);
        }
        return { ok: true, dir: destination, source: archiveSource, close: async () => undefined };
      }
      await fs.mkdir(options.importsDir, { recursive: true });
    }
    unpacked = await fs.mkdtemp(destination ? path.join(options.importsDir, ".unpacking-") : path.join(os.tmpdir(), "clawsquads-import-"));
    await writeArchiveFiles(read.files, unpacked);
    if (destination) await fs.rename(unpacked, destination);
  } catch (error) {
    if (unpacked) await remove(unpacked);
    return { ok: false, errors: [`cannot unpack ${source}: ${formatErrorMessage(error)}`] };
  }
  const dir = destination ?? unpacked;
  return {
    ok: true,
    dir,
    source: archiveSource,
    close: async (keep) => {
      if (!destination || !keep) await remove(dir);
    },
  };
}

/** Serializes filing and cleanup so another import cannot reuse packages before filing succeeds. */
export function importSquadSource(
  from: string,
  options: ImportOptions & { store: Pick<SquadProposalStore, "put"> },
): Promise<SquadImportResult | { ok: false; errors: string[]; sourceError: true }> {
  return withWriteLock(path.join(path.dirname(options.importsDir), ".archive-import"), async () => {
    const opened = await openSquadExport(from, { ...options, keep: true });
    if (!opened.ok) return { ...opened, sourceError: true };
    let keep = false;
    try {
      const result = await importSquadExport(opened.dir, { store: options.store });
      keep = result.ok;
      return result;
    } finally {
      await opened.close(keep);
    }
  });
}

export type SquadExportReview =
  | { ok: true; goal: string; squad: ProposalSquad; packages: string[]; files: ArchiveEntry[] }
  | { ok: false; errors: string[] };

async function filesUnder(folder: MemberFolder, root: string, dir: string): Promise<ArchiveEntry[]> {
  const found: ArchiveEntry[] = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...(await filesUnder(folder, root, full)));
    } else if (entry.isFile()) {
      const relative = path.relative(root, full).split(path.sep).join("/");
      const contents = await folder.readBytes(relative);
      found.push({ path: relative, bytes: contents.length, sha256: sha256Hex(contents) });
    } else {
      throw new Error(`not a regular file or directory: ${full}`);
    }
  }
  return found;
}

/** What an import of this directory would file: the squad, and every file it brings with its size and digest. Nothing is written. */
export async function reviewSquadExport(dir: string): Promise<SquadExportReview> {
  const root = path.resolve(dir);
  const read = await readSquadExport(root);
  if (!read.ok) return read;
  const folder = await memberFolder(root, { maxBytes: MAX_SQUAD_ARCHIVE_BYTES });
  const squadFile = await folder.readBytes(SQUAD_EXPORT_FILE);
  const files: ArchiveEntry[] = [{ path: SQUAD_EXPORT_FILE, bytes: squadFile.length, sha256: sha256Hex(squadFile) }];
  for (const packageDir of read.packages) files.push(...(await filesUnder(folder, root, packageDir)));
  for (const member of [read.squad.coordinator, ...read.squad.specialists]) {
    if (member.template && read.packages.includes(member.template)) member.template = `./${path.relative(root, member.template)}`;
  }
  return { ok: true, goal: read.goal, squad: read.squad, packages: read.packages.map((packageDir) => `./${path.relative(root, packageDir)}`), files };
}
