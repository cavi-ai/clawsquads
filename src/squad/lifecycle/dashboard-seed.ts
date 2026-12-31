// Idempotent starter Session Dashboard seeder & coordinator design brief builder.
// Uses OpenClaw's official board.* gateway RPCs (`board.get`, `board.update`, `board.widget.put`)
// with trusted plugin widgets (`content.kind === "plugin"`, never the retired `"registered"`).
import { isIncognitoSessionKey, parseAgentSessionKey } from "openclaw/plugin-sdk/routing";
import { parseJsonOutput } from "../../cli/cli-output.js";
import { workboardSessionBoardLookup } from "../../host/host-port.js";
import { listFirstClassMembers, listWorkflows, type SquadManifest } from "../../manifest/squad-manifest.js";
import { commandErrorMessage, type ClawCommandRunner } from "../../runners/claws-add-runner.js";
import { createGatewayRpcCaller } from "../../runners/gateway-rpc.js";
import { listSkinsForManifest, resolveSkin, resolveSkinShape, type Skin } from "../../manifest/skins.js";
import { trimmedString } from "../../values.js";
import {
  authorizedSharedHome,
  isWorkboardSessionKey,
  lookupNativeWorkboardBoard,
  memberSessionSquad,
  type SquadRegistry,
} from "../squad-registry.js";

export const SQUAD_DASHBOARD_TAB_ID = "squad";
export const SQUAD_OVERVIEW_WIDGET_NAME = "squad-overview";
export const SQUAD_WORKFLOWS_WIDGET_NAME = "workflow-dag";
export const SQUAD_OVERVIEW_PLUGIN_KIND = "clawsquads:squad-overview";
export const SQUAD_WORKFLOWS_PLUGIN_KIND = "clawsquads:workflow-dag";
export const MAX_DESIGN_PROMPT_CHARS = 2000;

const BOARD_TAB_ID_REGEX = /^[a-z0-9-]{1,40}$/;

export type SeedSquadDashboardOptions = {
  manifest: SquadManifest;
  run: ClawCommandRunner;
  registry?: Pick<SquadRegistry, "byMember">;
  sessionKey?: unknown;
  force?: boolean;
  tabId?: string;
};

export type SeedSquadDashboardResult =
  | {
      ok: true;
      skipped: boolean;
      createdTab: boolean;
      placedWidgets: string[];
      sessionKey: string;
      tabId: string;
    }
  | {
      ok: false;
      skipped: false;
      unavailable: boolean;
      invalidRequest?: boolean;
      sessionKey: string;
      tabId: string;
      errors: string[];
    };

type BoardWidget = {
  name: string;
  tabId: string;
  contentKind: string;
  pluginKind?: string;
  props?: Record<string, unknown>;
};
type BoardSnapshot = {
  tabs: { tabId: string }[];
  widgets: BoardWidget[];
};

export function defaultCoordinatorSessionKey(manifest: SquadManifest): string {
  return `agent:${manifest.coordinator.id}:main`;
}

function parseBoardSnapshot(stdout: string, stderr: string): BoardSnapshot | undefined {
  for (const output of [stdout, stderr]) {
    const snapshot = parseJsonOutput<BoardSnapshot>(output);
    if (Array.isArray(snapshot?.tabs) && Array.isArray(snapshot.widgets)) return snapshot;
  }
  return undefined;
}

/** Resolve the squad's configured skin (falling back to the default skin if reading skins fails). */
export async function resolveSquadSkin(manifest: SquadManifest): Promise<Skin> {
  try {
    const { skins } = await listSkinsForManifest(manifest);
    return resolveSkin(skins, manifest.ui?.skin);
  } catch {
    // Unreadable skins folder: resolve against the built-in skins only.
    return resolveSkin([], manifest.ui?.skin);
  }
}

/** Builds structured coordinator instructions to design a themed OpenClaw Session Dashboard. */
export function buildDashboardDesignPrompt(
  manifest: SquadManifest,
  skin: Skin,
  userPrompt: string,
): string {
  const shape = resolveSkinShape(skin);
  const workflows = listWorkflows(manifest).map((w) => w.id);
  const members = listFirstClassMembers(manifest).map((m) => `${m.id} (${m.tier}${m.role ? `: ${m.role}` : ""})`);
  return [
    `Design a custom themed OpenClaw Session Dashboard for squad "${manifest.name ?? manifest.id}" (${manifest.id}).`,
    "",
    `Operator request: ${userPrompt.trim()}`,
    "",
    `Theme tokens (skin "${skin.label}" / id "${skin.id}"):`,
    JSON.stringify({ tokens: skin.tokens, shape }, null, 2),
    "",
    `Squad roster: ${members.join(", ")}`,
    `Workflows: ${workflows.length ? workflows.join(", ") : "none yet"}`,
    "",
    "Available ClawSquads dashboard bindings:",
    "- Data bindings (operator.read): clawsquads.squad.status, clawsquads.squad.for-session, clawsquads.workflows.list, clawsquads.usage.summary, clawsquads.workflow.grades",
    "- Action verbs (operator.write): clawsquads.workflow.start, clawsquads.workflow.approve, clawsquads.workflow.grade, clawsquads.workflow.rate, clawsquads.workflow.grade-suggestion, clawsquads.card.assign, clawsquads.card.approve, clawsquads.card.retry, clawsquads.card.cancel, clawsquads.dashboard.design, clawsquads.dashboard.seed",
    "- Native trusted widgets: clawsquads:squad-overview, clawsquads:workflow-dag",
    "",
    "Instructions:",
    "1. Use the official OpenClaw `dashboard` tool (`tab_create`, `widget_put`, `focus_tab`, `set_presentation`) and/or HTML widget authoring tools to build the requested dashboard.",
    "2. Apply the squad's theme tokens above so colors, contrast, and corner radii match the team look.",
    "3. Prefer live data bindings (`clawsquads:squad-overview`, `clawsquads:workflow-dag`, `session:report`, `session:progress`) over static mock numbers.",
    "4. Focus the new or updated dashboard tab when finished and summarize what changed.",
  ].join("\n");
}

/**
 * Ensures the coordinator's (or specified) OpenClaw Session Dashboard has a themed `squad` tab
 * populated with ClawSquads' trusted plugin widgets (`squad-overview` and `workflow-dag`).
 * Preserves existing starter widgets unless `force` is true and fills any missing placements.
 */
export async function seedSquadDashboard(options: SeedSquadDashboardOptions): Promise<SeedSquadDashboardResult> {
  const { manifest, run, force = false } = options;
  const tabId = (options.tabId ?? SQUAD_DASHBOARD_TAB_ID).trim();
  const coordinatorSessionKey = defaultCoordinatorSessionKey(manifest);
  const sessionKey = options.sessionKey === undefined ? coordinatorSessionKey : trimmedString(options.sessionKey) ?? "";
  const fail = (
    error: string,
    opts: { unavailable?: boolean; invalidRequest?: boolean } = {},
  ): SeedSquadDashboardResult => ({
    ok: false,
    skipped: false,
    unavailable: opts.unavailable === true,
    ...(opts.invalidRequest ? { invalidRequest: true } : {}),
    sessionKey,
    tabId,
    errors: [error],
  });
  if (!BOARD_TAB_ID_REGEX.test(tabId)) {
    return fail(`Invalid dashboard tabId "${tabId}": must be a lowercase slug up to 40 characters`, { invalidRequest: true });
  }
  if (isIncognitoSessionKey(sessionKey)) {
    return fail("Cannot seed a squad dashboard into an incognito session", { invalidRequest: true });
  }
  const parsedSession = parseAgentSessionKey(sessionKey);
  if (!parsedSession?.agentId || !sessionKey.startsWith(`agent:${parsedSession.agentId}:`)) {
    return fail("Invalid dashboard sessionKey: expected agent:<memberId>:<session>", { invalidRequest: true });
  }
  const agentId = parsedSession.agentId;
  const home = listFirstClassMembers(manifest).some((member) => member.id === agentId)
    ? manifest
    : authorizedSharedHome(options.registry, manifest, agentId);
  if (!home) {
    return fail(
      `Session "${sessionKey}" belongs to agent "${agentId}", which is not a member of squad "${manifest.id}"`,
      { invalidRequest: true },
    );
  }
  if (isWorkboardSessionKey(sessionKey)) {
    const boardFor = workboardSessionBoardLookup(createGatewayRpcCaller({ run }));
    const nativeBoard = await lookupNativeWorkboardBoard(sessionKey, boardFor);
    const scopedSquad = memberSessionSquad(home, agentId, sessionKey, {
      squadForId: (id) => id === manifest.id ? manifest : undefined,
    }, nativeBoard);
    if (scopedSquad?.id !== manifest.id) {
      return fail(`Work session "${sessionKey}" is not scoped to squad "${manifest.id}"`, { invalidRequest: true });
    }
  }
  const call = (method: string, params: Record<string, unknown> = {}) => run([
    "gateway", "call", method, "--params", JSON.stringify({ sessionKey, agentId, ...params }), "--json",
  ]);

  const getRes = await call("board.get");
  if (getRes.code !== 0) return fail(commandErrorMessage(getRes), { unavailable: true });

  const snapshot = parseBoardSnapshot(getRes.stdout, getRes.stderr);
  if (!snapshot) return fail("Could not read the session dashboard snapshot");

  const label = manifest.name ?? manifest.id;
  const widgetDefs: Array<{
    name: string;
    title: string;
    pluginKind: string;
    size: "md" | "lg";
    after?: string;
  }> = [
    {
      name: SQUAD_OVERVIEW_WIDGET_NAME,
      title: `${label} · Overview`.slice(0, 80),
      pluginKind: SQUAD_OVERVIEW_PLUGIN_KIND,
      size: "md",
    },
    {
      name: SQUAD_WORKFLOWS_WIDGET_NAME,
      title: `${label} · Workflows`.slice(0, 80),
      pluginKind: SQUAD_WORKFLOWS_PLUGIN_KIND,
      size: "lg",
      after: SQUAD_OVERVIEW_WIDGET_NAME,
    },
  ];

  // Names are unique across the session. Validate both placements before making any changes.
  const missing = [];
  for (const def of widgetDefs) {
    const existing = snapshot.widgets.find((widget) => widget?.name === def.name);
    if (existing && (
      existing.contentKind !== "plugin" ||
      existing.pluginKind !== def.pluginKind ||
      existing.props?.squadId !== manifest.id ||
      (existing.tabId !== tabId && !force)
    )) {
      return fail(`Dashboard widget "${def.name}" is already in use on tab "${existing.tabId}"`);
    }
    if (force || !existing) missing.push(def);
  }

  const createdTab = !snapshot.tabs.some((tab) => tab?.tabId === tabId);
  if (createdTab) {
    const tabParams = {
      ops: [{ kind: "tab_create", tabId, title: label.slice(0, 80) }],
    };
    let createRes = await call("board.update", tabParams);
    // A new coordinator has an empty board even before OpenClaw has created its main session.
    if (createRes.code !== 0 && sessionKey === coordinatorSessionKey &&
        commandErrorMessage(createRes) === `board session not found: ${sessionKey}`) {
      const sessionRes = await run([
        "gateway", "call", "sessions.create", "--params", JSON.stringify({ key: sessionKey, agentId }), "--json",
      ]);
      if (sessionRes.code !== 0) return fail(commandErrorMessage(sessionRes));
      createRes = await call("board.update", tabParams);
    }
    if (createRes.code !== 0) return fail(commandErrorMessage(createRes));
  }

  const placedWidgets: string[] = [];
  for (const def of missing) {
    const putRes = await call("board.widget.put", {
      name: def.name,
      title: def.title,
      content: {
        kind: "plugin" as const,
        pluginKind: def.pluginKind,
        props: { squadId: manifest.id },
      },
      placement: {
        tabId,
        size: def.size,
        ...(def.after ? { after: def.after } : {}),
      },
    });
    if (putRes.code !== 0) return fail(commandErrorMessage(putRes));
    placedWidgets.push(def.name);
  }

  return { ok: true, skipped: !createdTab && placedWidgets.length === 0, createdTab, placedWidgets, sessionKey, tabId };
}
