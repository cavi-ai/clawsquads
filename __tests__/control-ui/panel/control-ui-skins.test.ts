import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  listSkins,
  resolveSkin,
  resolveSkinShape,
  resolveSkinsShippedDir,
  skinSchema,
  type Skin,
  type SkinShape,
} from "../../../src/manifest/skins.js";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { STYLE_HOME_CAMP } from "../../../src/control-ui/panel/panel-style/home-camp.js";
import { extractFunction, extractVarDecl } from "../../helpers/runtime-source.js";

const roots: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-skins-")));
  roots.push(dir);
  return dir;
}

afterEach(async () => {
  while (roots.length) {
    const dir = roots.pop();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  }
});

const fsReadDir = (dir: string) => fs.readdir(dir);
const fsReadFile = (file: string) => fs.readFile(file, "utf8");

describe("shipped skins", () => {
  it("arcade, campfire, modern and crt all validate against the schema", async () => {
    const shippedDir = resolveSkinsShippedDir();
    const names = (await fs.readdir(shippedDir)).filter((n) => n.endsWith(".json"));
    expect(names.sort()).toEqual(["arcade.json", "campfire.json", "crt.json", "modern.json", "openclaw.json"]);
    for (const name of names) {
      const raw = await fs.readFile(path.join(shippedDir, name), "utf8");
      const result = skinSchema.safeParse(JSON.parse(raw));
      expect(result.success).toBe(true);
    }
  });

  it("lists all four through listSkins", async () => {
    const { skins, skipped } = await listSkins({ shippedDir: resolveSkinsShippedDir(), readDir: fsReadDir, readFile: fsReadFile });
    expect(skipped).toEqual([]);
    expect(skins.map((s) => s.id).sort()).toEqual(["arcade", "campfire", "crt", "modern", "openclaw"]);
  });
});

describe("listSkins", () => {
  it("a user skin overrides a shipped one by id", async () => {
    const userDir = await tempDir();
    const override: Skin = {
      id: "arcade",
      label: "Arcade (custom)",
      tokens: {
        bg: "#000000", bg2: "#000000", ink: "#ffffff", dim: "#999999", gold: "#ffff00", hot: "#ff00ff",
        cyan: "#00ffff", lime: "#00ff00", red: "#ff0000", orange: "#ff9900", shadow: "#000", tile: "#111111", tile2: "#222222",
      },
    };
    await fs.writeFile(path.join(userDir, "arcade.json"), JSON.stringify(override));
    const { skins } = await listSkins({ shippedDir: resolveSkinsShippedDir(), userDir, readDir: fsReadDir, readFile: fsReadFile });
    const arcade = skins.find((s) => s.id === "arcade");
    expect(arcade?.label).toBe("Arcade (custom)");
    expect(skins.map((s) => s.id).sort()).toEqual(["arcade", "campfire", "crt", "modern", "openclaw"]);
  });

  it("skips invalid JSON with a reason, keeping the rest", async () => {
    const userDir = await tempDir();
    await fs.writeFile(path.join(userDir, "broken.json"), "{ not json");
    const { skins, skipped } = await listSkins({ shippedDir: resolveSkinsShippedDir(), userDir, readDir: fsReadDir, readFile: fsReadFile });
    expect(skins.map((s) => s.id).sort()).toEqual(["arcade", "campfire", "crt", "modern", "openclaw"]);
    expect(skipped).toHaveLength(1);
    expect(skipped[0]?.file).toContain("broken.json");
    expect(skipped[0]?.reason.length).toBeGreaterThan(0);
  });

  it("skips a file that fails the schema, with the zod message", async () => {
    const userDir = await tempDir();
    await fs.writeFile(path.join(userDir, "half.json"), JSON.stringify({ id: "half", label: "Half" }));
    const { skins, skipped } = await listSkins({ shippedDir: resolveSkinsShippedDir(), userDir, readDir: fsReadDir, readFile: fsReadFile });
    expect(skins.find((s) => s.id === "half")).toBeUndefined();
    expect(skipped).toHaveLength(1);
    expect(skipped[0]?.reason).toContain("tokens");
  });

  it("never throws when a directory is missing", async () => {
    const missing = path.join(await tempDir(), "does-not-exist");
    const { skins, skipped } = await listSkins({ shippedDir: resolveSkinsShippedDir(), userDir: missing, readDir: fsReadDir, readFile: fsReadFile });
    expect(skins.map((s) => s.id).sort()).toEqual(["arcade", "campfire", "crt", "modern", "openclaw"]);
    expect(skipped).toEqual([]);
  });
});

describe("resolveSkin", () => {
  it("falls back to openclaw when no id is given", async () => {
    const { skins } = await listSkins({ shippedDir: resolveSkinsShippedDir(), readDir: fsReadDir, readFile: fsReadFile });
    expect(resolveSkin(skins, undefined).id).toBe("openclaw");
  });

  it("falls back to openclaw when the id is unknown", async () => {
    const { skins } = await listSkins({ shippedDir: resolveSkinsShippedDir(), readDir: fsReadDir, readFile: fsReadFile });
    expect(resolveSkin(skins, "nonexistent").id).toBe("openclaw");
  });

  it("falls back to a hardcoded openclaw skin when the list is empty", () => {
    expect(resolveSkin([], undefined).id).toBe("openclaw");
  });

  it("returns the matching skin by id (arcade still selectable)", async () => {
    const { skins } = await listSkins({ shippedDir: resolveSkinsShippedDir(), readDir: fsReadDir, readFile: fsReadFile });
    expect(resolveSkin(skins, "arcade").id).toBe("arcade");
  });

  it("a manifest with no ui.skin resolves to openclaw, whose fallback mirrors skins/openclaw.json", async () => {
    const { skins } = await listSkins({ shippedDir: resolveSkinsShippedDir(), readDir: fsReadDir, readFile: fsReadFile });
    expect(resolveSkin(skins, undefined)).toEqual(skins.find((s) => s.id === "openclaw"));
    expect(resolveSkin([], undefined)).toEqual(skins.find((s) => s.id === "openclaw"));
  });
});

describe("scanlines flag defaults (T3)", () => {
  it("the openclaw default skin matches OpenClaw Control UI dark tokens and font", async () => {
    const { skins } = await listSkins({ shippedDir: resolveSkinsShippedDir(), readDir: fsReadDir, readFile: fsReadFile });
    const openclaw = skins.find((s) => s.id === "openclaw");
    expect(openclaw?.tokens).toMatchObject({
      bg: "#0e1015",
      bg2: "#13151b",
      tile: "#191c24",
      tile2: "#1f2330",
      ink: "#f4f4f5",
      dim: "#8b8b94",
      gold: "#ff5c5c",
      cyan: "#14b8a6",
    });
    expect(openclaw?.font).toContain("Instrument Sans");
    expect(openclaw?.flags?.scanlines).toBe(false);
    expect(resolveSkin([], undefined).flags?.scanlines).toBe(false);
  });

  it("campfire ships scanlines off and crt keeps them on", async () => {
    const { skins } = await listSkins({ shippedDir: resolveSkinsShippedDir(), readDir: fsReadDir, readFile: fsReadFile });
    expect(skins.find((s) => s.id === "campfire")?.flags?.scanlines).toBe(false);
    expect(skins.find((s) => s.id === "crt")?.flags?.scanlines).toBe(true);
  });
});

describe("skinSchema", () => {
  const base: Skin = {
    id: "test",
    label: "Test",
    tokens: {
      bg: "#000", bg2: "#000", ink: "#fff", dim: "#999", gold: "#ff0", hot: "#f0f",
      cyan: "#0ff", lime: "#0f0", red: "#f00", orange: "#fa0", shadow: "#000", tile: "#111", tile2: "#222",
    },
  };

  it("refuses a font containing url(", () => {
    const result = skinSchema.safeParse({ ...base, font: 'url(javascript:alert(1))' });
    expect(result.success).toBe(false);
  });

  it("refuses a font containing @import", () => {
    const result = skinSchema.safeParse({ ...base, font: '@import "evil.css"' });
    expect(result.success).toBe(false);
  });

  it("accepts a plain font stack", () => {
    const result = skinSchema.safeParse({ ...base, font: "system-ui, sans-serif" });
    expect(result.success).toBe(true);
  });
});

describe("skin shape tokens (T1)", () => {
  const base: Skin = {
    id: "test",
    label: "Test",
    tokens: {
      bg: "#000", bg2: "#000", ink: "#fff", dim: "#999", gold: "#ff0", hot: "#f0f",
      cyan: "#0ff", lime: "#0f0", red: "#f00", orange: "#fa0", shadow: "#000", tile: "#111", tile2: "#222",
    },
  };

  it("a color-only skin (no shape block) parses", () => {
    const result = skinSchema.safeParse(base);
    expect(result.success).toBe(true);
  });

  it("a color-only skin resolves to the default shape", () => {
    expect(resolveSkinShape(base)).toEqual({
      radius: "0",
      borderWidth: "standard",
      density: "compact",
      caseStyle: "upper",
      shadowStyle: "hard",
      motion: "arcade",
      tileStyle: "cabinet",
    });
  });

  it("a partial shape block fills only the unset keys from the defaults", () => {
    const skin: Skin = { ...base, shape: { radius: "lg" } };
    expect(resolveSkinShape(skin)).toEqual({
      radius: "lg",
      borderWidth: "standard",
      density: "compact",
      caseStyle: "upper",
      shadowStyle: "hard",
      motion: "arcade",
      tileStyle: "cabinet",
    });
  });

  it("rejects an out-of-enum shape value", () => {
    const result = skinSchema.safeParse({ ...base, shape: { shadowStyle: "neon" } });
    expect(result.success).toBe(false);
  });

  it("rejects an unknown shape key (strict object)", () => {
    const result = skinSchema.safeParse({ ...base, shape: { color: "#fff" } });
    expect(result.success).toBe(false);
  });

  it("shipped modern.json resolves the modern shape (tileStyle card)", async () => {
    const { skins } = await listSkins({ shippedDir: resolveSkinsShippedDir(), readDir: fsReadDir, readFile: fsReadFile });
    const modern = skins.find((s) => s.id === "modern");
    expect(modern).toBeDefined();
    expect(resolveSkinShape(modern as Skin)).toEqual({
      radius: "md",
      borderWidth: "hairline",
      density: "cozy",
      caseStyle: "sentence",
      shadowStyle: "soft",
      motion: "none",
      tileStyle: "card",
    });
  });

  it("shipped arcade.json and crt.json have no shape block and resolve to the default shape (tileStyle cabinet)", async () => {
    const { skins } = await listSkins({ shippedDir: resolveSkinsShippedDir(), readDir: fsReadDir, readFile: fsReadFile });
    for (const id of ["arcade", "crt"] as const) {
      const skin = skins.find((s) => s.id === id);
      expect(skin).toBeDefined();
      expect(skin?.shape).toBeUndefined();
      expect(resolveSkinShape(skin as Skin).tileStyle).toBe("cabinet");
      expect(resolveSkinShape(skin as Skin)).toEqual({
        radius: "0",
        borderWidth: "standard",
        density: "compact",
        caseStyle: "upper",
        shadowStyle: "hard",
        motion: "arcade",
        tileStyle: "cabinet",
      });
    }
  });
});

// F7: skins.ts's resolveSkinShape/SHAPE_DEFAULTS are hand-ported into the browser runtime string
// (panel-app.ts can hold no imports — see its file header) by applySkin, which merges a skin's
// shape the same way and then turns the 7 resolved keys into CSS custom properties. Nothing
// previously checked that hand-port against this module. This extracts applySkin's actual code out
// of PANEL_APP_SOURCE and runs it, then compares its output against values computed by calling the
// real resolveSkinShape() here and translating its result through applySkin's own enum->CSS tables
// (also extracted, never retyped) — so a default that drifts between the two modules, or a
// translation table edited in only one place, fails loudly instead of silently.

type ShapeCssTables = {
  RADIUS_PX: Record<string, string>;
  BORDER_SCALE: Record<string, string>;
  DENSITY_SCALE: Record<string, string>;
  CASE_TRANSFORM: Record<string, string>;
  CASE_TRACKING_SCALE: Record<string, string>;
  SHADOW_HARD_SCALE: Record<string, string>;
  SHADOW_SOFT: Record<string, string>;
  TILE_BEVEL: Record<string, string>;
  MOTION_ON: Record<string, boolean>;
};

/** The 9 shape-key -> CSS-value lookup tables applySkin declares inline, extracted verbatim (never
 * retyped) so the expected side of the parity check below can never itself drift from what the
 * runtime actually uses to turn a resolved SkinShape into custom properties. */
function loadShapeCssTables(): ShapeCssTables {
  const names: (keyof ShapeCssTables)[] = [
    "RADIUS_PX",
    "BORDER_SCALE",
    "DENSITY_SCALE",
    "CASE_TRANSFORM",
    "CASE_TRACKING_SCALE",
    "SHADOW_HARD_SCALE",
    "SHADOW_SOFT",
    "TILE_BEVEL",
    "MOTION_ON",
  ];
  const body =
    names.map((n) => extractVarDecl(PANEL_APP_SOURCE, n)).join("\n") +
    "\nreturn { " +
    names.map((n) => `${n}: ${n}`).join(", ") +
    " };";
  return new Function(body)() as ShapeCssTables;
}

/** The CSS custom properties a resolved SkinShape should produce, computed only from the tables
 * above — never a second hand-typed copy of applySkin's own literals. */
function expectedShapeCss(shape: SkinShape, tables: ShapeCssTables): Record<string, string> {
  const motionOn = tables.MOTION_ON[shape.motion];
  return {
    "--radius": tables.RADIUS_PX[shape.radius]!,
    "--border-scale": tables.BORDER_SCALE[shape.borderWidth]!,
    "--density-scale": tables.DENSITY_SCALE[shape.density]!,
    "--case-transform": tables.CASE_TRANSFORM[shape.caseStyle]!,
    "--case-tracking-scale": tables.CASE_TRACKING_SCALE[shape.caseStyle]!,
    "--shadow-hard-scale": tables.SHADOW_HARD_SCALE[shape.shadowStyle]!,
    "--shadow-soft": tables.SHADOW_SOFT[shape.shadowStyle]!,
    "--tile-bevel": tables.TILE_BEVEL[shape.tileStyle]!,
    "--anim-blink": motionOn ? "blink" : "none",
    "--anim-pulse": motionOn ? "pulse" : "none",
    "--anim-victory-shake": motionOn ? "victory-shake" : "none",
    "--anim-bob": motionOn ? "avatar-bob" : "none",
  };
}

/** Evaluates applySkin exactly as it appears in PANEL_APP_SOURCE against a fake
 * document.documentElement that just records every style.setProperty call. Every case below passes
 * tokens: {}, so the only properties ever recorded are the 11 shape-derived ones under comparison. */
function runRuntimeApplySkin(skin: unknown): Record<string, string> {
  const props: Record<string, string> = {};
  const fakeDocument = {
    documentElement: {
      style: {
        setProperty(name: string, value: string) {
          props[name] = value;
        },
        removeProperty() {
          /* not exercised: every case here sets tokens: {} */
        },
      },
      classList: { toggle() {} },
    },
  };
  const body = extractFunction(PANEL_APP_SOURCE, "applySkin") + "\nreturn applySkin;";
  const factory = new Function("document", body) as (d: unknown) => (skin: unknown) => void;
  factory(fakeDocument)(skin);
  return props;
}

describe("applySkin's shape merge — runtime hand-port matches skins.ts's resolveSkinShape (F7)", () => {
  const tables = loadShapeCssTables();

  function expectParity(skin: Pick<Skin, "shape">) {
    const expected = expectedShapeCss(resolveSkinShape(skin), tables);
    const actual = runRuntimeApplySkin({ tokens: {}, shape: skin.shape });
    expect(actual).toEqual(expected);
  }

  it("agrees with no shape block at all", () => {
    expectParity({});
  });

  it("agrees with an empty shape object (partial-override merge, not a full replace)", () => {
    expectParity({ shape: {} });
  });

  it("agrees with every field fully overridden together (a modern-skin-shaped custom skin)", () => {
    expectParity({
      shape: {
        radius: "md",
        borderWidth: "hairline",
        density: "cozy",
        caseStyle: "sentence",
        shadowStyle: "soft",
        motion: "none",
        tileStyle: "card",
      },
    });
  });

  // Every enum value of every field, one at a time (F7 asks for "every enum value").
  const ENUMS: Record<string, string[]> = {
    radius: ["0", "sm", "md", "lg"],
    borderWidth: ["hairline", "standard", "heavy"],
    density: ["compact", "cozy"],
    caseStyle: ["upper", "sentence"],
    shadowStyle: ["hard", "soft", "none"],
    motion: ["none", "arcade"],
    tileStyle: ["cabinet", "card"],
  };
  for (const [field, values] of Object.entries(ENUMS)) {
    for (const value of values) {
      it(`agrees with ${field}: ${value}`, () => {
        expectParity({ shape: { [field]: value } as Skin["shape"] });
      });
    }
  }
});

describe("applySkin openclaw-native host theme & parseImportedSkin", () => {
  function runFullApplySkin(skin: unknown, hostTheme?: { mode: string; tokens: Record<string, string> }) {
    const props: Record<string, string> = {};
    const classes = new Map<string, boolean>();
    const fakeDocument = {
      documentElement: {
        style: {
          setProperty(name: string, value: string) {
            props[name] = value;
          },
          removeProperty(name: string) {
            delete props[name];
          },
        },
        classList: {
          toggle(name: string, force?: boolean) {
            if (force !== undefined) classes.set(name, Boolean(force));
            else classes.set(name, !classes.get(name));
          },
        },
      },
    };
    const body = extractFunction(PANEL_APP_SOURCE, "applySkin") + "\nreturn applySkin;";
    const fn = new Function("document", "state", body)(fakeDocument, { hostTheme }) as (s: unknown) => void;
    fn(skin);
    return { props, classes };
  }

  it("sets openclaw-native, host-light, --font-content, and --on-accent from host theme", () => {
    const res = runFullApplySkin(
      { id: "openclaw", font: '"Instrument Sans", sans-serif', tokens: { bg: "#0e1015" } },
      { mode: "light", tokens: { surface: "#faf9f7", elevated: "#ffffff", "text-strong": "#211e1a", accent: "#bd4531", "accent-fill": "#a83c29", "accent-fg": "#ffffff", border: "#e8e4dc", "border-strong": "#d6d0c5", "font-body": '"Instrument Sans", sans-serif' } },
    );
    expect(res.classes.get("openclaw-native")).toBe(true);
    expect(res.classes.get("host-light")).toBe(true);
    expect(res.props["--bg"]).toBe("#faf9f7");
    expect(res.props["--tile2"]).toBe("#ffffff");
    expect(res.props["--ink"]).toBe("#211e1a");
    expect(res.props["--gold"]).toBe("#bd4531");
    expect(res.props["--on-accent"]).toBe("#ffffff");
    expect(res.props["--accent-fill"]).toBe("#a83c29");
    expect(res.props["--border-subtle"]).toBe("#e8e4dc");
    expect(res.props["--border-strong"]).toBe("#d6d0c5");
    expect(res.props["--font-content"]).toContain("Instrument Sans");

    const camp = runFullApplySkin({ id: "campfire", font: '"Pixelify Sans", sans-serif', tokens: { bg: "#120e24" } });
    expect(camp.classes.get("openclaw-native")).toBe(false);
    expect(camp.classes.get("host-light")).toBe(false);
    expect(camp.props["--font-content"]).toBeUndefined();
    expect(camp.props["--on-accent"]).toBeUndefined();
  });

  it("follows the host's radius, body and strong text, and derives the hot accent from the host accent", () => {
    const dark = runFullApplySkin(
      { id: "openclaw", tokens: { hot: "#ff7070" }, shape: { radius: "md" } },
      { mode: "dark", tokens: { radius: "3px", text: "#bcbcc0", "text-strong": "#f4f4f5", accent: "#ff5c5c" } },
    );
    expect(dark.props["--radius"]).toBe("3px");
    expect(dark.props["--ink"]).toBe("#f4f4f5");
    expect(dark.props["--ink-body"]).toBe("#bcbcc0");
    expect(dark.props["--hot"]).toBe("color-mix(in srgb, #ff5c5c 85%, white)");

    const light = runFullApplySkin({ id: "openclaw", tokens: {} }, { mode: "light", tokens: { accent: "#b8326f", text: "#403c35" } });
    expect(light.props["--hot"]).toBe("color-mix(in srgb, #b8326f 85%, black)");
    expect(light.props["--ink"]).toBe("#403c35");

    const camp = runFullApplySkin({ id: "campfire", tokens: { hot: "#ff4d6d" }, shape: { radius: "md" } }, { mode: "dark", tokens: { radius: "3px", text: "#bcbcc0", accent: "#ff5c5c" } });
    expect(camp.props["--radius"]).toBe("8px");
    expect(camp.props["--ink-body"]).toBeUndefined();
    expect(camp.props["--hot"]).toBe("#ff4d6d");
  });

  it("keeps the native blocked bubble independent from the host accent color", () => {
    expect(STYLE_HOME_CAMP).toContain("html.openclaw-native .cm-bubble.blocked { --bub: color-mix(in srgb, var(--red) 18%, var(--tile)); color: var(--ink); }");
  });

  it("validates imported skin JSON and rejects malformed, oversized, bad hex, or forbidden font CSS", () => {
    const varDecl = (name: string) => {
      const start = PANEL_APP_SOURCE.indexOf("var " + name + " = ");
      if (start === -1) throw new Error("var not found: " + name);
      return PANEL_APP_SOURCE.slice(start, PANEL_APP_SOURCE.indexOf(";", start) + 1);
    };
    const body =
      ["SKIN_TOKEN_KEYS", "SKIN_SHAPE_FIELDS", "SKIN_IMPORT_MAX_BYTES"].map(varDecl).join("\n") +
      "\n" +
      ["kebab", "parseImportedSkin"].map((n) => extractFunction(PANEL_APP_SOURCE, n)).join("\n") +
      "\nreturn parseImportedSkin;";
    const parseImportedSkin = new Function(body)() as (raw: string) => { ok: boolean; errors?: string[]; skin?: { label: string; tokens: Record<string, string> } };

    const validTokens = {
      bg: "#0e1015", bg2: "#13151b", ink: "#f4f4f5", dim: "#8b8b94", gold: "#ff5c5c",
      hot: "#ff7070", cyan: "#14b8a6", lime: "#22c55e", red: "#f87171", orange: "#f59e0b",
      shadow: "#000000", tile: "#191c24", tile2: "#1f2330",
    };
    const ok = parseImportedSkin(JSON.stringify({ label: "Studio Dark", tokens: validTokens, font: "Inter, sans-serif", shape: { radius: "md" } }));
    expect(ok.ok).toBe(true);
    expect(ok.skin?.label).toBe("Studio Dark");
    expect(ok.skin?.tokens.gold).toBe("#ff5c5c");

    expect(parseImportedSkin("{bad json").ok).toBe(false);
    expect(parseImportedSkin("x".repeat(33000)).ok).toBe(false);
    expect(parseImportedSkin("語".repeat(12000)).errors?.[0]).toContain("too large");
    expect(parseImportedSkin(JSON.stringify({ label: "Bad", tokens: { ...validTokens, bg: "red" } })).ok).toBe(false);
    expect(parseImportedSkin(JSON.stringify({ label: "Bad Font", tokens: validTokens, font: "url(https://evil.example)" })).ok).toBe(false);
    expect(parseImportedSkin(JSON.stringify({ label: "Bad Flag", tokens: validTokens, flags: { pixelate: "false" } })).ok).toBe(false);
    expect(parseImportedSkin(JSON.stringify({ label: "Bad Shape", tokens: validTokens, shape: { radius: "huge" } })).ok).toBe(false);
  });
});
