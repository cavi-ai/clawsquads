// The squad section ClawSquads keeps in a member's own AGENTS.md and IDENTITY.md, so the agent reads
// that it belongs to a squad in every session. `up` writes it; disbanding the squad removes it.
import path from "node:path";
import { FsSafeError } from "openclaw/plugin-sdk/security-runtime";
import { memberFolder } from "../../host/member/member-folder.js";
import { listFirstClassMembers, type SquadFirstClassMember, type SquadManifest } from "../../manifest/squad-manifest.js";
import { isDirectorRole } from "../director-profiles.js";
import { profilesForCaller } from "../ephemeral/ephemeral-profile.js";
import { MEMBER_SKILL_NAME, MEMBER_SKILL_PATH, memberSkillSquadId, skillFrontmatterName } from "./member-skill.js";

export const MEMBER_NOTE_FILES = ["AGENTS.md", "IDENTITY.md"] as const;
export type MemberNoteFile = (typeof MEMBER_NOTE_FILES)[number];

/** IDENTITY.md may carry an avatar as a data URL: the host's own cap, plus room for the section. */
const NOTE_MAX_BYTES = 5 * 1024 * 1024;
const MAX_IDS_SHOWN = 24;
const MAX_LABEL_CHARS = 80;

const beginMark = (squadId: string) => `<!-- clawsquads:squad:${squadId}:begin -->`;
const endMark = (squadId: string) => `<!-- clawsquads:squad:${squadId}:end -->`;
const ADDED_LINE_END = "<!-- clawsquads:added-line-end -->";

/** One line of manifest text, safe between the markers. */
function label(value: string | undefined): string {
  const flat = (value ?? "").replace(/<!--|-->/g, "").replace(/[\s\x00-\x1f\x7f-\x9f]+/g, " ").trim();
  return flat.length > MAX_LABEL_CHARS ? `${flat.slice(0, MAX_LABEL_CHARS - 1)}…` : flat;
}

function idList(ids: readonly string[]): string {
  const shown = ids.slice(0, MAX_IDS_SHOWN).map((id) => `\`${id}\``).join(", ");
  return ids.length > MAX_IDS_SHOWN ? `${shown} and ${ids.length - MAX_IDS_SHOWN} more` : shown;
}

/** The text between the markers for each file, as the squad stands in `manifest`. */
export function renderMemberNote(manifest: SquadManifest, member: SquadFirstClassMember): Record<MemberNoteFile, string> {
  const squadName = label(manifest.name) || manifest.id;
  const role = label(member.role);
  const isCoordinator = member.tier === "coordinator";
  const others = listFirstClassMembers(manifest).filter((entry) => entry.id !== member.id).map((entry) => entry.id);
  const lanes = profilesForCaller(manifest, member.id).map((ephemeral) => ephemeral.id);
  const isDomainDirector = !isCoordinator && (isDirectorRole(member.role) || Boolean(member.domain)) && lanes.length > 0;
  const laneLine = lanes.length
    ? isDomainDirector
      ? `- **Director delegation rule:** Plan, consult your routing matrix, and spawn isolated lanes via \`sessions_spawn(label="eph:<id>")\` — you do NOT have access to MCPs or lane execution tools. Lanes: ${idList(lanes)}.`
      : `- Delegate task-scoped work to lanes via \`sessions_spawn(label="eph:<id>")\`: ${idList(lanes)}.`
    : undefined;
  const displayName = label(member.identity?.name);
  const hasDistinctName = Boolean(displayName && displayName !== member.id);
  const whoAmI = hasDistinctName ? `${displayName} (\`${member.id}\`)` : `\`${member.id}\``;
  const agents = [
    `## Squad: ${squadName}`,
    "",
    `You are ${whoAmI}, ${isCoordinator ? "the coordinator" : "a specialist"} of the \`${manifest.id}\` squad${role ? `, working as ${role}` : ""}. ClawSquads runs this squad on your gateway.`,
    "If this session was started as a lane, follow the lane task and report back to the member who started it.",
    "",
    ...(isCoordinator ? [] : [`- Coordinator: \`${manifest.coordinator.id}\`. Bring blockers and results to it.`]),
    ...(others.length ? [`- ${isCoordinator ? "Members you coordinate" : "Other members"}: ${idList(others)}.`] : []),
    ...(laneLine ? [laneLine] : []),
    `- Squad work reaches you as Workboard cards. Read the \`${MEMBER_SKILL_NAME}\` skill (\`${MEMBER_SKILL_PATH}\`) before you act on one.`,
    "- ClawSquads keeps this section and removes it when the squad is disbanded. Leave it as it is.",
  ];
  const identity = [
    ...(hasDistinctName ? [`- **Name:** ${displayName}`] : []),
    `- **Squad:** ${squadName} (\`${manifest.id}\`), ${member.tier}${role ? `, ${role}` : ""}`,
  ];
  return { "AGENTS.md": agents.join("\n"), "IDENTITY.md": identity.join("\n") };
}

type Section = { start: number; end: number } | "none" | "damaged";

function findSection(text: string, squadId: string): Section {
  const begin = beginMark(squadId);
  const end = endMark(squadId);
  const start = text.indexOf(begin);
  const firstEnd = text.indexOf(end);
  if (start === -1 && firstEnd === -1) return "none";
  const close = start === -1 ? -1 : text.indexOf(end, start + begin.length);
  if (start === -1 || close === -1 || firstEnd < start) return "damaged";
  return { start, end: close + end.length };
}

const eolOf = (text: string) => (text.includes("\r\n") ? "\r\n" : "\n");

/**
 * `text` with the squad's section set to `body`: replaced in place when it is there, added at the end
 * when it is not. Undefined when only one of the two markers is left, so nothing is guessed.
 */
export function applyMemberNote(text: string, squadId: string, body: string): string | undefined {
  const section = findSection(text, squadId);
  if (section === "damaged") return undefined;
  const eol = eolOf(text);
  const begin = beginMark(squadId);
  const addedLineEnd = section === "none" ? text.length > 0 && !text.endsWith(eol)
    : text.startsWith(begin + eol + ADDED_LINE_END + eol, section.start);
  const block = [begin, ...(addedLineEnd ? [ADDED_LINE_END] : []), ...body.split("\n"), endMark(squadId)].join(eol);
  if (section !== "none") return text.slice(0, section.start) + block + text.slice(section.end);
  const gap = text.length === 0 ? "" : text.endsWith(eol) ? eol : eol + eol;
  return text + gap + block + eol;
}

/** `text` without the squad's section and the blank line that set it apart; undefined when damaged. */
export function stripMemberNote(text: string, squadId: string): string | undefined {
  const eol = eolOf(text);
  let out = text;
  for (;;) {
    const section = findSection(out, squadId);
    if (section === "damaged") return undefined;
    if (section === "none") return out;
    let before = out.slice(0, section.start);
    let after = out.slice(section.end);
    if (after.startsWith(eol)) after = after.slice(eol.length);
    if (before.endsWith(eol + eol)) {
      const addedLineEnd = out.startsWith(beginMark(squadId) + eol + ADDED_LINE_END + eol, section.start);
      before = before.slice(0, -eol.length * (addedLineEnd ? 2 : 1));
    }
    out = before + after;
  }
}

export type MemberNoteOutcome = {
  file: MemberNoteFile | typeof MEMBER_SKILL_PATH;
  state: "written" | "removed" | "unchanged" | "absent" | "refused";
  reason?: string;
};

type Folder = Awaited<ReturnType<typeof memberFolder>>;

async function readOrUndefined(folder: Folder, file: string): Promise<string | undefined> {
  return folder.readText(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "not-found" || error.code === "ENOENT") return undefined;
    throw error;
  });
}

async function editNoteFiles(
  workspace: string,
  squadId: string,
  next: (file: MemberNoteFile, text: string) => string | undefined,
  changed: "written" | "removed",
): Promise<MemberNoteOutcome[]> {
  const outcomes: MemberNoteOutcome[] = [];
  for (const file of MEMBER_NOTE_FILES) {
    try {
      const folder = await memberFolder(workspace, { maxBytes: NOTE_MAX_BYTES });
      const text = await readOrUndefined(folder, file);
      if (text === undefined) {
        outcomes.push({ file, state: "absent" });
        continue;
      }
      const edited = next(file, text);
      if (edited === undefined) {
        outcomes.push({ file, state: "refused", reason: `${file} holds a broken ${squadId} squad section; left untouched` });
      } else if (edited === text) {
        outcomes.push({ file, state: "unchanged" });
      } else {
        await folder.write(file, edited);
        outcomes.push({ file, state: changed });
      }
    } catch (error) {
      if (!(error instanceof FsSafeError) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      outcomes.push({ file, state: "refused", reason: `${file} was not changed: ${(error as Error).message}` });
    }
  }
  return outcomes;
}

/**
 * Writes the squad section into the AGENTS.md and IDENTITY.md the workspace already has. A missing
 * file is left missing: the host seeds both, and a file made here would stop that.
 */
export function writeMemberNotes(workspace: string, manifest: SquadManifest, member: SquadFirstClassMember): Promise<MemberNoteOutcome[]> {
  const note = renderMemberNote(manifest, member);
  return editNoteFiles(workspace, manifest.id, (file, text) => applyMemberNote(text, manifest.id, note[file]), "written");
}

/** Takes the squad section back out of both files; everything else in them stays byte for byte. */
export function removeMemberNotes(workspace: string, squadId: string): Promise<MemberNoteOutcome[]> {
  return editNoteFiles(workspace, squadId, (_file, text) => stripMemberNote(text, squadId), "removed");
}

/** Removes the member skill this plugin wrote for `squadId`; another squad's or a foreign SKILL.md stays. */
export async function removeMemberSkill(workspace: string, squadId: string): Promise<MemberNoteOutcome> {
  const file = MEMBER_SKILL_PATH;
  try {
    const folder = await memberFolder(workspace, { maxBytes: NOTE_MAX_BYTES });
    const text = await readOrUndefined(folder, file);
    if (text === undefined) return { file, state: "absent" };
    if (skillFrontmatterName(text) !== MEMBER_SKILL_NAME || memberSkillSquadId(text) !== squadId) {
      return { file, state: "unchanged", reason: `${file} is not the ${squadId} squad's skill; left untouched` };
    }
    await folder.remove(file);
    const skillDir = path.posix.dirname(file);
    if ((await folder.list(skillDir)).length === 0) await folder.remove(skillDir);
    return { file, state: "removed" };
  } catch (error) {
    if (!(error instanceof FsSafeError) && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return { file, state: "refused", reason: `${file} was not removed: ${(error as Error).message}` };
  }
}
