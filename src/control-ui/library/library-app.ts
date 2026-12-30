import { readTabModules } from "../tab-chunks.js";

// In-page runtime for the LIBRARY view: browser JavaScript ES modules, no bundler. It runs after
// PANEL_APP_SOURCE in the same script; a module imports what it uses from the panel modules
// (SNAPSHOT, state, esc, ago, squadQuery, go, render, applySkin).
//
// PANEL_APP_SOURCE's bootstrap calls render() before any statement of these chunks runs, and
// render() reaches renderLibrary(). So a chunk declares functions only, plus event listeners at the
// very end: LIBRARY state lives on the shared `state` object, created lazily inside functions.
// The matrix chunk holds the Matrix-mode helpers; each random draw takes an injected rnd() in [0,1),
// so a fixed seed gives a fixed result. The canvas-bodies chunk paints the map's space, sun, worlds and moons.
const LIBRARY_CHUNKS = [
  "camera-and-data",
  "markdown",
  "markup-and-setup",
  "connections",
  "scene-layout",
  "reader-and-render",
  "projection-and-matrix",
  "canvas-draw",
  "events-and-boot",
  "matrix",
  "canvas-bodies",
] as const;

export const LIBRARY_APP_SOURCE = "\n" + readTabModules(new URL("./library-app/", import.meta.url), LIBRARY_CHUNKS);
