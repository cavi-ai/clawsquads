// Squad memory: canonical markdown files under an injected base directory, with a rebuildable
// SQLite/FTS5 index for recall. Nothing here knows what a squad manifest is — scope resolution
// lives in ../squad-memory.ts, so the store stays a plain scoped fact store.
export * from "./types.js";
export * from "./paths.js";
export * from "./fact-file.js";
export * from "./fact-format.js";
export * from "./sqlite-memory-store.js";
export * from "./memory-adapter.js";
export * from "./adapters/index.js";
