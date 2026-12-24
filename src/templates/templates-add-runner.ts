// Creates a `template` squad member with the host's `templates add`. With a running gateway the
// host reviews and applies the Add itself and picks the workspace; offline, the same installer runs
// in the CLI. Trust warnings are the operator's call: they are acknowledged only when the operator
// passed `--acknowledge-template-risk`, otherwise the Add is refused with the host's own warnings.
// Plugin capabilities are never acknowledged here.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { parseJsonOutput } from "../cli/cli-output.js";
import { AGENT_ROLES, isRoleRef, materializeRoleTemplate, parseRoleRef, resolveHostRolesDir } from "../manifest/role-source.js";
import { commandErrorMessage, type ClawCommandRunner } from "../runners/claws-add-runner.js";
import type { AddMemberOutcome, AddTemplate, AddTemplateInput } from "../squad/lifecycle/squad-up.js";
import { fail } from "../values.js";

type TemplateAddResult = {
  status?: unknown;
  agentId?: unknown;
  agent?: { finalId?: unknown };
  error?: { code?: unknown };
  warnings?: unknown;
};

const RISK_ACKNOWLEDGEMENT_REQUIRED = "clawhub_risk_acknowledgement_required";

/** The id the host gave the new agent, from either the gateway or the offline result shape. */
function addedAgentId(result: TemplateAddResult | undefined): string | undefined {
  const id = result?.agentId ?? result?.agent?.finalId;
  return typeof id === "string" && id ? id : undefined;
}

export type TemplatesAddRunnerOptions = {
  /** The host's role catalog; defaults to the one beside the running CLI. */
  resolveRolesDir?: () => Promise<string | undefined>;
  /** The operator passed `--acknowledge-template-risk`: forward `--acknowledge-clawhub-risk`. */
  acknowledgeTemplateRisk?: boolean;
};

export function createTemplatesAddRunner(run: ClawCommandRunner, options: TemplatesAddRunnerOptions = {}): AddTemplate {
  const resolveRolesDir = options.resolveRolesDir ?? (() => resolveHostRolesDir());
  const addFrom = (id: string, source: string, project: string) =>
    addTemplateProject(run, id, source, project, options.acknowledgeTemplateRisk === true);
  return async ({ id, source }: AddTemplateInput): Promise<AddMemberOutcome> => {
    if (!source) {
      return fail(`member "${id}" has no template source`);
    }
    if (!isRoleRef(source)) {
      return addFrom(id, source, source);
    }
    const role = parseRoleRef(source);
    if (!role) {
      return fail(`member "${id}": unknown role "${source}"; expected role:${AGENT_ROLES.join("|role:")}`);
    }
    const rolesDir = await resolveRolesDir();
    if (!rolesDir) {
      return fail(`member "${id}": this OpenClaw install ships no role Templates`);
    }
    const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-role-"));
    try {
      return await addFrom(id, source, await materializeRoleTemplate(role, rolesDir, scratch));
    } finally {
      await fs.rm(scratch, { recursive: true, force: true });
    }
  };
}

async function addTemplateProject(
  run: ClawCommandRunner,
  id: string,
  source: string,
  project: string,
  acknowledgeRisk: boolean,
): Promise<AddMemberOutcome> {
  const added = await run([
    "templates", "add", project, "--agent-id", id,
    ...(acknowledgeRisk ? ["--acknowledge-clawhub-risk"] : []),
    "--json",
  ]);
  if (added.code !== 0) {
    const refused = parseJsonOutput<TemplateAddResult>(added.stdout);
    if (refused?.error?.code === RISK_ACKNOWLEDGEMENT_REQUIRED) {
      const warnings = Array.isArray(refused.warnings) ? refused.warnings.filter((w): w is string => typeof w === "string") : [];
      return fail(
        `templates add ${source} for "${id}" needs the operator's review: ${warnings.join("; ") || "trust warnings"}. ` +
          "Review the Template, then rerun with --acknowledge-template-risk",
      );
    }
    return fail(`templates add ${source} for "${id}" failed: ${commandErrorMessage(added)}`);
  }
  // `--agent-id` names an unused id; an existing agent of that id would make the host pick another,
  // and a squad member under a different id is one the squad cannot reach.
  const finalId = addedAgentId(parseJsonOutput<TemplateAddResult>(added.stdout));
  if (finalId && finalId !== id) {
    return fail(`templates add created "${finalId}" instead of "${id}"; delete it or rename the member`);
  }
  return { ok: true };
}
