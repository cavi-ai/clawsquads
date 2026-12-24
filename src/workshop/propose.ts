// Pure helpers for the team learning loop: the deterministic draft for a project skill, the prompt
// that asks a member to record what it learned through its own `skill_workshop` tool, and the argv
// for the host's Workshop CLI (`changes`, `restore`). No side effects here — panel-actions.ts runs
// the agent turn and shells the CLI.
import { z } from "zod";

export type ProposalOutcome = {
  status: string;
  tokens?: number;
  durationMs?: number;
};

export type BuildProposalDraftInput = {
  cardTitle: string;
  goal: string;
  evidence: string;
  outcome: ProposalOutcome;
};

/** Deterministic markdown: the same input always serializes to the same bytes. */
export function buildProposalDraft(input: BuildProposalDraftInput): string {
  const { cardTitle, goal, evidence, outcome } = input;
  const outcomeLines = [
    `- status: ${outcome.status}`,
    ...(outcome.tokens !== undefined ? [`- tokens: ${outcome.tokens}`] : []),
    ...(outcome.durationMs !== undefined ? [`- durationMs: ${outcome.durationMs}`] : []),
  ];
  return [
    `# ${cardTitle}`,
    "",
    "## Goal",
    "",
    goal,
    "",
    "## Evidence",
    "",
    evidence,
    "",
    "## Outcome",
    "",
    ...outcomeLines,
    "",
  ].join("\n");
}

export type TeachPromptInput = {
  cardId: string;
  cardTitle: string;
  cardStatus: string;
  goal: string;
  evidence: string;
  /** An existing skill to patch. */
  skill?: string;
  /** A skill to create. */
  newSkill?: { name: string; description: string };
};

/** What the member replies after its `skill_workshop` call. */
export const teachReplySchema = z
  .object({
    skill: z.string().min(1),
    action: z.enum(["created", "patched", "unchanged"]),
    summary: z.string(),
  })
  .strip();

export type TeachReply = z.infer<typeof teachReplySchema>;

/** The one agent turn behind Teach: the member records what the done card taught it. */
export function buildTeachPrompt(input: TeachPromptInput): string {
  const { cardId, cardTitle, cardStatus, goal, evidence, skill, newSkill } = input;
  const target = newSkill
    ? `Create a new skill named ${JSON.stringify(newSkill.name)} (description: ${JSON.stringify(newSkill.description)}) with the skill_workshop tool.`
    : `Patch your skill ${JSON.stringify(skill)} with the skill_workshop tool.`;
  return [
    `You finished the Workboard card ${JSON.stringify(cardTitle)} (${cardId}, status ${cardStatus}). Record what it taught you as reusable instructions.`,
    "",
    target,
    `Pass a short \`reason\` that names card ${cardId}.`,
    'Call skill_workshop directly if it is among your tools. Otherwise call the tool_call tool with {"id":"skill_workshop","args":{...}}, where args holds the skill_workshop parameters.',
    "Reply with the JSON object only after the skill_workshop call has returned.",
    "",
    "Goal:",
    goal,
    "",
    "Evidence:",
    evidence,
    "",
    'Reply with one JSON object: {"skill":"<skill name>","action":"created"|"patched"|"unchanged","summary":"<one line>"}. Use "unchanged" if there is nothing durable to record.',
  ].join("\n");
}

/** argv for `openclaw skills workshop changes --agent <member> --limit <n> --json`. */
export function workshopChangesArgs(member: string, limit: number): string[] {
  return ["skills", "workshop", "changes", "--agent", member, "--limit", String(limit), "--json"];
}
