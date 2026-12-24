import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import {
  buildProposedManifest,
  formForSquad,
  MEMORY_ADAPTER_OPTIONS,
} from "../../../src/tab-rules/edit-model.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import { openclawCliRunner } from "../../../src/runners/claws-add-runner.js";
import { createSquad } from "../../../src/squad/lifecycle/create-squad.js";
import { createSquadRegistry } from "../../../src/squad/squad-registry.js";
import { listPresetSummaries } from "../../../src/templates/presets.js";
import { TAB_RULES_SOURCE } from "../../../src/tab-rules/index.js";
import { extractFunction } from "../../helpers/runtime-source.js";

function squadManifest(overrides: Record<string, unknown> = {}): SquadManifest {
  const parsed = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/srv/alpha/shared",
    privateRoot: "/srv/alpha/private",
    coordinator: { id: "alpha-lead", role: "coordinator" },
    specialists: [],
    ephemerals: [],
    ...overrides,
  });
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  return parsed.manifest;
}

function loadRuntimeSquadEdit() {
  const code = `
    ${TAB_RULES_SOURCE}
    var FIELD_LABELS = {
      name: "Name", runsIn: "Where work runs", sandboxImage: "Docker image", sandboxNetwork: "Docker network",
      memoryAdapter: "Memory adapter", memoryVaultPath: "Obsidian vault path",
      skin: "Look", dashboards: "Dashboards", victory: "Victory",
    };
    var CHOICES = {};
    var state = { draft: null, catalog: null };
    function esc(s) {
      return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }
    function fieldFindings() { return []; }
    ${extractFunction(PANEL_APP_SOURCE, "humanizeId")}
    ${extractFunction(PANEL_APP_SOURCE, "drawerSections")}
    ${extractFunction(PANEL_APP_SOURCE, "fieldMarkup")}
    return { formForSquad, buildProposedManifest, drawerSections, fieldMarkup, state };
  `;
  return new Function(code)() as {
    formForSquad: (s: unknown) => { kind: string; id: string; isNew: boolean; fields: Record<string, string> };
    buildProposedManifest: (s: unknown, f: unknown) => { manifest?: SquadManifest; errors?: string[] };
    drawerSections: (f: unknown) => { simple: string[]; advanced: string[] };
    fieldMarkup: (k: string, v: string, f: unknown) => string;
    state: { draft: Record<string, string> | null };
  };
}

function loadRuntimeCreateWizard(snapshot: { createSkins?: Array<{ id: string; label: string }> } = {}) {
  const code = `
    var SNAPSHOT = ${JSON.stringify(snapshot)};
    function esc(s) {
      return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
    }
    ${extractFunction(PANEL_APP_SOURCE, "humanizeId")}
    ${extractFunction(PANEL_APP_SOURCE, "createArgs")}
    ${extractFunction(PANEL_APP_SOURCE, "presetPersonalizationFields")}
    return { createArgs, presetPersonalizationFields };
  `;
  return new Function(code)() as {
    createArgs: (d: Record<string, unknown>) => Record<string, unknown>;
    presetPersonalizationFields: (d: Record<string, unknown>, p: unknown) => string;
  };
}

describe("Squad Settings memory adapter (TS + panel-app lockstep)", () => {
  const runtime = loadRuntimeSquadEdit();

  it("defaults absent memory config to knowledge and omits manifest.memory on save", () => {
    const snap = { manifest: squadManifest(), members: [], ephemerals: [] };
    const tsForm = formForSquad(snap);
    const jsForm = runtime.formForSquad(snap);
    expect(tsForm.fields.memoryAdapter).toBe("knowledge");
    expect(tsForm.fields.memoryVaultPath).toBe("");
    expect(jsForm.fields.memoryAdapter).toBe("knowledge");
    expect(jsForm.fields.memoryVaultPath).toBe("");

    const tsOut = buildProposedManifest(snap, tsForm);
    const jsOut = runtime.buildProposedManifest(snap, jsForm);
    expect("manifest" in tsOut && (tsOut.manifest as SquadManifest).memory).toBeUndefined();
    expect(jsOut.manifest?.memory).toBeUndefined();
  });

  it("persists obsidian-vault with absolute vaultPath and drops vaultPath when switching adapters", () => {
    const snap = {
      manifest: squadManifest({ memory: { adapter: "obsidian-vault", vaultPath: "/srv/vaults/team" } }),
      members: [],
      ephemerals: [],
    };
    const tsForm = formForSquad(snap);
    const jsForm = runtime.formForSquad(snap);
    expect(tsForm.fields.memoryAdapter).toBe("obsidian-vault");
    expect(tsForm.fields.memoryVaultPath).toBe("/srv/vaults/team");
    expect(jsForm.fields.memoryAdapter).toBe("obsidian-vault");
    expect(jsForm.fields.memoryVaultPath).toBe("/srv/vaults/team");

    for (const adapter of ["sqlite-markdown", "openclaw-canonical"] as const) {
      const editedTs = { ...tsForm, fields: { ...tsForm.fields, memoryAdapter: adapter } };
      const editedJs = { ...jsForm, fields: { ...jsForm.fields, memoryAdapter: adapter } };
      const tsOut = buildProposedManifest(snap, editedTs);
      const jsOut = runtime.buildProposedManifest(snap, editedJs);
      expect("manifest" in tsOut && (tsOut.manifest as SquadManifest).memory).toEqual({ adapter });
      expect(jsOut.manifest?.memory).toEqual({ adapter });
    }
  });

  it("rejects empty, relative, or overlong obsidian-vault paths with plain copy in TS and runtime", () => {
    const snap = { manifest: squadManifest(), members: [], ephemerals: [] };
    const cases = ["", "   ", "notes/vault", `/${"a".repeat(1024)}`];
    for (const vaultPath of cases) {
      const form = { ...formForSquad(snap), fields: { ...formForSquad(snap).fields, memoryAdapter: "obsidian-vault", memoryVaultPath: vaultPath } };
      const tsOut = buildProposedManifest(snap, form);
      const jsOut = runtime.buildProposedManifest(snap, form);
      expect("errors" in tsOut && tsOut.errors.length).toBe(1);
      expect(jsOut.errors).toEqual("errors" in tsOut ? tsOut.errors : []);
      const message = jsOut.errors?.[0] ?? "";
      expect(message).not.toMatch(/Zod|schema|regex|min\(/i);
    }
  });

  it("preserves an existing custom adapter's settings when saving a squad name", () => {
    const memory = { adapter: "custom-store", vaultPath: "/srv/custom-store" };
    const snap = { manifest: squadManifest({ memory }), members: [], ephemerals: [] };
    const form = formForSquad(snap);
    form.fields.name = "Renamed";
    const tsOut = buildProposedManifest(snap, form);
    expect("manifest" in tsOut && tsOut.manifest.memory).toEqual(memory);
    expect(runtime.buildProposedManifest(snap, form).manifest?.memory).toEqual(memory);
  });

  it("leaves manifest.memory untouched when a form does not carry memory fields", () => {
    const snap = {
      manifest: squadManifest({ memory: { adapter: "obsidian-vault", vaultPath: "/srv/vaults/team" } }),
      members: [],
      ephemerals: [],
    };
    const partial = { kind: "squad" as const, id: "squad", isNew: false, fields: { name: "Renamed" } };
    const tsOut = buildProposedManifest(snap, partial);
    const jsOut = runtime.buildProposedManifest(snap, partial);
    expect("manifest" in tsOut && (tsOut.manifest as SquadManifest).memory).toEqual({
      adapter: "obsidian-vault",
      vaultPath: "/srv/vaults/team",
    });
    expect(jsOut.manifest?.memory).toEqual({ adapter: "obsidian-vault", vaultPath: "/srv/vaults/team" });
  });

  it("renders memoryAdapter in simple section and toggles data-obsidian-only vaultPath visibility", () => {
    const snap = { manifest: squadManifest(), members: [], ephemerals: [] };
    const form = runtime.formForSquad(snap);
    expect(runtime.drawerSections(form).simple).toEqual(
      expect.arrayContaining(["memoryAdapter", "memoryVaultPath"]),
    );

    const adapterHtml = runtime.fieldMarkup("memoryAdapter", "knowledge", form);
    for (const [id] of MEMORY_ADAPTER_OPTIONS) {
      expect(adapterHtml).toContain(`value="${id}"`);
    }

    const customAdapterHtml = runtime.fieldMarkup("memoryAdapter", "my-custom-store", form);
    expect(customAdapterHtml).toContain('value="my-custom-store" selected');

    const hiddenVaultHtml = runtime.fieldMarkup("memoryVaultPath", "", form);
    expect(hiddenVaultHtml).toContain("data-obsidian-only=\"1\" hidden");

    const shownForm = { ...form, fields: { ...form.fields, memoryAdapter: "obsidian-vault" } };
    const shownVaultHtml = runtime.fieldMarkup("memoryVaultPath", "/srv/vault", shownForm);
    expect(shownVaultHtml).toContain('data-obsidian-only="1">');
    expect(shownVaultHtml).not.toContain('data-obsidian-only="1" hidden');
  });
});

describe("Create Wizard preset personalization (skin + memberNames)", () => {
  it("forwards non-empty skin and trimmed memberNames only on preset create args", () => {
    const wizard = loadRuntimeCreateWizard();
    expect(
      wizard.createArgs({
        preset: "librarian",
        id: "team-lib",
        name: "Team Library",
        skin: "campfire",
        memberNames: { librarian: "  Holly  ", "intake-elf": "   ", "tidy-elf": "Oak" },
      }),
    ).toMatchObject({
      preset: "librarian",
      id: "team-lib",
      skin: "campfire",
      memberNames: { librarian: "Holly", "tidy-elf": "Oak" },
    });

    const defaults = wizard.createArgs({
      preset: "media-production",
      id: "studio",
      skin: "   ",
      memberNames: { lead: "   " },
    });
    expect(defaults).not.toHaveProperty("skin");
    expect(defaults).not.toHaveProperty("memberNames");

    const hostOnly = wizard.createArgs({
      preset: "",
      id: "hosted",
      members: ["alpha"],
      backend: "docker",
      skin: "campfire",
      memberNames: { alpha: "Captain" },
    });
    expect(hostOnly.backend).toBe("docker");
    expect(hostOnly).not.toHaveProperty("skin");
    expect(hostOnly).not.toHaveProperty("memberNames");
  });

  it("renders skin selector and editable role name inputs for librarian and media-production presets", async () => {
    const summaries = await listPresetSummaries();
    const librarian = summaries.find((p) => p.name === "librarian");
    const media = summaries.find((p) => p.name === "media-production");
    expect(librarian).toBeDefined();
    expect(media).toBeDefined();

    const wizard = loadRuntimeCreateWizard({
      createSkins: [{ id: "openclaw", label: "OpenClaw Native" }, { id: "campfire", label: "Campfire" }],
    });
    const libHtml = wizard.presetPersonalizationFields({ skin: "campfire", memberNames: { librarian: "Holly" } }, librarian);
    expect(libHtml).toContain('data-f="skin"');
    expect(libHtml).toContain('value="campfire" selected');
    expect(libHtml).toContain('data-member-name="librarian" value="Holly"');
    expect(libHtml).toContain('data-member-name="intake-elf"');
    expect(libHtml).toContain('data-member-name="routing-elf"');
    expect(libHtml).toContain('data-member-name="tidy-elf"');

    const mediaHtml = wizard.presetPersonalizationFields({ skin: "", memberNames: {} }, media);
    expect(mediaHtml).toContain('data-member-name="lead"');
    expect(mediaHtml).toContain('data-member-name="music"');
    expect(mediaHtml).toContain('data-member-name="visuals"');
  });

});

const roots: string[] = [];
afterEach(async () => {
  while (roots.length) {
    const root = roots.pop();
    if (root) await fs.rm(root, { recursive: true, force: true });
  }
});

describe("createSquad skin + memberNames pass-through", () => {
  it("applies skin and memberNames to instantiated preset manifests and rejects invalid shapes", async () => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "clawsquads-wizard-")));
    roots.push(root);
    const registry = createSquadRegistry({ squadsDir: path.join(root, "squads") });
    const run = openclawCliRunner([]);
    const hostConfig = {
      plugins: { entries: { clawsquads: { hooks: { allowConversationAccess: true } }, openshell: { enabled: true } } },
    };

    const bad = await createSquad(
      { registry, run, hostConfig },
      { id: "bad-names", preset: "librarian", memberNames: ["Holly"] },
    );
    expect(bad.ok).toBe(false);
    expect(registry.get("bad-names")).toBeUndefined();

    const ok = await createSquad(
      { registry, run, hostConfig },
      {
        id: "team-lib",
        preset: "librarian",
        skin: "campfire",
        memberNames: { librarian: "Holly", "intake-elf": "Dash" },
      },
    );
    expect(ok.ok).toBe(true);
    if (!ok.ok) return;
    expect(ok.manifest.ui?.skin).toBe("campfire");
    expect(ok.manifest.coordinator.identity?.name).toBe("Holly");
    expect(ok.manifest.ephemerals.find((e) => e.id === "team-lib-intake-elf")?.identity?.name).toBeUndefined();
    expect(ok.manifest.ephemerals.find((e) => e.id === "team-lib-intake-elf")?.purpose).toMatch(/^Dash — /);
  });
});
