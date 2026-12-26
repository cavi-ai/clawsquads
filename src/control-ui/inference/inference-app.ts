import { readTabModules } from "../tab-chunks.js";

// In-page runtime for the library / squads-folder / office settings: a browser JavaScript ES module.
// It runs after LIBRARY_APP_SOURCE in the panel's one script and imports SNAPSHOT, state, esc, render
// and the Browse helpers (dirBarMarkup, browseOpen) from the panel modules; it declares functions
// only, as library-app.ts explains.
//
// Everything shown comes from `inference-status`, which reads the host's own config: the memory-wiki
// vault and where it came from, the squads folder, and `agents.defaults.workspace`. Every write goes
// through a confirm strip that names the exact config key and value, then one nonce-gated POST.
export const INFERENCE_APP_SOURCE = readTabModules(new URL("./inference-app/", import.meta.url), ["inference"]);
