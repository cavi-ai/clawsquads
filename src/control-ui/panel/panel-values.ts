import { GGUF_FAMILIES } from "../../host/catalog/gguf-discovery.js";
import { DEFAULT_TOKENS_PER_TOOL } from "../../profiles/mcp-profiler.js";
import { DEFAULT_PRESET } from "../../templates/presets.js";
import { WORKBOARD_REVIEW_NOTE_LIMIT } from "../../workboard/workboard-runner.js";
import { FUN_NAME_POOLS, TEAM_ART_STYLES } from "../identity/art-styles.js";
import { RESTYLE_VIBE_PRESETS } from "./restyle-template.js";

/** Values the server owns that the panel modules read; the tab script declares them as one JSON var. */
export const PANEL_VALUES = {
  DEFAULT_PRESET,
  GGUF_FAMILIES,
  RESTYLE_VIBE_PRESETS: RESTYLE_VIBE_PRESETS.map(({ label, prompt }) => [label, prompt]),
  ART_STYLES: TEAM_ART_STYLES.map(({ id, label, emoji }) => [id, label, emoji]),
  DEFAULT_ART_STYLE: TEAM_ART_STYLES[0]!.id,
  FUN_NAMES: [...new Set(Object.values(FUN_NAME_POOLS).flat())],
  TOKENS_PER_TOOL: DEFAULT_TOKENS_PER_TOOL,
  REVIEW_NOTE_LIMIT: WORKBOARD_REVIEW_NOTE_LIMIT,
};
