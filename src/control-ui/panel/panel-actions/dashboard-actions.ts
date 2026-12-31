import type { SquadManifest } from "../../../manifest/squad-manifest.js";
import {
  buildDashboardDesignPrompt,
  MAX_DESIGN_PROMPT_CHARS,
  resolveSquadSkin,
  seedSquadDashboard,
} from "../../../squad/lifecycle/dashboard-seed.js";
import { buildSkinRestylePrompt, MAX_RESTYLE_PROMPT_CHARS } from "../restyle-template.js";
import { buildTeamAvatarPackPrompt, MAX_CUSTOM_STYLE_CHARS, TEAM_ART_STYLES } from "../../identity/art-styles.js";
import { runAssign } from "./board-actions.js";
import { str } from "../../../actions/helpers.js";
import type { PanelActionDeps, PanelActionResult } from "../../../actions/types.js";

/** Dispatches a themed dashboard design brief card to the squad coordinator. */
export async function runDashboardDesign(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  const userPrompt = str(args.prompt)?.trim() ?? "";
  if (!userPrompt) {
    return { ok: false, errors: ["dashboard-design needs a prompt"] };
  }
  if (userPrompt.length > MAX_DESIGN_PROMPT_CHARS) {
    return { ok: false, errors: [`prompt must be at most ${MAX_DESIGN_PROMPT_CHARS} characters`] };
  }
  const skin = await resolveSquadSkin(manifest);
  const instructions = buildDashboardDesignPrompt(manifest, skin, userPrompt);
  const task = `Design custom dashboard: ${userPrompt.slice(0, 80)}`;
  const assigned = await runAssign(deps, manifest, {
    member: manifest.coordinator.id,
    task,
    notes: instructions,
    labels: ["dashboard"],
  });
  if (!assigned.ok) return assigned;
  return {
    ...assigned,
    coordinatorId: manifest.coordinator.id,
  };
}

/** Seeds the squad's starter themed OpenClaw Session Dashboard tab and plugin widgets. */
export async function runDashboardSeed(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  const sessionKey = str(args.sessionKey)?.trim() || undefined;
  const force = args.force === true;
  const res = await seedSquadDashboard({
    manifest,
    run: deps.run,
    ...(deps.registry ? { registry: deps.registry } : {}),
    ...(sessionKey ? { sessionKey } : {}),
    force,
  });
  if (!res.ok) {
    return { ok: false, errors: res.errors };
  }
  return { ...res };
}

/** Dispatches a custom skin restyle brief card to the squad coordinator. */
export async function runSkinDesign(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  const vibe = str(args.vibe)?.trim() ?? "";
  if (!vibe) {
    return { ok: false, errors: ["skin-design needs a vibe or style description"] };
  }
  if (vibe.length > MAX_RESTYLE_PROMPT_CHARS) {
    return { ok: false, errors: [`vibe must be at most ${MAX_RESTYLE_PROMPT_CHARS} characters`] };
  }
  const instructions = buildSkinRestylePrompt(manifest, vibe, {
    skinId: str(args.skinId)?.trim() || undefined,
    label: str(args.label)?.trim() || undefined,
  });
  if (args.preview === true) return { ok: true, prompt: instructions };
  const task = `Restyle squad screen: ${vibe.slice(0, 72)}`;
  const assigned = await runAssign(deps, manifest, {
    member: manifest.coordinator.id,
    task,
    notes: instructions,
    labels: ["restyle"],
  });
  if (!assigned.ok) return assigned;
  return {
    ...assigned,
    coordinatorId: manifest.coordinator.id,
    prompt: instructions,
  };
}

/** Dispatches a cohesive team art-style avatar pack brief card to the squad coordinator. */
export async function runAvatarPackDesign(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  const styleId = str(args.styleId)?.trim() || TEAM_ART_STYLES[0]!.id;
  if (!TEAM_ART_STYLES.some((style) => style.id === styleId)) return { ok: false, errors: ["Unknown avatar art style"] };
  const customStyle = str(args.customStyle)?.trim() ?? "";
  if (customStyle.length > MAX_CUSTOM_STYLE_CHARS) {
    return { ok: false, errors: [`customStyle must be at most ${MAX_CUSTOM_STYLE_CHARS} characters`] };
  }
  if (styleId === "custom" && !customStyle) {
    return { ok: false, errors: ["custom style needs an art-direction description"] };
  }
  const instructions = buildTeamAvatarPackPrompt(manifest, styleId, customStyle || undefined);
  if (args.preview === true) return { ok: true, prompt: instructions };
  const task = `Create cohesive ${styleId} avatar pack`;
  const assigned = await runAssign(deps, manifest, {
    member: manifest.coordinator.id,
    task,
    notes: instructions,
    labels: ["avatars"],
  });
  if (!assigned.ok) return assigned;
  return {
    ...assigned,
    coordinatorId: manifest.coordinator.id,
    prompt: instructions,
  };
}
