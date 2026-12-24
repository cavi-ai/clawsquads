import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { errorSummary } from "../data/error-summary.js";
import type { LiveSource } from "../data/live-data.js";
import type { LibraryPage, LibraryWiki, WikiReader } from "../library/library-data.js";
import { readObsidianLibraryPage } from "../library/obsidian-library.js";
import { listFirstClassMembers, type SquadManifest } from "../../manifest/squad-manifest.js";
import { OBSIDIAN_VAULT_ADAPTER_ID } from "../../memory/adapters/obsidian-vault-adapter.js";
import { readWikiPageBody, readWikiSlice, resolveWikiVault, vaultPathForAgent, type WikiPage, type WikiSlice } from "../../library/wiki-vault.js";
import { fail, failureText, type Failure } from "../../values.js";

/** Sorts pages the same way `readWikiSlice` does: updated-at desc (missing last), then by path —
 * needed again here because merging per-agent slices (below) re-sorts the concatenation. */
function byUpdatedAtDescThenPath(a: WikiPage, b: WikiPage): number {
  if (a.updatedAt && b.updatedAt) {
    if (a.updatedAt !== b.updatedAt) return a.updatedAt < b.updatedAt ? 1 : -1;
  } else if (a.updatedAt || b.updatedAt) {
    return a.updatedAt ? -1 : 1;
  }
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

/** Agent-scope vault: one `readWikiSlice` ran per agent id against that agent's own vault
 * directory, so there is no single slice — this combines them into one. Pages are concatenated,
 * then re-sorted and capped at the same default `readWikiSlice` uses; `total`/`shown`/`skipped`
 * are summed across the per-agent slices, `shown` is what survived the cap, and `agents` counts are
 * added together. */
function mergeAgentWikiSlices(slices: WikiSlice[]): WikiSlice {
  const agents: Record<string, number> = {};
  for (const slice of slices) {
    for (const [id, count] of Object.entries(slice.agents)) agents[id] = (agents[id] ?? 0) + count;
  }
  const pages = slices.flatMap((s) => s.pages).sort(byUpdatedAtDescThenPath).slice(0, 400);
  return {
    pages,
    total: slices.reduce((n, s) => n + s.total, 0),
    shown: pages.length,
    skipped: slices.reduce((n, s) => n + s.skipped, 0),
    agents,
  };
}

function agentWikiPage(id: string, page: WikiPage): LibraryPage {
  return { ...page, path: `${id}/${page.path}`, vaultAgentId: id };
}

/** How long a wiki read is given before the source degrades to `ok: false` — same discipline (and
 * duration) as live-data's per-source timeout. */
const WIKI_READ_TIMEOUT_MS = 10_000;

/** Runs `work`, wrapping its outcome (or a timeout) into a `LiveSource`, exactly like live-data's
 * own (unexported) `source()` helper. */
async function timedSource<T>(work: () => Promise<T>): Promise<LiveSource<T>> {
  const started = Date.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    const data = await Promise.race([
      work(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${WIKI_READ_TIMEOUT_MS}ms`)), WIKI_READ_TIMEOUT_MS);
      }),
    ]);
    return { ok: true, data, ms: Date.now() - started };
  } catch (error) {
    const reason = formatErrorMessage(error);
    return { ok: false, reason, errorSummary: errorSummary("wiki", reason), ms: Date.now() - started };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The `WikiReader` library-data.ts calls with the squad's agent ids: resolves the vault location
 * from the host config, reads one slice for a global-scope vault or merges one per-agent slice for
 * an agent-scope vault, and never throws past the `LiveSource` boundary — an unconfigured or
 * unreachable vault degrades to `ok: false` instead of failing the whole LIBRARY snapshot. */
export function readWikiFor(hostConfig: () => unknown): WikiReader {
  return (agentIds: string[]) =>
    timedSource(async (): Promise<LibraryWiki> => {
      const location = resolveWikiVault(hostConfig());
      if (!location.ok) throw new Error(failureText(location));
      if (location.scope === "global") {
        const slice = await readWikiSlice(location.vaultPath, { agentIds });
        return { vaultPath: location.vaultPath, scope: location.scope, mode: location.mode, ...slice };
      }
      const reads = await Promise.allSettled(agentIds.map(async (id) => {
        const slice = await readWikiSlice(vaultPathForAgent(location, id), { agentIds: [id] });
        return { ...slice, pages: slice.pages.map((page) => agentWikiPage(id, page)) };
      }));
      const slices = reads.flatMap((read) => read.status === "fulfilled" ? [read.value] : []);
      const first = reads[0];
      if (!slices.length && first?.status === "rejected") throw first.reason;
      return { vaultPath: location.vaultPath, scope: location.scope, mode: location.mode, ...mergeAgentWikiSlices(slices) };
    });
}

/** Resolve the same vault and path the Library used to list the page. */
export function readPageFor(
  hostConfig: () => unknown,
): (manifest: SquadManifest, pagePath: unknown) => Promise<{ ok: true; body: string; page: LibraryPage } | Failure> {
  return async (manifest, pagePath) => {
    if (manifest.memory?.adapter === OBSIDIAN_VAULT_ADAPTER_ID) return readObsidianLibraryPage(manifest, pagePath);
    const location = resolveWikiVault(hostConfig());
    if (!location.ok) return location;
    const memberIds = listFirstClassMembers(manifest).map((m) => m.id);
    if (location.scope === "global") {
      return readWikiPageBody(location.vaultPath, pagePath, { agentIds: memberIds });
    }
    if (typeof pagePath !== "string") return fail("page path must be a non-empty string");
    const separator = pagePath.indexOf("/");
    const id = separator > 0 ? pagePath.slice(0, separator) : "";
    if (!memberIds.includes(id)) return fail("page is not in this squad's slice");
    const result = await readWikiPageBody(vaultPathForAgent(location, id), pagePath.slice(separator + 1), { agentIds: [id] });
    return result.ok ? { ...result, page: agentWikiPage(id, result.page) } : result;
  };
}
