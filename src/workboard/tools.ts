// The Lobster seam. A pipeline step names a squad member as its runner by calling these tools through
// `openclaw.invoke` (-> POST /tools/invoke): `squad_assign` creates the member-assigned Workboard card
// and `squad_card_status` lets the pipeline observe it. Lobster has no "wait for a card" primitive, so
// the step composes the two; nothing here runs the agent — Workboard's dispatcher does.
//
// `squad_board` is the same board read for a member: its squad's cards in one call.
//
// The tools are always registered (declared in contracts.tools, or the host drops them at load); a
// missing manifest is reported inside execute, matching the other squad tools.

import type { OpenClawPluginApi } from "../../api.js";
import { registerSquadAssignTool } from "./squad-assign-tool.js";
import { registerSquadBoardTool, registerSquadCardStatusTool } from "./squad-card-tools.js";
import { squadToolContext, type SquadWorkboardToolDeps } from "./squad-tool-context.js";

export function registerSquadWorkboardTools(api: OpenClawPluginApi, deps: SquadWorkboardToolDeps): void {
  const tools = squadToolContext(deps);
  registerSquadAssignTool(api, tools);
  registerSquadCardStatusTool(api, tools);
  registerSquadBoardTool(api, tools);
}
