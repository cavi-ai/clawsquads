import { describe, expect, it } from "vitest";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { rosterInput as base } from "../helpers/manifest-fixtures.js";

describe("member identity", () => {
  it("accepts a full identity on the coordinator, a specialist, and an ephemeral's emoji-only identity", () => {
    const result = parseSquadManifest({
      ...base,
      coordinator: { ...base.coordinator, identity: { name: "Atlas", emoji: "🧭", theme: "midnight" } },
      specialists: [{ ...base.specialists[0], identity: { name: "Vale", emoji: "🔨" } }],
      ephemerals: [{ ...base.ephemerals[0], identity: { emoji: "🛰️" } }],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.manifest.coordinator.identity).toEqual({ name: "Atlas", emoji: "🧭", theme: "midnight" });
      expect(result.manifest.specialists[0].identity).toEqual({ name: "Vale", emoji: "🔨" });
      expect(result.manifest.ephemerals[0].identity).toEqual({ emoji: "🛰️" });
    }
  });

  it("accepts a data: URI avatar", () => {
    const result = parseSquadManifest({
      ...base,
      coordinator: { ...base.coordinator, identity: { avatar: "data:image/png;base64,aGVsbG8=" } },
    });
    expect(result.ok).toBe(true);
  });

  it("refuses a '..' segment in an avatar path, naming the field", () => {
    const result = parseSquadManifest({
      ...base,
      coordinator: { ...base.coordinator, identity: { avatar: "../../etc/passwd" } },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.includes("avatar") && e.includes(".."))).toBe(true);
    }
  });

  it("refuses a '..' segment nested inside an otherwise plain-looking path", () => {
    const result = parseSquadManifest({
      ...base,
      coordinator: { ...base.coordinator, identity: { avatar: "avatars/../../secrets/key.png" } },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.includes("avatar"))).toBe(true);
    }
  });

  it("refuses an oversized data URI avatar (3 MB)", () => {
    const huge = "data:image/png;base64," + "A".repeat(3 * 1024 * 1024);
    const result = parseSquadManifest({
      ...base,
      coordinator: { ...base.coordinator, identity: { avatar: huge } },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.includes("avatar"))).toBe(true);
    }
  });

  it("refuses an unknown key in identity (strict)", () => {
    const result = parseSquadManifest({
      ...base,
      coordinator: { ...base.coordinator, identity: { emoji: "🧭", nickname: "boss" } },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.includes("coordinator.identity"))).toBe(true);
    }
  });

  it("refuses an unknown key in an ephemeral's identity (strict)", () => {
    const result = parseSquadManifest({
      ...base,
      ephemerals: [{ ...base.ephemerals[0], identity: { emoji: "🛰️", name: "Scout", nickname: "Scout" } }],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.includes("ephemerals.0.identity"))).toBe(true);
    }
  });
});

describe("squad ui block", () => {
  it("round-trips skin, dashboards, skinsDir, and dashboardsDir", () => {
    const ui = { skin: "noir", dashboards: ["ops", "roster"], skinsDir: "/s/shared/skins", dashboardsDir: "/s/shared/dashboards" };
    const result = parseSquadManifest({ ...base, ui });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.manifest.ui).toEqual(ui);
  });

  it("is optional and absent by default", () => {
    const result = parseSquadManifest(base);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.manifest.ui).toBeUndefined();
  });

  it("refuses an unknown key in ui (strict)", () => {
    const result = parseSquadManifest({ ...base, ui: { skin: "noir", extra: true } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.some((e) => e.includes("ui"))).toBe(true);
  });

  it("accepts victory: banner, chiptune, or silent", () => {
    for (const victory of ["banner", "chiptune", "silent"] as const) {
      const result = parseSquadManifest({ ...base, ui: { victory } });
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.manifest.ui).toEqual({ victory });
    }
  });

  it("rejects an unknown victory value", () => {
    const result = parseSquadManifest({ ...base, ui: { victory: "loud" } });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.some((e) => e.startsWith("ui.victory"))).toBe(true);
  });
});
