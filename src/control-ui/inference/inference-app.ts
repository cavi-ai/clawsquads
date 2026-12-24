import { readTabChunks } from "../tab-chunks.js";

// In-page runtime for the library / squads-folder / office settings: browser JavaScript, plain ES2020,
// no imports. It runs after LIBRARY_APP_SOURCE in the panel's one script, so SNAPSHOT, state, esc,
// render and the Browse helpers (dirBarMarkup, browseOpen) are in scope, and it declares functions
// only, as library-app.ts explains.
//
// Everything shown comes from `inference-status`, which reads the host's own config: the memory-wiki
// vault and where it came from, the squads folder, and `agents.defaults.workspace`. Every write goes
// through a confirm strip that names the exact config key and value, then one nonce-gated POST.
export const INFERENCE_APP_SOURCE = readTabChunks(new URL("./inference-app/", import.meta.url), ["inference"]);
