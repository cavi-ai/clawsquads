// Scans every workspace a squad already owns — the shared dir and each first-class member's
// workspace — for skill directories that are not yet declared anywhere in the manifest. Where a
// member's workspace lives depends on its source: an agent member's is `<privateRoot>/<id>`, walked
// straight off disk; a host or template member's is whatever the host says it is, so it comes from the host's
// own `skills list --agent <id> --json` (the same answer catalog.ts's coordinator scan reads). A
// member that cannot be scanned is reported in `unscanned`, never dropped silently.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import type { Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { ClawCommandRunner } from "../../runners/claws-add-runner.js";
import { classifySkillShape, extractSkillFrontmatter } from "../../profiles/skill-shape.js";
import { listFirstClassMembers, type SquadManifest } from "../../manifest/squad-manifest.js";
import {
  classifyWorkspaceSkills,
  deriveEphemeralId,
  hasParentSegment,
  type WorkspaceSkillCandidate,
} from "./catalog.js";
import { listAgentSkills, type CatalogSkills } from "../../host/catalog/host-catalog.js";

export type EphemeralCandidate = {
  name: string;
  description?: string;
  emoji?: string;
  source: { memberId: string } | { shared: true };
  shape: "agent" | "tool" | "unsure";
  signals: string[];
  proposedEphemeral: { id: string; purpose: string; skills: string[] };
};

export type EphemeralScan = {
  candidates: EphemeralCandidate[];
  unscanned: { memberId: string; reason: string }[];
};

export type EphemeralScanDeps = {
  run: ClawCommandRunner;
  /** Shared per-agent skills reader (e.g. `createAgentSkillsCache`); defaults to `listAgentSkills`. */
  readAgentSkills?: (agentId: string) => Promise<CatalogSkills>;
  /** Reads a host workspace skill's SKILL.md by the name the host reports for it (catalog.ts's
   * `createDefaultReadSkillFile`, indexed by declared frontmatter name). */
  readFile: (workspaceDir: string, skillName: string) => Promise<string | undefined>;
  /** Told how many of the squad's workspaces (shared dir included) are scanned out of the total. */
  progress?: (done: number, total: number) => void;
  /** Longest one workspace may take before it is reported unscanned. Default SCAN_WORKSPACE_TIMEOUT_MS. */
  workspaceTimeoutMs?: number;
};

export const SCAN_WORKSPACE_TIMEOUT_MS = 60_000;
/** How many host workspaces are asked at once; each is one host CLI process. */
export const SCAN_CONCURRENCY = 3;

type Exclusions = { declared: Set<string>; firstClass: Set<string> };

function exclusionsFor(manifest: SquadManifest): Exclusions {
  const declared = new Set<string>();
  for (const ephemeral of manifest.ephemerals ?? []) {
    for (const name of ephemeral.skills ?? []) declared.add(name);
  }
  return { declared, firstClass: new Set(listFirstClassMembers(manifest).map((m) => m.id)) };
}

async function tryReadFile(filePath: string): Promise<string | undefined> {
  try {
    return await fs.readFile(filePath, "utf8");
  } catch {
    // Missing or unreadable file.
    return undefined;
  }
}

/** Walks `<dir>/skills/*` on disk. Each directory is read by its own path, and the candidate is
 * named by the SKILL.md's declared frontmatter `name` (falling back to the directory name) — the
 * name the host resolves a skill by, which need not match the directory it is filed under. */
async function scanDirectory(dir: string, source: EphemeralCandidate["source"], exclude: Exclusions): Promise<EphemeralCandidate[]> {
  let entries: Dirent[];
  try {
    entries = await fs.readdir(path.join(dir, "skills"), { withFileTypes: true });
  } catch {
    // The workspace has no skills folder.
    return [];
  }
  const candidates: EphemeralCandidate[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || hasParentSegment(entry.name)) continue;
    const content = await tryReadFile(path.join(dir, "skills", entry.name, "SKILL.md"));
    const frontmatter = content === undefined ? {} : extractSkillFrontmatter(content);
    const name = frontmatter.name ?? entry.name;
    if (hasParentSegment(name) || exclude.declared.has(name) || exclude.firstClass.has(name)) continue;
    const { shape, signals } =
      content === undefined ? { shape: "unsure" as const, signals: ["no SKILL.md found"] } : classifySkillShape(content);
    const description = frontmatter.description;
    candidates.push({
      name,
      ...(description !== undefined ? { description } : {}),
      source,
      shape,
      signals,
      proposedEphemeral: { id: deriveEphemeralId(name), purpose: (description ?? name).slice(0, 280), skills: [name] },
    });
  }
  return candidates;
}

function fromWorkspaceSkill(candidate: WorkspaceSkillCandidate, memberId: string): EphemeralCandidate {
  return { ...candidate, source: { memberId } };
}

/** One host agent's workspace skills, through the host's `skills list`. Rejects with the host's
 * reason when it cannot answer for that agent. */
async function scanHostAgent(manifest: SquadManifest, agentId: string, deps: EphemeralScanDeps): Promise<EphemeralCandidate[]> {
  const skills = await (deps.readAgentSkills ?? ((id) => listAgentSkills(deps.run, id)))(agentId);
  const list = await classifyWorkspaceSkills(skills, manifest, deps.readFile);
  return list.map((candidate) => fromWorkspaceSkill(candidate, agentId));
}

function sortByName(candidates: EphemeralCandidate[]): EphemeralCandidate[] {
  return candidates.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function reasonOf(error: unknown): string {
  return formatErrorMessage(error);
}

/** Scans the shared workspace and every first-class member's workspace for skills not yet declared
 * as an ephemeral or claimed by a first-class member id, classifying each by its SKILL.md content
 * (or "unsure" when none is found). */
export async function scanAllWorkspaceEphemerals(manifest: SquadManifest, deps: EphemeralScanDeps): Promise<EphemeralScan> {
  const exclude = exclusionsFor(manifest);
  const members = listFirstClassMembers(manifest);
  const total = members.length + 1;
  let done = 0;
  const tick = () => deps.progress?.(++done, total);
  deps.progress?.(0, total);
  const candidates = await scanDirectory(manifest.sharedDir, { shared: true }, exclude);
  tick();
  const perMember: { candidates: EphemeralCandidate[]; unscanned?: { memberId: string; reason: string } }[] = new Array(members.length);
  const timeoutMs = deps.workspaceTimeoutMs ?? SCAN_WORKSPACE_TIMEOUT_MS;
  const scanMember = async (member: (typeof members)[number]): Promise<{ candidates: EphemeralCandidate[]; unscanned?: { memberId: string; reason: string } }> => {
    try {
      const work =
        member.source === "agent"
          ? scanDirectory(path.join(manifest.privateRoot, member.id), { memberId: member.id }, exclude)
          : scanHostAgent(manifest, member.id, deps);
      return { candidates: await withTimeout(work, timeoutMs, `${member.id}: scan timed out after ${Math.round(timeoutMs / 1000)}s`) };
    } catch (error) {
      return { candidates: [], unscanned: { memberId: member.id, reason: reasonOf(error) } };
    }
  };
  let next = 0;
  const worker = async () => {
    while (next < members.length) {
      const index = next++;
      perMember[index] = await scanMember(members[index]!);
      tick();
    }
  };
  await Promise.all(Array.from({ length: Math.min(SCAN_CONCURRENCY, members.length) }, worker));
  const unscanned: EphemeralScan["unscanned"] = [];
  for (const entry of perMember) {
    candidates.push(...entry.candidates);
    if (entry.unscanned) unscanned.push(entry.unscanned);
  }
  return { candidates: sortByName(candidates), unscanned };
}

function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** Scans one host agent that is about to join the squad — the ADD wizard's Existing-agent form —
 * so its ephemerals can be added in the same save. Refuses an id that is already a first-class
 * member (Discover covers those) or that would escape a workspace directory. */
export async function scanAgentEphemerals(manifest: SquadManifest, agentId: string, deps: EphemeralScanDeps): Promise<EphemeralScan> {
  if (hasParentSegment(agentId)) {
    return { candidates: [], unscanned: [{ memberId: agentId, reason: "agent id would escape the workspace directory" }] };
  }
  if (exclusionsFor(manifest).firstClass.has(agentId)) {
    return { candidates: [], unscanned: [{ memberId: agentId, reason: `${agentId} is already a member of ${manifest.id}` }] };
  }
  try {
    return { candidates: sortByName(await scanHostAgent(manifest, agentId, deps)), unscanned: [] };
  } catch (error) {
    return { candidates: [], unscanned: [{ memberId: agentId, reason: reasonOf(error) }] };
  }
}
