import { parseFrontmatter } from "../../library/wiki-vault.js";
import type { SquadManifest } from "../../manifest/squad-manifest.js";
import { configuredObsidianVault, obsidianVaultSource, openObsidianVaultNote, scanObsidianVault, type ObsidianVaultNote, type ObsidianVaultSource } from "../../memory/adapters/obsidian-vault-adapter.js";
import { errorSummary } from "../data/error-summary.js";
import type { LiveSource } from "../data/live-data.js";
import { clipSummary, readClipNote, type ClipSummary } from "../../clip/note.js";
import type { LibraryPage, LibraryWiki } from "./library-data.js";
import { fail, type Failure } from "../../values.js";

function libraryPage(note: ObsidianVaultNote): LibraryPage {
  return {
    id: note.path, path: note.path, title: note.title, kind: "concept", agentIds: ["squad"], sourceIds: [],
    links: note.links, tags: note.tags, updatedAt: note.mtime,
  };
}

const missingVault = "Set an absolute memory.vaultPath for this squad's Obsidian vault.";

export async function readObsidianLibrary(manifest: SquadManifest, now: () => number, observed?: ObsidianVaultSource | null): Promise<LiveSource<LibraryWiki>> {
  const vaultPath = configuredObsidianVault(manifest);
  if (!vaultPath) return { ok: false, reason: missingVault, errorSummary: errorSummary("wiki", missingVault), ms: 0 };
  const started = now();
  try {
    const source = observed === undefined ? await obsidianVaultSource(vaultPath) : observed;
    if (!source) throw new Error("Vault unavailable");
    // Only the Library visualization is bounded. Search covers every readable note.
    const pages = (await scanObsidianVault(source, 500)).map(libraryPage);
    const total = source.files.length;
    return {
      ok: true, ms: now() - started,
      data: { vaultPath, scope: "global", mode: "obsidian-vault", pages, total, shown: pages.length, skipped: total - pages.length, agents: {} },
    };
  } catch {
    const reason = "The Obsidian vault could not be read.";
    return { ok: false, reason, errorSummary: errorSummary("wiki", reason), ms: now() - started };
  }
}

export async function readObsidianLibraryPage(manifest: SquadManifest, pagePath: unknown): Promise<
  { ok: true; body: string; page: LibraryPage; clip?: ClipSummary } | Failure
> {
  const vaultPath = configuredObsidianVault(manifest);
  if (!vaultPath) return fail(missingVault);
  if (typeof pagePath === "string") {
    const note = await openObsidianVaultNote(vaultPath, pagePath).catch(() => undefined);
    if (note) {
      const clip = readClipNote(note.content);
      return { ok: true, body: parseFrontmatter(note.content.replace(/\r\n/g, "\n")).body, page: libraryPage(note), ...(clip ? { clip: clipSummary(clip) } : {}) };
    }
  }
  return fail("The Obsidian note could not be read.");
}
