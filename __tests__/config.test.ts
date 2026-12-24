import path from "node:path";
import { describe, expect, it } from "vitest";

import { resolveStateDir } from "../api.js";
import { resolveClawsquadsPluginConfig, resolveSquadsDir, resolveWorkshopMode } from "../src/config.js";

describe("plugin config", () => {
  it("reads squadsDir, trimmed, and ignores blanks", () => {
    expect(resolveClawsquadsPluginConfig({ squadsDir: "  /srv/squads " }).squadsDir).toBe("/srv/squads");
    expect(resolveClawsquadsPluginConfig({ squadsDir: "  " }).squadsDir).toBeUndefined();
  });

  it("resolveSquadsDir defaults to <state dir>/squads", () => {
    expect(resolveSquadsDir({})).toBe(path.join(resolveStateDir(), "squads"));
    expect(resolveSquadsDir({ squadsDir: "/srv/squads" })).toBe("/srv/squads");
  });

  it("reads workshop.mode, and anything else is the propose default", () => {
    expect(resolveClawsquadsPluginConfig({ workshop: { mode: "auto" } }).workshop).toEqual({ mode: "auto" });
    expect(resolveClawsquadsPluginConfig({ workshop: { mode: "propose", extra: 1 } }).workshop).toEqual({ mode: "propose" });
    expect(resolveClawsquadsPluginConfig({ workshop: { mode: "yolo" } }).workshop).toBeUndefined();
    expect(resolveClawsquadsPluginConfig({ workshop: "auto" }).workshop).toBeUndefined();
    expect(resolveClawsquadsPluginConfig({ workshop: ["auto"] }).workshop).toBeUndefined();
    expect(resolveWorkshopMode(resolveClawsquadsPluginConfig({ workshop: { mode: "auto" } }))).toBe("auto");
    expect(resolveWorkshopMode(resolveClawsquadsPluginConfig({ workshop: { mode: "AUTO" } }))).toBe("propose");
    expect(resolveWorkshopMode({})).toBe("propose");
  });
});
