import { describe, expect, it, vi } from "vitest";

import { fitRow as tsFitRow, maxRowChars as tsMaxRowChars } from "../../../src/control-ui/graph/graph-layout.js";
import { deriveDomain as tsDeriveDomain } from "../../../src/host/member/host-member-derive.js";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { PANEL_STYLE } from "../../../src/control-ui/panel/panel-style.js";
import { loadManifestFormHelpers, type SquadForm } from "../../helpers/manifest-form-runtime.js";
import { tabFnPlainJobs as makeFn } from "../../helpers/tab-script.js";

describe("runtime manifest edit model", () => {
  function snapshotWith(ui?: Record<string, unknown>) {
    return {
      manifest: {
        schemaVersion: 1, id: "squad-alpha", sharedDir: "/s/shared", privateRoot: "/priv",
        coordinator: { id: "atlas" }, specialists: [], ephemerals: [], sandbox: { enabled: true },
        ...(ui ? { ui } : {}),
      },
    };
  }

  it("prefills skin and the comma-joined dashboards from manifest.ui", () => {
    const { formForSquad } = loadManifestFormHelpers();
    const form = formForSquad(snapshotWith({ skin: "crt", dashboards: ["cost", "overview"] }));
    expect(form.fields.skin).toBe("crt");
    expect(form.fields.dashboards).toBe("cost, overview");
    expect(formForSquad(snapshotWith()).fields).toMatchObject({ skin: "", dashboards: "" });
  });

  it("writes ui.dashboards from the checkbox group's comma list and keeps the sibling skin", () => {
    const { formForSquad, buildProposedManifest } = loadManifestFormHelpers();
    const snapshot = snapshotWith({ skin: "modern" });
    const form = formForSquad(snapshot);
    form.fields.dashboards = "throughput, cost";
    const built = buildProposedManifest(snapshot, form, "save");
    expect(built.errors).toBeUndefined();
    expect(built.manifest?.ui).toEqual({ skin: "modern", dashboards: ["throughput", "cost"] });
  });

  it("prefills, writes and clears the squad's token budget from Squad settings", () => {
    const { formForSquad, buildProposedManifest } = loadManifestFormHelpers();
    const snapshot = snapshotWith();
    expect(formForSquad(snapshot).fields).toMatchObject({ squadBudgetTokens: "", squadBudgetPeriod: "month", squadBudgetWarnAt: "" });
    (snapshot.manifest as Record<string, unknown>).budget = { tokens: 5000, period: "week", warnAt: 80 };
    const form = formForSquad(snapshot);
    expect(form.fields).toMatchObject({ squadBudgetTokens: "5000", squadBudgetPeriod: "week", squadBudgetWarnAt: "80" });
    const built = (fields: Record<string, string>) => buildProposedManifest(snapshot, { ...form, fields: { ...form.fields, ...fields } } as SquadForm, "save");
    expect((built({ squadBudgetTokens: "9000", squadBudgetPeriod: "month", squadBudgetWarnAt: "" }).manifest as { budget?: unknown }).budget).toEqual({ tokens: 9000, period: "month" });
    expect((built({ squadBudgetTokens: "" }).manifest as { budget?: unknown }).budget).toBeUndefined();
    expect(built({ squadBudgetTokens: "1.5" }).errors).toEqual(["the squad token budget must be a whole number above zero"]);
    expect(built({ squadBudgetWarnAt: "100" }).errors).toEqual(["the squad budget warning must be a whole percent from 1 to 99"]);
  });

  it("keeps every field the member form does not edit through a save that only edits role", () => {
    const { buildProposedManifest } = loadManifestFormHelpers();
    const kept = { persona: "Checks the work.", skills: ["skills/qa/SKILL.md"], effort: "high", lobster: true, voice: { provider: "acme", voiceId: "v1" }, openshellPolicy: { presets: ["github"] }, tools: { allow: ["read"] } };
    const snapshot = snapshotWith();
    (snapshot.manifest.specialists as unknown[]).push({ id: "dev", source: "agent", role: "builder", domain: "delivery", ...kept });
    const form = { kind: "member", id: "dev", isNew: false, fields: { role: "reviewer", model: "", domain: "delivery", extraSharedRoots: "" } } as unknown as SquadForm;
    const built = buildProposedManifest(snapshot, form, "save");
    expect(built.errors).toBeUndefined();
    expect((built.manifest!.specialists as unknown[])[0]).toEqual({ id: "dev", source: "agent", role: "reviewer", domain: "delivery", ...kept });
    const cleared = buildProposedManifest(snapshot, { ...form, fields: { role: "", model: "", domain: "", extraSharedRoots: "", toolsAllow: "", toolsDeny: "" } } as unknown as SquadForm, "save");
    const { tools: _tools, ...withoutTools } = kept;
    expect((cleared.manifest!.specialists as unknown[])[0]).toEqual({ id: "dev", source: "agent", ...withoutTools });
  });

  it("writes, changes and clears a member's token budget from its form, and refuses a budget that is not a whole number", () => {
    const { buildProposedManifest } = loadManifestFormHelpers();
    const snapshot = snapshotWith();
    (snapshot.manifest.specialists as unknown[]).push({ id: "dev", source: "agent", budget: { tokens: 500, period: "day" } });
    const form = (fields: Record<string, string>) => ({ kind: "member", id: "dev", isNew: false, fields: { role: "", model: "", domain: "", extraSharedRoots: "", ...fields } }) as unknown as SquadForm;
    const member = (fields: Record<string, string>) => (buildProposedManifest(snapshot, form(fields), "save").manifest!.specialists as Array<{ budget?: unknown }>)[0]!;
    expect(member({ budgetTokens: "2000", budgetPeriod: "week" }).budget).toEqual({ tokens: 2000, period: "week" });
    expect(member({ budgetTokens: "", budgetPeriod: "day" }).budget).toBeUndefined();
    expect(member({}).budget).toEqual({ tokens: 500, period: "day" });
    expect(buildProposedManifest(snapshot, form({ budgetTokens: "1.5", budgetPeriod: "day" }), "save").errors).toEqual(["the token budget must be a whole number above zero"]);
  });

  it("drops ui entirely when both skin and dashboards are blanked", () => {
    const { formForSquad, buildProposedManifest } = loadManifestFormHelpers();
    const snapshot = snapshotWith({ skin: "modern", dashboards: ["overview"] });
    const form = formForSquad(snapshot);
    form.fields.skin = "";
    form.fields.dashboards = "";
    const built = buildProposedManifest(snapshot, form, "save");
    expect(built.manifest).not.toHaveProperty("ui");
  });

  it("adds a new specialist as a first-class agent: source: agent", () => {
    const { buildProposedManifest } = loadManifestFormHelpers();
    const snapshot = snapshotWith();
    const form: SquadForm = { kind: "member", id: "scout-2", isNew: true, fields: { role: "builder", model: "", domain: "delivery", extraSharedRoots: "" } };
    const built = buildProposedManifest(snapshot, form, "save");
    const specialists = (built.manifest as { specialists: Record<string, unknown>[] }).specialists;
    expect(specialists.find((l) => l.id === "scout-2")).toEqual({ id: "scout-2", source: "agent", role: "builder", domain: "delivery" });
  });

  describe("formForHostAgent", () => {
    it("defaults hostAgent and id to the first squad-eligible agent, role member and domain the agent id (no workspace)", () => {
      const { formForHostAgent } = loadManifestFormHelpers();
      const form = formForHostAgent({
        agents: { ok: true, data: [{ id: "atlas", inSquad: "squad-alpha" }, { id: "scout-2" }] },
      });
      expect(form).toEqual({ kind: "member", id: "scout-2", isNew: true, fields: { source: "host", hostAgent: "scout-2", role: "researcher", domain: "scout-2" } });
    });

    it("derives domain from the chosen agent's workspace (D4/D8)", () => {
      const { formForHostAgent } = loadManifestFormHelpers();
      const form = formForHostAgent({
        agents: { ok: true, data: [{ id: "scout-2", workspace: "/srv/teams/marketing/workspace-marketing" }] },
      });
      expect(form.fields.role).toBe("researcher");
      expect(form.fields.domain).toBe("marketing");
    });

    it("falls back to the agent's own id when the derived domain collides with a takenDomains entry", () => {
      const { formForHostAgent } = loadManifestFormHelpers();
      const form = formForHostAgent(
        { agents: { ok: true, data: [{ id: "scout-2", workspace: "/srv/teams/marketing/workspace-marketing" }] } },
        new Set(["marketing"]),
      );
      expect(form.fields.domain).toBe("scout-2");
    });

    it("leaves hostAgent and id blank when the agents source is not ok", () => {
      const { formForHostAgent } = loadManifestFormHelpers();
      const form = formForHostAgent({ agents: { ok: false } });
      expect(form.id).toBe("");
      expect(form.fields.hostAgent).toBe("");
      expect(form.fields.domain).toBe("");
    });
  });

  describe("exportTemplatesMarkup", () => {
    const markup = makeFn("return exportTemplatesMarkup;")() as (busy: boolean, result: unknown) => string;

    it("lists built artifacts, package dirs and skipped members", () => {
      const html = markup(false, {
        ok: true,
        outDir: "/s/templates",
        members: [{ id: "a", packageDir: "/s/templates/a", artifact: "/s/templates/a-0.1.0.tgz" }, { id: "b", packageDir: "/s/templates/b" }],
        skipped: [{ id: "c", reason: "host agent, not created by this squad" }],
      });
      expect(html).toContain("<code>/s/templates/a-0.1.0.tgz</code>");
      expect(html).toContain("<code>/s/templates/b</code>");
      expect(html).toContain("c: host agent, not created by this squad");
    });

    it("shows a refusal and disables both buttons while busy", () => {
      expect(markup(false, { ok: false, errors: ["templates build: invalid package"] })).toContain("templates build: invalid package");
      expect(markup(true, null).split(" disabled").length - 1).toBe(2);
    });
  });

  describe("buildProposedManifest — template specialist", () => {
    it("ADD offers From a Template on both menus", () => {
      expect(PANEL_APP_SOURCE.split('data-goto="/add=template"').length - 1).toBe(1);
      expect(PANEL_APP_SOURCE.split("templateTile() +").length - 1).toBe(2);
    });

    it("saves a role specialist with source template and its ref", () => {
      const { formForTemplate, buildProposedManifest } = loadManifestFormHelpers();
      const form = formForTemplate();
      form.id = "squad-writer";
      form.fields.template = "role:writer";
      form.fields.role = "writer";
      form.fields.domain = "writing";
      const built = buildProposedManifest(snapshotWith(), form, "save");
      const specialists = (built.manifest as { specialists: Record<string, unknown>[] }).specialists;
      expect(specialists.find((l) => l.id === "squad-writer")).toEqual({
        id: "squad-writer", source: "template", template: "role:writer", role: "writer", domain: "writing",
      });
    });

    it("refuses a blank template, and an edit keeps the member's template", () => {
      const { formForTemplate, buildProposedManifest } = loadManifestFormHelpers();
      const blank = formForTemplate();
      blank.id = "squad-writer";
      blank.fields.template = "  ";
      expect(buildProposedManifest(snapshotWith(), blank, "save").errors).toEqual(["template is required"]);

      const add = formForTemplate();
      add.id = "squad-writer";
      const added = buildProposedManifest(snapshotWith(), add, "save").manifest!;
      const edit: SquadForm = { kind: "member", id: "squad-writer", isNew: false, fields: { role: "editor", model: "", domain: "research", extraSharedRoots: "" } };
      const edited = buildProposedManifest({ manifest: added }, edit, "save");
      const member = (edited.manifest as { specialists: Record<string, unknown>[] }).specialists.find((l) => l.id === "squad-writer");
      expect(member).toMatchObject({ source: "template", template: "role:researcher", role: "editor" });
    });

    it("preserves a standing member's custom voice when editing unrelated fields", () => {
      const { buildProposedManifest } = loadManifestFormHelpers();
      const base = snapshotWith();
      (base.manifest.coordinator as Record<string, unknown>).voice = {
        voiceId: "21m00Tcm4TlvDq8ikWAM",
        provider: "elevenlabs",
        label: "Narrator",
      };
      const edit: SquadForm = {
        kind: "member",
        id: base.manifest.coordinator.id,
        isNew: false,
        fields: { name: "Renamed Lead", emoji: "🎯", role: "director", model: "openai/gpt-5" },
      };
      const built = buildProposedManifest(base, edit, "save");
      expect(built.errors).toBeUndefined();
      expect((built.manifest as { coordinator: Record<string, unknown> }).coordinator.voice).toEqual({
        voiceId: "21m00Tcm4TlvDq8ikWAM",
        provider: "elevenlabs",
        label: "Narrator",
      });
    });

    it("renders vendor-agnostic Voice settings controls with no external studio coupling", () => {
      expect(PANEL_APP_SOURCE).toContain("Voice settings");
      expect(PANEL_APP_SOURCE).toContain('data-voice-field="voiceId"');
      expect(PANEL_APP_SOURCE).toContain('data-voice-field="provider"');
      expect(PANEL_APP_SOURCE).toContain('data-voice-clear="1"');
      expect(PANEL_APP_SOURCE).toContain("Preview native TTS sync");
      expect(PANEL_APP_SOURCE).not.toMatch(/Studio agent|Saved voice revision|Open Studio/);
    });

    it("saving a voice label preserves the automatic-speech setting when the manifest leaves it unset", async () => {
      const post = vi.fn(async () => ({ ok: true }));
      const snapshot = { nonce: "nonce", members: [{ id: "lead", voice: { voiceId: "alloy", provider: "openai" } }] };
      const save = makeFn("SNAPSHOT", "state", "post", "render", 'state.voiceDraft = initVoiceDraft("lead"); state.voiceDraft.label = "Narrator"; return saveVoice;');
      await save(snapshot, { faceFor: "lead" }, post, () => {})(false);
      expect(post).toHaveBeenCalledWith(expect.any(String), {
        nonce: "nonce", action: "voice-set", args: { memberId: "lead", voiceId: "alloy", provider: "openai", label: "Narrator" },
      }, "drawer");
    });
  });

  describe("buildProposedManifest — host specialist", () => {
    it("pushes a specialist with source: host and no model, even though the form carries no model field at all", () => {
      const { formForHostAgent, buildProposedManifest } = loadManifestFormHelpers();
      const snapshot = snapshotWith();
      const form = formForHostAgent({ agents: { ok: true, data: [{ id: "scout-2" }] } });
      form.fields.role = "builder";
      form.fields.domain = "delivery";
      const built = buildProposedManifest(snapshot, form, "save");
      const specialists = (built.manifest as { specialists: Record<string, unknown>[] }).specialists;
      expect(specialists.find((l) => l.id === "scout-2")).toEqual({ id: "scout-2", source: "host", role: "builder", domain: "delivery" });
    });

    it("a save with the untouched, pre-derived defaults still carries role/domain — never empty (coordinator-role/specialist-domain)", () => {
      const { formForHostAgent, buildProposedManifest } = loadManifestFormHelpers();
      const snapshot = snapshotWith();
      const form = formForHostAgent({ agents: { ok: true, data: [{ id: "scout-2" }] } });
      const built = buildProposedManifest(snapshot, form, "save");
      const specialists = (built.manifest as { specialists: Record<string, unknown>[] }).specialists;
      expect(specialists.find((l) => l.id === "scout-2")).toEqual({ id: "scout-2", source: "host", role: "researcher", domain: "scout-2" });
    });

    it("blanking role/domain in the Advanced fields still drops the keys, same as any other member form", () => {
      const { formForHostAgent, buildProposedManifest } = loadManifestFormHelpers();
      const snapshot = snapshotWith();
      const form = formForHostAgent({ agents: { ok: true, data: [{ id: "scout-2" }] } });
      form.fields.role = "";
      form.fields.domain = "";
      const built = buildProposedManifest(snapshot, form, "save");
      const specialists = (built.manifest as { specialists: Record<string, unknown>[] }).specialists;
      expect(specialists.find((l) => l.id === "scout-2")).toEqual({ id: "scout-2", source: "host" });
    });

    it("still rejects a duplicate id for a host specialist", () => {
      const { formForHostAgent, buildProposedManifest } = loadManifestFormHelpers();
      const snapshot = snapshotWith();
      const form = formForHostAgent({ agents: { ok: true, data: [{ id: "atlas" }] } });
      const built = buildProposedManifest(snapshot, form, "save");
      expect(built.errors).toContain('id "atlas" is already used');
    });
  });
});
