import path from "node:path";
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import { z } from "zod";
import { askAgentForJson } from "../../../runners/ask-coordinator.js";
import { commandErrorMessage } from "../../../runners/claws-add-runner.js";
import { createGatewayRpcCaller } from "../../../runners/gateway-rpc.js";
import { parseJsonOutput } from "../../../cli/cli-output.js";
import { listFirstClassMembers, listProjects, squadEphemeralSchema, type SquadManifest } from "../../../manifest/squad-manifest.js";
import { buildProposalDraft, buildTeachPrompt, teachReplySchema, workshopChangesArgs, type TeachPromptInput } from "../../../workshop/propose.js";
import { readSkillChanges, skillUndoMode } from "../../data/views/skill-change-view.js";
import { str, strArray } from "../../../actions/helpers.js";
import type { PanelActionDeps, PanelActionResult } from "../../../actions/types.js";

const PROJECT_SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

// Validating a scan-propose reply against the full squadEphemeralSchema would let a coordinator silently grant itself `sharedRoots` (host mount roots) or `tools.allow/deny`
// (tool grants) — real privileges the approval screen (panel-app.ts's scanEphemeralPreviewMarkup)
// never renders, so the operator would approve them blind. The coordinator is proposing a specialist's
// PURPOSE here, never its privileges: SCAN_PROPOSAL_FIELD_MASK is the one place that says which
// fields that is, and both the wire schema and the runtime strip below derive from it so they
// cannot drift apart — extend it (and scanEphemeralPreviewMarkup, in lockstep) if the preview ever
// renders another field.
const SCAN_PROPOSAL_FIELD_MASK = {
  id: true,
  purpose: true,
  skills: true,
  model: true,
  thinking: true,
} as const;

/** squadEphemeralSchema narrowed to SCAN_PROPOSAL_FIELD_MASK's keys. `.strip()` (rather than the
 * `.strict()` picked shape would otherwise inherit) means a reply that also carries sharedRoots or
 * tools still parses — those keys are dropped, not treated as a validation failure — so one
 * disallowed key from the coordinator never fails an otherwise-good proposal outright. */
const scanProposalEphemeralSchema = squadEphemeralSchema.pick(SCAN_PROPOSAL_FIELD_MASK).strip();

// askAgentForJson parses the agent's reply with cli-output.ts's parseJsonOutput, which only ever
// finds a top-level JSON *object* (it slices from the first "{"). A bare top-level array reply
// would parse as garbage, so the agent is asked for one object wrapping the array.
const scanProposalSchema = z.object({ ephemerals: z.array(scanProposalEphemeralSchema).max(64) }).strict();

/** Defense in depth: rebuilds each parsed ephemeral from SCAN_PROPOSAL_FIELD_MASK alone,
 * even though scanProposalEphemeralSchema's `.pick()` should already have dropped anything else —
 * so a later edit to that schema (e.g. swapping `.strip()` for `.passthrough()`) still cannot let
 * sharedRoots/tools reach the client through this action without also touching this function and
 * the mask above. */
function toSafeScanProposalEphemeral(
  ephemeral: z.infer<typeof scanProposalEphemeralSchema>,
): z.infer<typeof scanProposalEphemeralSchema> {
  const out = {} as Record<string, unknown>;
  for (const key of Object.keys(SCAN_PROPOSAL_FIELD_MASK)) {
    if (key in ephemeral) out[key] = (ephemeral as Record<string, unknown>)[key];
  }
  return out as z.infer<typeof scanProposalEphemeralSchema>;
}

export async function runScanPropose(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>): Promise<PanelActionResult> {
  const skills = (strArray(args.skills) ?? []).map((skill) => skill.trim()).filter(Boolean);
  if (!skills.length) {
    return { ok: false, errors: ["scan-propose needs skills"] };
  }
  // SCAN SKILLS runs for any lead, so the ask goes to the lead whose workspace was scanned — never
  // to an agent outside the squad.
  const lead = typeof args.lead === "string" && args.lead !== "" ? args.lead : manifest.coordinator.id;
  if (!listFirstClassMembers(manifest).some((member) => member.id === lead)) {
    return { ok: false, errors: ["scan-propose lead must be a squad member"] };
  }
  const prompt =
    `Turn each of these workspace skills into a well-formed ephemeral spawn profile for squad ` +
    `${JSON.stringify(manifest.id)}: ${skills.join(", ")}.\n\n` +
    `Reply with one JSON object, every key and string double-quoted, in exactly this shape:\n` +
    `{"ephemerals":[{"id":"skill-name-specialist","purpose":"One sentence on what it is for.","skills":["skill-name"]}]}\n` +
    `Rules: exactly one entry per skill listed above, and nothing else; "skills" holds that one skill's ` +
    `exact name. Every id is lower-kebab (a-z, 0-9, dashes, no leading dash), at most 48 characters. ` +
    `"purpose" is at most 280 characters. Optional "model" is a model key string; optional "thinking" ` +
    `is one of "off", "low", "medium", "high". Leave a key out rather than setting it to null.`;
  // A PROPOSAL only — see this file's header. Nothing is written here.
  const result = await askAgentForJson(
    { run: deps.run },
    { agentId: lead, squadId: manifest.id, purpose: "scan", prompt, schema: scanProposalSchema },
  );
  if (!result.ok) {
    return { ok: false, errors: result.errors, sessionKey: result.sessionKey };
  }
  return { ok: true, proposal: result.data.ephemerals.map(toSafeScanProposalEphemeral), sessionKey: result.sessionKey };
}

export async function runWorkshopTeach(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>): Promise<PanelActionResult> {
  const cardId = str(args.cardId)?.trim();
  const member = str(args.member)?.trim();
  const goal = str(args.goal)?.trim();
  const evidence = str(args.evidence)?.trim();
  if (!cardId || !member || !goal || !evidence) {
    return { ok: false, errors: ["workshop-teach needs cardId, member, goal, evidence"] };
  }
  if (!listFirstClassMembers(manifest).some((m) => m.id === member)) {
    return { ok: false, errors: ["workshop-teach member must be a squad member"] };
  }
  const liveCards = await deps.getLiveCards();
  const card = liveCards.find((c) => c.id === cardId);
  if (!card) {
    return { ok: false, errors: [`card ${cardId} is not on board ${manifest.id}`] };
  }
  const skill = str(args.skill)?.trim();
  const newSkillName = str(args.newSkillName)?.trim();
  const newSkillDescription = str(args.newSkillDescription)?.trim();
  if (!skill && !(newSkillName && newSkillDescription)) {
    return { ok: false, errors: ["workshop-teach needs skill, or newSkillName and newSkillDescription"] };
  }

  const draft = buildProposalDraft({ cardTitle: card.title || cardId, goal, evidence, outcome: { status: card.status } });

  // A card that runs in a declared project folder teaches that project: the skill lands in the
  // project's own `.agents/skills/` (which a card run with cwd=<project> loads),
  // as a new file, and Workshop (which writes to the member's agent workspace) is not involved.
  const project = card.workspacePath ? listProjects(manifest).find((entry) => entry.path === card.workspacePath) : undefined;
  if (project) {
    const skillName = newSkillName ?? skill!;
    if (!PROJECT_SKILL_NAME_RE.test(skillName)) {
      return { ok: false, errors: [`project skill name ${JSON.stringify(skillName)} must be lowercase letters, digits and hyphens (max 64)`] };
    }
    const skillPath = path.join(project.path, ".agents", "skills", skillName, "SKILL.md");
    const description = (newSkillDescription ?? goal).replace(/\s+/g, " ").trim();
    const content = ["---", `name: ${skillName}`, `description: ${JSON.stringify(description)}`, "---", "", draft].join("\n");
    await deps.mkdir(path.dirname(skillPath));
    try {
      await deps.writeNewFile(skillPath, content);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "EEXIST") {
        return { ok: false, errors: [`${skillPath} already exists; edit it in the project instead`] };
      }
      throw error;
    }
    return { ok: true, projectSkill: { project: project.id, path: skillPath }, message: `wrote project skill ${skillName} to ${skillPath}; Workshop was not used` };
  }

  return teachMemberSkill(deps, manifest.id, member, {
    cardId, cardTitle: card.title || cardId, cardStatus: card.status, goal, evidence,
    ...(skill ? { skill } : { newSkill: { name: newSkillName!, description: newSkillDescription! } }),
  });
}

export async function teachMemberSkill(deps: Pick<PanelActionDeps, "run" | "now">, squadId: string, member: string, input: TeachPromptInput): Promise<PanelActionResult> {
  // The member records the lesson itself, through its own `skill_workshop` tool, in its own
  // dedicated teach session. Workshop applies the change at once and keeps a restorable version.
  const now = deps.now ?? Date.now;
  const startedAt = now();
  const taught = await askAgentForJson(
    { run: deps.run },
    {
      agentId: member,
      squadId,
      purpose: "teach",
      prompt: buildTeachPrompt(input),
      schema: teachReplySchema,
    },
  );
  if (!taught.ok) {
    return { ok: false, errors: taught.errors, sessionKey: taught.sessionKey };
  }
  if (taught.data.action === "unchanged") {
    return { ok: false, errors: [`${member} changed no skill: ${taught.data.summary}`], sessionKey: taught.sessionKey };
  }
  // The host's change feed, not the agent's reply, says whether a change was committed.
  const feed = await deps.run(workshopChangesArgs(member, 20));
  if (feed.code !== 0) {
    return { ok: false, errors: [commandErrorMessage(feed)], sessionKey: taught.sessionKey };
  }
  const parsed =
    parseJsonOutput<{ changes?: { skillName?: unknown; action?: unknown; summary?: unknown; versionId?: unknown; createdAtMs?: unknown }[] }>(feed.stdout) ??
    parseJsonOutput<{ changes?: { skillName?: unknown; action?: unknown; summary?: unknown; versionId?: unknown; createdAtMs?: unknown }[] }>(feed.stderr);
  const changes = (parsed?.changes ?? []).flatMap((change) =>
    change.skillName === taught.data.skill && typeof change.createdAtMs === "number" && change.createdAtMs >= startedAt
      ? [{
          skillName: change.skillName,
          action: typeof change.action === "string" ? change.action : "",
          summary: typeof change.summary === "string" ? change.summary : "",
          ...(typeof change.versionId === "string" ? { versionId: change.versionId } : {}),
        }]
      : [],
  );
  if (!changes.length) {
    return { ok: false, errors: [`${member} reported ${taught.data.action} ${taught.data.skill} but Workshop recorded no change`], sessionKey: taught.sessionKey };
  }
  return { ok: true, skill: taught.data.skill, changes, sessionKey: taught.sessionKey };
}

/** Undo of the member's newest change to the skill. A skill with no earlier version to go back to (it
 * was created, or restored from the archive) is archived; any other change restores the copy the
 * host saved before it. `change` names the change the page showed as the newest: when the skill
 * has a newer one, nothing is undone. */
export async function runWorkshopUndo(deps: PanelActionDeps, manifest: SquadManifest, args: Record<string, unknown>): Promise<PanelActionResult> {
  if (args.confirm !== true) {
    return { ok: false, errors: ["workshop-undo needs confirm:true"] };
  }
  const skill = str(args.skill)?.trim();
  const member = str(args.member)?.trim();
  if (!skill || !member) {
    return { ok: false, errors: ["workshop-undo needs skill, member"] };
  }
  if (!listFirstClassMembers(manifest).some((m) => m.id === member)) {
    return { ok: false, errors: ["workshop-undo member must be a squad member"] };
  }
  const shown = str(args.change)?.trim();
  if (!shown) return { ok: false, errors: ["Choose a change before undoing it."] };
  const call = deps.callGateway ?? createGatewayRpcCaller({ run: deps.run });
  const changes = await readSkillChanges(call, member, skill).catch(() => null);
  if (changes === null) {
    return { ok: false, errors: [`Not undone: the host could not list the changes to ${skill}.`] };
  }
  const [newest] = changes;
  if (newest?.id !== shown) {
    return { ok: false, errors: [`Not undone: ${skill} changed after this page read it. Its changes are read again below.`] };
  }
  const mode = skillUndoMode(newest);
  if (!mode) return { ok: false, errors: [`Not undone: the host has no saved copy for this change to ${skill}.`] };
  const target = { agentId: member, name: skill };
  try {
    const options = { scopes: ["operator.admin" as const], fallbackToCli: false };
    if (mode === "archive") {
      await call("skills.workshop.archive", {
        ...target, reason: "Undo from the squad tab", ...(newest.action === "restore" ? { undoRestoreChangeId: newest.id } : {}),
      }, options);
    } else {
      await call("skills.workshop.restore", { ...target, versionId: newest.versionId }, options);
    }
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)] };
  }
  return { ok: true, skill };
}
