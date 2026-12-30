// Pure graph math for squad workflows: steps with `needs` edges, layered into waves.
//
// Workboard's gateway method accepts a card's dependencies (`parents`) but the `workboard create` CLI
// has no such flag, so a workflow's steps are ordered here, over a structural input type rather
// than the manifest schema: `computeWaves` lays them out wave by wave so `workflow-start` (control-ui/panel-actions.ts)
// creates every parent before the child that names it. The doctor's cycle/dangling-needs rules use
// the same helpers over the same steps, so authoring and execution never disagree about the graph.
//
// Contract for a cyclic graph: `computeWaves` throws rather than looping, hanging, or silently
// dropping steps. Callers that want the cycle itself for a message call `findWorkflowCycle`
// separately — `computeWaves` only needs to know that progress stalled, not describe why.
//
// `computeWaves` expects distinct step ids; validate with `findDuplicateStepIds` first. Duplicate
// ids are deduplicated by keeping the last occurrence, so the function never hangs, but the result
// is not meaningful until the caller has resolved the duplicates. A `needs` id with no matching step
// is treated as already satisfied for layering purposes — that keeps a dangling reference from
// stalling every wave after it — but it is still a real authoring error, surfaced separately by
// `findDanglingNeeds`.
import type { SquadManifest, SquadWorkflowStep } from "../manifest/squad-manifest.js";
import { artifactName, HANDOFF_INSTRUCTION, INTERNAL_BOARD_HANDOFF_INSTRUCTION, textArtifacts } from "../workflow/artifacts.js";
export { computeWaves, findDanglingNeeds, findWorkflowCycle, type WorkflowStep } from "../tab-rules/workflow-waves.js";

/** The first line of a lane step's card: who does the step and the call that starts it. */
export const laneLine = (id: string, native = true) =>
  `Lane: the lane ${id} does this step, not you. Call sessions_spawn once with label exactly "eph:${id}". The lane sees only the task you write, not this card: say what to make, give it every input (a full path it can read, or the text) and the full path for each output, and ask it to reply with the paths it wrote. ` +
  (native ? "Leave this line, your card id and your claim token out of the task. " : "Leave this line and your card id out of the task. ") +
  "Wait for the lane to report back (sessions_yield for announcing spawns, or agents_wait / awaited agents.run when using collect: true; never poll or sessions_send to a collector), check what it made against the rest of this card" +
  (native
    ? ", then call workboard_complete. If the spawn is refused or the lane cannot do the step, call workboard_block with the reason; do not do the step yourself."
    : " and deliver its result. If the spawn is refused or the lane cannot do the step, report the block instead of doing the step yourself.");
const LANE_HANDOFF_LINE = "Lane handoff: you read the inputs and attach the outputs, because the lane cannot. Put the input text in the lane's task and attach what it returns.";
const contextLine = (id: string, native: boolean) =>
  `Consult ${id} for private context only. You own this step. Read the inputs yourself. Call sessions_spawn with label exactly "eph:${id}". Send only a focused question and any decisions explicitly approved for storage. Ask for relevant approved conclusions or an empty result, without further delegation. Never send any child this card, its id${native ? ", your claim token" : ""} or private notes. Wait for the reply without polling. Call any named specialist directly. Do the work, verify and deliver the outputs yourself` +
  (native ? ", then call workboard_complete. If a required check is blocked, call workboard_block with the reason." : ". Report any blocked check and its reason.");
const LANE_LINE = /^Lane: the lane ([a-z0-9][a-z0-9-]*) does this step, not you\. Call sessions_spawn once with label exactly "eph:\1"\. /;
const CONTEXT_LINE = /^Consult (\S+) for private context only\. /;
const SAVED_PROFILE_LINE = /^Profile: spawn eph:(\S+)\s*$/;

/** Native cards use the transfer flag. Internal cards have no claim even on a shared filesystem. */
export type HandoffInstructionMode = boolean | "internal" | "internal-shared";

/** Workboard notes shared by the panel and Lobster exports. */
export function formatStepCardNotes(step: SquadWorkflowStep, manifest?: SquadManifest, handoff: HandoffInstructionMode = Boolean(manifest?.sandbox.enabled && manifest.sandbox.backend === "openshell"), workflowDir?: string): string | undefined {
  const lines: string[] = [];
  const native = typeof handoff === "boolean";
  const portable = manifest && (handoff === true || handoff === "internal");
  const describe = (values: string[]) => portable
    ? values.map((value) => artifactName(manifest, value.replace(/\/$/, "")) ?? value).join(", ")
    : values.join(", ");
  // First on the card: the runner reads who does the step, and how to start it, before the work.
  const context = step.ephemeralMode === "context";
  if (step.ephemeral) lines.push(context ? contextLine(step.ephemeral, native) : laneLine(step.ephemeral, native));
  if (!portable && workflowDir) lines.push(`Workflow folder: ${workflowDir} (briefs/, inputs/, runs/)`);
  if (step.notes) lines.push(step.notes);
  if (step.inputs?.length) lines.push(`Inputs: ${describe(step.inputs)}`);
  if (step.outputs?.length) lines.push(`Outputs: ${describe(step.outputs)}`);
  if (portable && (step.inputs?.length || step.outputs?.length)) {
    lines.push(handoff === "internal" ? INTERNAL_BOARD_HANDOFF_INSTRUCTION : HANDOFF_INSTRUCTION);
    if (step.ephemeral && !context) lines.push(native ? LANE_HANDOFF_LINE : "Lane handoff: read the inputs yourself, send their contents to the lane and publish its outputs with squad_handoff.");
    const required = textArtifacts(manifest, step.outputs);
    if (required.length) lines.push("Required attachments: " + required.join(", "));
  }
  if (step.check) lines.push(`Verify: ${step.check}`);
  return lines.length ? lines.join("\n") : undefined;
}

/** A card's notes read back into the parts `formatStepCardNotes` writes: the words, then what the step spawns, reads, writes and checks. */
export type StepCardBrief = { text: string; profile?: string; ephemeralMode?: SquadWorkflowStep["ephemeralMode"]; workflowDir?: string; inputs?: string[]; outputs?: string[]; check?: string };

export function parseStepCardNotes(notes: string): StepCardBrief {
  const text: string[] = [];
  const brief: StepCardBrief = { text: "" };
  const files = (value: string) => value.split(",").map((item) => item.trim()).filter(Boolean);
  for (const line of notes.split("\n")) {
    const context = CONTEXT_LINE.exec(line)?.[1];
    if (context && (line === contextLine(context, true) || line === contextLine(context, false))) {
      brief.profile = context;
      brief.ephemeralMode = "context";
      continue;
    }
    const wfDir = /^Workflow folder: (.+) \(briefs\/, inputs\/, runs\/\)$/.exec(line)?.[1];
    if (wfDir) {
      brief.workflowDir = wfDir.trim();
      continue;
    }
    const profile = LANE_LINE.exec(line)?.[1] ?? SAVED_PROFILE_LINE.exec(line)?.[1];
    const field = /^(Inputs|Outputs|Verify): (.+)$/.exec(line);
    if (profile) brief.profile = profile;
    else if (field?.[1] === "Inputs") brief.inputs = files(field[2]!);
    else if (field?.[1] === "Outputs") brief.outputs = files(field[2]!);
    else if (field?.[1] === "Verify") brief.check = field[2]!.trim();
    else text.push(line);
  }
  brief.text = text.join("\n").trim();
  return brief;
}
