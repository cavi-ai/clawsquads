// Creates an `agent` squad member as a first-class host agent: seed the workspace, `agents add`,
// then `agents set-identity`. Core commands only, so it works against a running gateway (the host
// routes `agents add` through its `agents.create` method) and needs no Labs flag.
//
// The workspace is seeded before the add and only where a file is missing: the host's own
// bootstrap follows the same rule, so the member's SOUL.md wins over the host template and an
// adopted workspace keeps every file it already has.

import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import path from "node:path";

import { commandErrorMessage, type ClawCommandRunner } from "./claws-add-runner.js";
import { seedFile, seedFileFromSource } from "../squad/lifecycle/squad-apply.js";
import type { SquadAgentAction } from "../squad/lifecycle/squad-plan.js";
import type { AddAgent, AddAgentInput, AddMemberOutcome } from "../squad/lifecycle/squad-up.js";
import { fail } from "../values.js";

export const AGENT_SOUL_FILE = "SOUL.md";

/** Builds an `AddAgent` over an injected command runner; `actionFor` gives each member's plan. */
export function createAgentsAddRunner(
  run: ClawCommandRunner,
  actionFor: (id: string) => SquadAgentAction | undefined,
): AddAgent {
  return async ({ id, workspace, adoptExistingWorkspace }: AddAgentInput): Promise<AddMemberOutcome> => {
    const action = actionFor(id);
    if (!action) {
      return fail(`no agent plan for "${id}"`);
    }
    const describe = (message: string) =>
      adoptExistingWorkspace ? `adopting "${id}" over its existing workspace failed: ${message}` : message;

    try {
      await seedFile(path.join(workspace, AGENT_SOUL_FILE), action.soul);
      if (action.avatarFile) {
        await seedFileFromSource(path.join(workspace, action.avatarFile.workspacePath), action.avatarFile.sourcePath);
      }
    } catch (error) {
      return fail(describe(`seeding ${workspace} failed: ${formatErrorMessage(error)}`));
    }

    const added = await run([
      "agents", "add", id, "--non-interactive", "--workspace", workspace,
      ...(action.model ? ["--model", action.model] : []),
      "--json",
    ]);
    if (added.code !== 0) {
      return fail(describe(commandErrorMessage(added)));
    }

    const identity = action.identity;
    if (identity) {
      const set = await run([
        "agents", "set-identity", "--agent", id,
        ...(identity.name ? ["--name", identity.name] : []),
        ...(identity.theme ? ["--theme", identity.theme] : []),
        ...(identity.emoji ? ["--emoji", identity.emoji] : []),
        ...(identity.avatar ? ["--avatar", identity.avatar] : []),
        "--json",
      ]);
      if (set.code !== 0) {
        return fail(`agent "${id}" was created, but setting its identity failed: ${commandErrorMessage(set)}`);
      }
    }
    return { ok: true };
  };
}
