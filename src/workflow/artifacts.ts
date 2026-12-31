import type { WorkboardPort } from "../host/host-port.js";
import { usesOpenShell, usesOpenShellHandoff } from "../host/host-sandbox.js";
import { listFirstClassMembers, listSharedMembers, listWorkflows, type SquadManifest, type SquadWorkflow } from "../manifest/squad-manifest.js";
import { matchesTool } from "../squad/member-tool-policy.js";
import { authorizedSharedHome, type SquadRegistry } from "../squad/squad-registry.js";
import { resolveBoardAdapter, resolveBoardAdapterId } from "../workboard/adapters/index.js";
import { artifactName, textArtifacts, transferNames } from "./artifact-names.js";

export { artifactName, referenceArtifacts, textArtifacts, transferNames } from "./artifact-names.js";

/** True when a squad uses direct/internal execution where Workboard attachment handoffs are unnecessary. */
export function usesInternalHandoff(manifest: SquadManifest, hostConfig?: unknown, workflow?: Pick<SquadWorkflow, "engine">): boolean {
  const isDirect = workflow
    ? (workflow.engine ?? manifest.workflowEngine) === "direct"
    : manifest.workflowEngine === "direct" && !listWorkflows(manifest).some((wf) => wf.engine && wf.engine !== "direct");
  return resolveBoardAdapterId(manifest, hostConfig ?? {}) === "internal" || isDirect;
}

/** Setup files describe intended sharing. Only the per-turn context can confirm a Docker bind. */
export function handoffGuidance(manifest: SquadManifest, hostConfig?: unknown): string {
  if (!manifest.sandbox.enabled) return "Use the shared directory only when the current turn provides one.";
  if (manifest.sandbox.backend === "openshell" || usesOpenShell(manifest, hostConfig ?? {})) {
    if (usesInternalHandoff(manifest, hostConfig)) {
      return "Use squad_handoff for declared workflow files (action=\"write\" for outputs, action=\"read\" for parent inputs). Keep drafts private.";
    }
    return "Use Workboard attachments and squad_handoff for declared workflow files. Keep drafts private.";
  }
  return "Use " + manifest.sharedMount + " only when the current turn confirms that Docker mount. On OpenShell, use Workboard attachments and squad_handoff.";
}

export function outputNames(manifest: SquadManifest): Set<string> {
  const names = new Set<string>();
  for (const workflow of listWorkflows(manifest)) {
    for (const step of workflow.steps) {
      for (const output of step.outputs ?? []) {
        const name = artifactName(manifest, output);
        if (name) names.add(name);
      }
    }
  }
  return names;
}

export function boardSupportsAttachments(board: WorkboardPort | undefined): boolean {
  return typeof board?.putAttachment === "function" && typeof board?.getAttachment === "function";
}

export function directArtifactTransferIssue(
  manifest: SquadManifest,
  workflow: SquadWorkflow,
  hostConfig: unknown,
  options?: { board?: WorkboardPort; nativeWorkboard?: boolean; registry?: Pick<SquadRegistry, "byMember"> },
) {
  if (!usesOpenShellHandoff(manifest, hostConfig, workflow)) return;
  if (boardSupportsAttachments(options?.board)) return handoffContractIssues(manifest, workflow, options?.nativeWorkboard === true, options?.registry)[0];
  const stepIndex = workflow.steps.findIndex((step) => step.inputs?.length || step.outputs?.length);
  if (stepIndex === -1) return;
  return { stepIndex, message: "This OpenShell workflow needs a board adapter with artifact handoffs for its declared files. Select a board and engine that support those handoffs." };
}

/** The doctor and proposal writers must reject the same untransferable OpenShell handoffs. */
export function openShellHandoffIssues(
  manifest: SquadManifest,
  workflow: SquadWorkflow,
  hostConfig?: unknown,
  registry?: Pick<SquadRegistry, "byMember">,
) {
  if (!usesOpenShellHandoff(manifest, hostConfig, workflow)) return [];
  const configured = (workflow.engine ?? manifest.workflowEngine)?.trim().toLowerCase();
  const adapter = resolveBoardAdapter(manifest, hostConfig);
  const canTransfer = Boolean(adapter?.capabilities.attachments) && !(configured === "direct" && adapter?.id === "openclaw");
  if (!canTransfer) {
    const issue = directArtifactTransferIssue(manifest, workflow, hostConfig);
    return issue ? [issue] : [];
  }
  return handoffContractIssues(manifest, workflow, adapter?.id === "openclaw", registry);
}

function handoffContractIssues(
  manifest: SquadManifest,
  workflow: SquadWorkflow,
  nativeWorkboard: boolean,
  registry?: Pick<SquadRegistry, "byMember">,
) {
  const members = new Map<string, { tools?: { deny?: string[] } }>(listFirstClassMembers(manifest).map(member => [member.id, member]));
  for (const ref of listSharedMembers(manifest)) {
    if (members.has(ref.id)) continue;
    const home = registry ? authorizedSharedHome(registry, manifest, ref.id) : undefined;
    if (registry && !home) continue;
    const sharedMember = home && listFirstClassMembers(home).find(member => member.id === ref.id);
    members.set(ref.id, sharedMember ?? {});
  }
  const outputs = workflow.steps.map(step => new Set(transferNames(manifest, step.outputs)));
  const issues: { stepIndex: number; message: string }[] = [];
  for (const [stepIndex, step] of workflow.steps.entries()) {
    const deny = members.get(step.runner)?.tools?.deny ?? [];
    for (const field of ["inputs", "outputs"] as const) {
      for (const file of step[field] ?? []) {
        if (!artifactName(manifest, file.replace(/\/$/, ""))) {
          issues.push({ stepIndex, message: `${field}: ${JSON.stringify(file)} is not a valid Workboard handoff path.` });
        }
      }
    }
    const writeTool = nativeWorkboard ? "workboard_attachment_add" : "squad_handoff";
    const hasOutputs = nativeWorkboard ? textArtifacts(manifest, step.outputs).length : outputs[stepIndex]!.size;
    if (hasOutputs && matchesTool(deny, writeTool)) {
      issues.push({ stepIndex, message: `${step.runner} denies ${writeTool} for required outputs.` });
    }
    for (const name of outputs[stepIndex]!) {
      if (name.length > 240) issues.push({ stepIndex, message: "Workboard handoff names must fit in 240 characters." });
    }
    for (const name of transferNames(manifest, step.inputs)) {
      const sources = workflow.steps.filter((candidate, k) => step.needs?.includes(candidate.id) &&
        members.has(candidate.runner) && outputs[k]!.has(name));
      if (sources.length !== 1) issues.push({ stepIndex, message: step.id + " needs exactly one direct producer for " + name + "." });
      if (matchesTool(deny, "squad_handoff")) issues.push({ stepIndex, message: step.runner + " denies squad_handoff for " + name + "." });
    }
  }
  return issues;
}

export const HANDOFF_INSTRUCTION = "Workboard handoff: attach text (up to 256 KiB) with workboard_attachment_add (id, token, relative fileName, contentBase64). Read parent inputs with squad_handoff (your full cardId, fileName). For media or directories pass workboard_complete artifacts, each with its relative path and an https URL where it can be fetched. Omit trailing slashes.";
export const INTERNAL_BOARD_HANDOFF_INSTRUCTION = "Squad handoff: publish text outputs (up to 256 KiB) with squad_handoff (action=\"write\", cardId, fileName, content) and media/folder outputs with squad_handoff (action=\"write\", cardId, fileName, url). Read parent inputs with squad_handoff (cardId, fileName). Omit trailing slashes.";
