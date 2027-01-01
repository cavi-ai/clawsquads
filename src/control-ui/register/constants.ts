/** Gateway-local path the descriptor points at and the route serves. */
export const PANEL_PATH = "/plugins/clawsquads/panel";

/** Plugin-authed route the sandboxed frame POSTs a manifest edit to, nonce-gated. */
export const PANEL_MANIFEST_PATH = "/plugins/clawsquads/panel/manifest";

/** Plugin-authed route the sandboxed frame POSTs an assign/dispatch/set-identity/board action to, nonce-gated. */
export const PANEL_ACTION_PATH = "/plugins/clawsquads/panel/action";

/** Panel actions that can run as jobs: with `async: true` in the body the route answers `{ jobId }` and the page polls `?job=<id>`; without it they answer in the same request, as before. */
export const ASYNC_PANEL_ACTIONS: ReadonlySet<string> = new Set([
  "workflow-propose", "workflow-refine", "workflow-repair-paths", "scan-propose", "workflow-start", "workflow-approve", "workflow-grade",
  "grade-suggestion", "workshop-teach", "workshop-item-apply", "workshop-item-draft", "workshop-item-discard",
  "squad-up", "squad-proposal-approve", "workflow-engine-run", "workflow-engine-resume", "review-run",
]);

/** Refuse an edit body over this size outright, before it is even parsed. */
export const MAX_EDIT_BODY_BYTES = 262_144;

/** How long a built `LiveData` is served from cache before the next request rebuilds it. */
export const LIVE_TTL_MS = 15_000;

/** How long a built `Catalog` is served from cache before the next request rebuilds it. */
export const CATALOG_TTL_MS = 60_000;

/** How long the host model catalog stays cached across squad switches and catalog rebuilds. */
export const HOST_MODELS_TTL_MS = 10 * 60_000;

/** How long a minted `?live=1` read token stays valid — long enough to outlive a parked tab. */
export const READ_TOKEN_TTL_MS = 6 * 60 * 60 * 1000;

/** Live read tokens kept per store key. Every page load and every squad switch mints one and a token
 * is not spent on use, so the cap must outlast a parked tab's TTL: 1024 is one mint every ~21 s for the
 * whole 6 h TTL, at ~100 bytes an entry (~100 KB). The write-nonce default (32) evicted a live page's
 * token on the 33rd mint. */
export const READ_TOKEN_MAX_PER_KEY = 1024;
