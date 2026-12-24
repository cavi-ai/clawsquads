import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createManifestAtomic, writeManifestAtomic } from "../../../src/manifest/manifest-write.js";
import { readSquadManifest } from "../../../src/manifest/squad-manifest-file.js";
import { parseSquadManifest } from "../../../src/manifest/squad-manifest.js";
import { withSetupRouting } from "../../../src/squad/routing/model-routing.js";
import { instantiatePreset, loadPreset } from "../../../src/templates/presets.js";

import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { PANEL_STYLE } from "../../../src/control-ui/panel/panel-style.js";
import { loadManifestFormHelpers } from "../../helpers/manifest-form-runtime.js";
import { extractFunction, makeFn } from "../../helpers/runtime-source.js";
import { type ScanEphemeral, loadScanHelpers, loadFieldMarkupHelpers, scanSnapshot, scanCandidateFixture, baseScanState, fullResolvedSkin, fullSkinFields } from "../../helpers/panel-app-runtime.js";



describe("ephemeral owner and memory in the browser editor", () => {
  it("reopens a studio after changing only its sound notes model", async ({ onTestFinished }) => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "studio-models-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const file = path.join(dir, "squad.json");
    const raw = instantiatePreset(await loadPreset("media-studio"), {
      squadId: "studio", sharedDir: path.join(dir, "shared"), privateRoot: path.join(dir, "private"),
    });
    const initial = parseSquadManifest(withSetupRouting(raw, "current", undefined, {
      roleModels: { audio: "local/audio", video: "local/video", "sound-notes": "local/notes" },
    }));
    if (!initial.ok) throw new Error(initial.errors.join(", "));
    await createManifestAtomic(file, initial.manifest);
    const snapshot = { manifest: await readSquadManifest(file) };
    const { formForEphemeral, buildProposedManifest } = loadManifestFormHelpers();
    const form = formForEphemeral(snapshot, "studio-sound-notes");
    expect(form.fields.model).toBe("local/notes");
    form.fields.model = "local/updated";
    const edited = parseSquadManifest(buildProposedManifest(snapshot, form).manifest);
    if (!edited.ok) throw new Error(edited.errors.join(", "));
    await writeManifestAtomic(file, edited.manifest);
    const reopened = await readSquadManifest(file);
    const models = Object.fromEntries(reopened.specialists.map(s => [s.id, s.model]));
    expect(models).toMatchObject({ "studio-audio": "local/audio", "studio-video": "local/video" });
    expect(reopened.ephemerals).toEqual(initial.manifest.ephemerals.map(p =>
      p.id === form.id ? { ...p, model: "local/updated" } : p));
    expect(formForEphemeral({ manifest: reopened }, form.id).fields.model).toBe("local/updated");
  });
  it("keeps private access and role policy intact when the operator changes a model", () => {
    const profile = {
      id: "notes", purpose: "Track continuity", owner: "audio", memory: "private", effort: "high", thinking: "max",
      model: "local/old", persona: "Use approved decisions.", openshellPolicy: { landlock: "hard_requirement" },
      tools: { allow: ["write", "memory_search", "memory_get"], deny: ["exec"] }, identity: { emoji: "📒" },
    };
    const snapshot = { manifest: {
      coordinator: { id: "producer" }, specialists: [{ id: "audio", identity: { name: "Sound & Music" } }],
      ephemerals: [profile], sandbox: { enabled: true, backend: "openshell" },
    } };
    const { formForEphemeral, buildProposedManifest } = loadManifestFormHelpers();
    const form = formForEphemeral(snapshot, "notes");
    const { fieldMarkup } = loadFieldMarkupHelpers(snapshot);
    expect(fieldMarkup("owner", form.fields.owner, form)).toContain('value="audio" selected>Sound &amp; Music');
    const memory = fieldMarkup("memory", form.fields.memory, form);
    expect(memory).toContain('value="private" selected');
    expect(memory).toContain("memory_search, memory_get, write");
    expect(fieldMarkup("thinking", form.fields.thinking, form)).toContain('value="max" selected');
    form.fields.model = "local/new";
    expect(buildProposedManifest(snapshot, form).manifest?.ephemerals).toEqual([{ ...profile, model: "local/new" }]);
    form.fields.toolsAllow = "write";
    expect(buildProposedManifest(snapshot, form).errors).toEqual([expect.stringContaining("memory_search")]);
    form.fields.memory = "";
    expect(buildProposedManifest(snapshot, form).manifest?.ephemerals).toEqual([expect.not.objectContaining({ memory: "private" })]);
  });
});

describe("discardScanProposal / approveScanProposal", () => {
  it("discard drops the proposal and returns to the checklist without posting", () => {
    const state = baseScanState({ scanAskResult: { candidates: [scanCandidateFixture()], proposal: [] } });
    const post = vi.fn();
    const { discardScanProposal } = loadScanHelpers(scanSnapshot(), state, post, vi.fn(), vi.fn(), vi.fn());
    discardScanProposal();
    expect(state.scanAskResult).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it("approve posts the coordinator's proposal, falling back to the plain derivation for any candidate it did not cover", async () => {
    const candidates = [scanCandidateFixture({ name: "chain-auditor" }), scanCandidateFixture({ name: "frontend-lead" })];
    const proposal: ScanEphemeral[] = [{ id: "chain-specialist", purpose: "Own the chain", skills: ["chain-auditor"], model: "opus" }];
    const snapshot = scanSnapshot();
    const state = baseScanState({ scanAskResult: { candidates, proposal } });
    const post = vi.fn(() => Promise.resolve({ ok: true, snapshot: { manifest: snapshot.manifest } }));
    const go = vi.fn();
    const poll = vi.fn();
    const { approveScanProposal } = loadScanHelpers(snapshot, state, post, vi.fn(), poll, go);

    await approveScanProposal();

    const [path, body] = post.mock.calls[0] as [string, { manifest: { ephemerals: unknown[] } }];
    expect(path).toBe("/plugins/clawsquads/panel/manifest");
    expect(body.manifest.ephemerals).toEqual([
      { id: "chain-specialist", purpose: "Own the chain", skills: ["chain-auditor"], model: "opus" },
      candidates[1].proposedEphemeral,
    ]);
    expect(state.scanAskResult).toBeNull();
    expect(state.scan).toBeNull();
    expect(go).toHaveBeenCalledWith("#fight");
    expect(poll).toHaveBeenCalledTimes(1);
  });

  // F1: the server (panel-actions.ts) already strips sharedRoots/tools before this reply ever
  // reaches the tab; this proves the client's own defense-in-depth — if state.scanAskResult ever
  // carried them anyway (an older or misbehaving server), the manifest POST still would not.
  it("posts neither sharedRoots nor tools even when the coordinator's reply carried them", async () => {
    const candidates = [scanCandidateFixture({ name: "chain-auditor" })];
    const compromised = {
      id: "scout",
      purpose: "survey",
      skills: ["chain-auditor"],
      sharedRoots: ["/srv"],
      tools: { allow: ["Bash"] },
    } as unknown as ScanEphemeral;
    const snapshot = scanSnapshot();
    const state = baseScanState({ scanAskResult: { candidates, proposal: [compromised] } });
    const post = vi.fn(() => Promise.resolve({ ok: true, snapshot: { manifest: snapshot.manifest } }));
    const { approveScanProposal } = loadScanHelpers(snapshot, state, post, vi.fn(), vi.fn(), vi.fn());

    await approveScanProposal();

    const [, body] = post.mock.calls[0] as [string, { manifest: { ephemerals: Record<string, unknown>[] } }];
    expect(body.manifest.ephemerals).toEqual([{ id: "scout", purpose: "survey", skills: ["chain-auditor"] }]);
    expect(body.manifest.ephemerals[0]).not.toHaveProperty("sharedRoots");
    expect(body.manifest.ephemerals[0]).not.toHaveProperty("tools");
  });

  it("a failed approve leaves the proposal up and the manifest unposted", async () => {
    const candidates = [scanCandidateFixture({ name: "chain-auditor" })];
    const proposal: ScanEphemeral[] = [{ id: "chain-specialist", purpose: "Own the chain", skills: ["chain-auditor"] }];
    const state = baseScanState({ scanAskResult: { candidates, proposal } });
    const post = vi.fn(() => Promise.resolve({ ok: false, errors: ["refused"] }));
    const go = vi.fn();
    const { approveScanProposal } = loadScanHelpers(scanSnapshot(), state, post, vi.fn(), vi.fn(), go);
    await approveScanProposal();
    expect(state.scanAskResult).not.toBeNull();
    expect(go).not.toHaveBeenCalled();
  });
});

describe("scan-skills event wiring (source presence)", () => {
  it("wires the checklist checkbox and every scan-skills button, and routes /add=scan to renderScanSkills", () => {
    expect(PANEL_APP_SOURCE).toContain("data-scan-check");
    expect(PANEL_APP_SOURCE).toContain('"[data-scan-add]"');
    expect(PANEL_APP_SOURCE).toContain('"[data-scan-confirm-add]"');
    expect(PANEL_APP_SOURCE).toContain('"[data-scan-cancel-add]"');
    expect(PANEL_APP_SOURCE).toContain('"[data-scan-ask]"');
    expect(PANEL_APP_SOURCE).toContain('"[data-scan-approve]"');
    expect(PANEL_APP_SOURCE).toContain('"[data-scan-discard]"');
    expect(PANEL_APP_SOURCE).toContain('if (state.add === "scan" || state.add.indexOf("scan:") === 0) return renderScanSkills();');
  });
});

// T5 (skin geometry): applySkin resolves a skin's `shape` block (skins.ts's SkinShape — radius,
// borderWidth, density, caseStyle, shadowStyle, motion, tileStyle) the same way skins.ts's
// resolveSkinShape does (default-then-override), then turns the 7 resolved keys into the CSS
// custom properties panel-style.ts's rules read. This runtime carries no imports (see file
// header), so the merge is hand-mirrored in applySkin rather than calling resolveSkinShape.
type FakeStyle = { props: Record<string, string>; removed: string[] };
type FakeRoot = { style: FakeStyle; classes: Set<string> };

/** Evaluates `applySkin` exactly as it appears in PANEL_APP_SOURCE against a fake
 * `document.documentElement` that just records every `style.setProperty`/`removeProperty` call and
 * `classList.toggle` — the same fake-document pattern loadInputListener above uses. */
function loadApplySkin(): { applySkin: (skin: unknown) => void; root: FakeRoot } {
  const props: Record<string, string> = {};
  const removed: string[] = [];
  const classes = new Set<string>();
  const fakeDocument = {
    documentElement: {
      style: {
        setProperty(name: string, value: string) {
          props[name] = value;
        },
        removeProperty(name: string) {
          removed.push(name);
          delete props[name];
        },
      },
      classList: {
        toggle(cls: string, on: boolean) {
          if (on) classes.add(cls);
          else classes.delete(cls);
        },
      },
    },
  };
  const body = extractFunction(PANEL_APP_SOURCE, "applySkin") + "\nreturn applySkin;";
  const factory = makeFn("document", body) as (d: unknown) => (skin: unknown) => void;
  const applySkin = factory(fakeDocument);
  return { applySkin, root: { style: { props, removed }, classes } };
}

const ARCADE_SHAPE_PROPS = {
  "--radius": "0px",
  "--border-scale": "1",
  "--density-scale": "1",
  "--case-transform": "uppercase",
  "--case-tracking-scale": "1",
  "--shadow-hard-scale": "1",
  "--shadow-soft": "0 0 0 transparent",
  "--tile-bevel": "inset -6px -6px 0 rgba(0,0,0,0.25)",
  "--anim-blink": "blink",
  "--anim-pulse": "pulse",
  "--anim-victory-shake": "victory-shake",
  "--anim-bob": "avatar-bob",
};

describe("applySkin — v2 geometry (skins.ts's SkinShape)", () => {
  it("sets every one of the 7 shape keys' custom properties for a skin that overrides all of them", () => {
    const { applySkin, root } = loadApplySkin();
    applySkin({
      tokens: {},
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
    expect(root.style.props).toEqual({
      "--radius": "8px",
      "--border-scale": "0.5",
      "--density-scale": "1.4",
      "--case-transform": "none",
      "--case-tracking-scale": "0",
      "--shadow-hard-scale": "0",
      "--shadow-soft": "0 6px 18px rgba(0,0,0,.35)",
      "--tile-bevel": "none",
      "--anim-blink": "none",
      "--anim-pulse": "none",
      "--anim-victory-shake": "none",
      "--anim-bob": "none",
    });
  });

  it("resolves a skin with no `shape` block to the exact arcade defaults", () => {
    const { applySkin, root } = loadApplySkin();
    applySkin({ tokens: {} }); // arcade.json/crt.json today: no `shape` key at all
    expect(root.style.props).toEqual(ARCADE_SHAPE_PROPS);
  });

  it("resolves an empty `shape` object to the same arcade defaults (partial-override merge, not a full replace)", () => {
    const { applySkin, root } = loadApplySkin();
    applySkin({ tokens: {}, shape: {} });
    expect(root.style.props).toEqual(ARCADE_SHAPE_PROPS);
  });

  it("overrides only the keys a skin sets, leaving the rest at their arcade default", () => {
    const { applySkin, root } = loadApplySkin();
    applySkin({ tokens: {}, shape: { tileStyle: "card" } });
    expect(root.style.props).toEqual({ ...ARCADE_SHAPE_PROPS, "--tile-bevel": "none" });
  });
});

describe("PANEL_STYLE — v2 geometry reads applySkin's custom properties, not a literal", () => {
  it("has no hardcoded border-radius: every one of the rules this task converted reads var(--radius)", () => {
    expect(PANEL_STYLE).not.toMatch(/border-radius:\s*[0-9.]+px/);
    const radiusCount = [...PANEL_STYLE.matchAll(/border-radius: var\(--radius\)/g)].length;
    expect(radiusCount).toBeGreaterThanOrEqual(14);
  });

  it("has no hardcoded hard-offset box-shadow literal left (the old 'Npx Npx 0 var(--shadow)' form)", () => {
    expect(PANEL_STYLE).not.toMatch(/box-shadow:\s*-?\d+px -?\d+px 0 var\(--shadow\)/);
    expect(PANEL_STYLE).not.toMatch(/box-shadow:\s*inset -?\d+px -?\d+px 0 rgba\(0,0,0,0\.25\)/);
    const hardCount = [...PANEL_STYLE.matchAll(/var\(--shadow-hard-scale\)/g)].length;
    expect(hardCount).toBeGreaterThanOrEqual(8);
    expect(PANEL_STYLE).toContain("var(--shadow-soft)");
    expect(PANEL_STYLE).toContain("box-shadow: var(--tile-bevel)");
  });

  it("has no hardcoded 'text-transform: uppercase' literal left; the DISPLAY tier reads var(--case-transform)", () => {
    expect(PANEL_STYLE).not.toContain("text-transform: uppercase;");
    expect(PANEL_STYLE).not.toContain("letter-spacing: 0.06em;");
    const caseCount = [...PANEL_STYLE.matchAll(/text-transform: var\(--case-transform\)/g)].length;
    expect(caseCount).toBeGreaterThanOrEqual(1);
    // Content-tier resets (table.hs td.title, #drawer .form input, .tile .role/.meta, etc.) stay
    // hardcoded "none" — they are never uppercase regardless of skin, so caseStyle does not apply.
    expect(PANEL_STYLE).toContain("text-transform: none;");
  });

  it("gates blink/pulse/victory-shake by animation-name so motion: none stops them outright, not just slows them", () => {
    expect(PANEL_STYLE).toContain("animation: var(--anim-blink) 1s steps(2, start) infinite;");
    expect(PANEL_STYLE).toContain("animation: var(--anim-pulse) 1.6s ease-in-out infinite;");
    expect(PANEL_STYLE).toContain("animation: var(--anim-victory-shake) 0.09s steps(1) 6 alternate;");
  });

  it("still keeps the pixelate/scanlines root classes and every existing color token untouched", () => {
    expect(PANEL_STYLE).toContain(".pixelate .face img");
    expect(PANEL_STYLE).toContain(".scanlines body::after");
    expect(PANEL_STYLE).toMatch(/--tile2:\s*#1f2330;/);
  });
});

// ---------------------------------------------------------------------------------------------
// Skin customize editor (let the operator build their own theme, and preview it live): the
// "Customize…" option on the skin <select>, its pre-filled editor, the colour-picker/hex-text sync,
// the live preview, the save path (skinDraft alongside manifest.ui.skin), and the cancel/restore
// guarantee. Also covers the readForm()/applyDraft()/drawerFocusKey radio-group support the shape
// rows needed (no such field existed in this runtime before).

describe("skin customize editor — pre-fill and rendering (fieldMarkup's \"skin\" key)", () => {
  it("adds a Customize… option to the skin select, alongside the shipped/user skins", () => {
    const { fieldMarkup } = loadFieldMarkupHelpers({ skins: [{ id: "modern", label: "Modern" }, { id: "arcade", label: "Arcade" }], manifest: { ephemerals: [] } });
    const html = fieldMarkup("skin", "modern", { kind: "squad", id: "squad", fields: fullSkinFields({ skin: "modern" }) });
    expect(html).toContain("Customize…");
    expect(html).toContain('<option value="__customize__">Customize…</option>');
    expect(html).toContain('<option value="modern" selected>Modern</option>');
  });

  it("formForSquad pre-fills the editor's fields from SNAPSHOT.skin — the currently resolved skin — never blank", () => {
    const { formForSquad } = loadManifestFormHelpers();
    const snapshot = {
      manifest: { id: "s", sharedDir: "/s", privateRoot: "/p", coordinator: { id: "a" }, specialists: [], ephemerals: [], sandbox: { enabled: true } },
      skin: fullResolvedSkin(),
    };
    const form = formForSquad(snapshot);
    expect(form.fields.skinName).toBe("Modern");
    expect(form.fields.skinFont).toBe("system-ui, sans-serif");
    expect(form.fields.skinColorBg).toBe("#0f1115");
    expect(form.fields.skinColorTile2).toBe("#242a37");
    expect(form.fields.skinShapeRadius).toBe("md");
    expect(form.fields.skinShapeTileStyle).toBe("card");
    expect(form.fields.skinFlagScanlines).toBe("1");
    expect(form.fields.skinFlagPixelate).toBe("");
  });

  it("formForSquad still pre-fills sane (non-blank) shape defaults when SNAPSHOT.skin carries no shape block at all", () => {
    const { formForSquad } = loadManifestFormHelpers();
    const snapshot = {
      manifest: { id: "s", sharedDir: "/s", privateRoot: "/p", coordinator: { id: "a" }, specialists: [], ephemerals: [], sandbox: { enabled: true } },
      skin: { id: "arcade", label: "Arcade", tokens: {} },
    };
    const form = formForSquad(snapshot);
    expect(form.fields.skinShapeRadius).toBe("0");
    expect(form.fields.skinShapeMotion).toBe("arcade");
    expect(form.fields.skinShapeTileStyle).toBe("cabinet");
  });

  it("renders the editor open (not hidden) and pre-filled once the select's value is Customize…", () => {
    const { fieldMarkup } = loadFieldMarkupHelpers({ skins: [{ id: "modern", label: "Modern" }], manifest: { ephemerals: [] } });
    const html = fieldMarkup("skinEditor", "__customize__", { kind: "squad", id: "squad", fields: fullSkinFields() });
    expect(html).toContain('data-skin-editor="1"');
    expect(html).not.toMatch(/data-skin-editor="1"\s*hidden/);
    expect(html).toContain('value="#0f1115"');
    expect(html).toMatch(/name="skinShapeRadius"[^>]*value="md" checked/);
    expect(html).toContain('data-f="skinName" value="Modern"');
  });

  it("renders the editor hidden when a plain named skin (not Customize…) is selected", () => {
    const { fieldMarkup } = loadFieldMarkupHelpers({ skins: [{ id: "modern", label: "Modern" }], manifest: { ephemerals: [] } });
    const html = fieldMarkup("skinEditor", "modern", { kind: "squad", id: "squad", fields: fullSkinFields({ skin: "modern" }) });
    expect(html).toMatch(/data-skin-editor="1"\s*hidden/);
  });

  it("reports a collision under the Name field when the typed name's id already names a listed skin", () => {
    const { fieldMarkup } = loadFieldMarkupHelpers({ skins: [{ id: "modern", label: "Modern" }], manifest: { ephemerals: [] } });
    const html = fieldMarkup("skinEditor", "__customize__", { kind: "squad", id: "squad", fields: fullSkinFields({ skinName: "Modern" }) });
    expect(html).toContain('This replaces the existing "Modern" skin.');
    const htmlNoCollision = fieldMarkup("skinEditor", "__customize__", { kind: "squad", id: "squad", fields: fullSkinFields({ skinName: "My Brand Theme" }) });
    expect(htmlNoCollision).not.toContain("This replaces the existing");
  });
});
