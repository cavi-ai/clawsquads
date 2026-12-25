import { describe, expect, it } from "vitest";

import type { Archetype } from "../../../src/control-ui/data/archetypes.js";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import {
  appendEphemerals,
  buildProposedManifest,
  formForArchetype,
  formForEphemeral,
  formForHostAgent,
  formForMember,
  formForSquad,
} from "../../../src/tab-rules/edit-model.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import { extractFunction } from "../../helpers/runtime-source.js";
import { manifest, snapshot, manifestWithUi, catalogWithAgents } from "../../helpers/panel-model-fixtures.js";

describe("buildProposedManifest", () => {
  it("adds a template specialist with its ref, and an edit keeps the ref", () => {
    const add = { kind: "member" as const, id: "squad-writer", isNew: true, fields: { source: "template", template: "role:writer", role: "writer", domain: "writing" } };
    const added = buildProposedManifest(snapshot(), add) as { manifest: SquadManifest };
    expect(added.manifest.specialists.find((m) => m.id === "squad-writer")).toEqual({
      id: "squad-writer", source: "template", template: "role:writer", role: "writer", domain: "writing",
    });
    const edit = { kind: "member" as const, id: "squad-writer", isNew: false, fields: { role: "editor", model: "", domain: "writing", extraSharedRoots: "" } };
    const edited = buildProposedManifest({ ...snapshot(), manifest: added.manifest }, edit) as { manifest: SquadManifest };
    expect(edited.manifest.specialists.find((m) => m.id === "squad-writer")).toMatchObject({ source: "template", template: "role:writer", role: "editor" });
    expect(buildProposedManifest(snapshot(), { ...add, fields: { ...add.fields, template: " " } })).toEqual({ errors: ["template is required"] });
  });

  it("trims every field before applying it", () => {
    const form = formForMember(snapshot(), "scout-specialist");
    form.fields.role = "  specialist builder  ";
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    expect(result.manifest.specialists[0].role).toBe("specialist builder");
  });

  it("deletes a blanked optional field", () => {
    const form = formForMember(snapshot(), "scout-specialist");
    form.fields.model = "";
    form.fields.domain = "";
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    expect(result.manifest.specialists[0].model).toBeUndefined();
    expect(result.manifest.specialists[0].domain).toBeUndefined();
    expect(result.manifest.specialists[0].role).toBe("builder");
  });

  it("converts comma lists to arrays and drops empties", () => {
    const form = formForEphemeral(snapshot(), "scribe");
    form.fields.toolsAllow = " read , write , read ";
    form.fields.skills = "";
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    expect(result.manifest.ephemerals[0].tools?.allow).toEqual(["read", "write", "read"]);
    expect(result.manifest.ephemerals[0].skills).toBeUndefined();
  });

  it("parses runTimeoutSeconds as an integer", () => {
    const form = formForEphemeral(snapshot(), "scribe");
    form.fields.runTimeoutSeconds = "45";
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    expect(result.manifest.ephemerals[0].runTimeoutSeconds).toBe(45);
  });

  it("rejects a non-integer runTimeoutSeconds", () => {
    const form = formForEphemeral(snapshot(), "scribe");
    form.fields.runTimeoutSeconds = "soon";
    const result = buildProposedManifest(snapshot(), form) as { errors: string[] };
    expect(result.errors).toContain("runTimeoutSeconds must be a whole number of seconds");
  });

  it("rejects a negative runTimeoutSeconds", () => {
    const form = formForEphemeral(snapshot(), "scribe");
    form.fields.runTimeoutSeconds = "-5";
    const result = buildProposedManifest(snapshot(), form) as { errors: string[] };
    expect(result.errors).toContain("runTimeoutSeconds must be a whole number of seconds");
  });

  it("accepts a blank thinking value and deletes the key", () => {
    const form = formForEphemeral(snapshot(), "scribe");
    form.fields.thinking = "";
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    expect(result.manifest.ephemerals[0].thinking).toBeUndefined();
  });

  it("rejects an unsupported thinking value", () => {
    const form = formForEphemeral(snapshot(), "scribe");
    form.fields.thinking = "extreme";
    const result = buildProposedManifest(snapshot(), form) as { errors: string[] };
    expect(result.errors.length).toBeGreaterThan(0);
  });

  it("preserves a private profile's complete settings on a model edit and clears only an explicit opt-out", () => {
    const snap = snapshot();
    const profile = {
      id: "scribe", purpose: "Continuity notes", model: "local/old", owner: "atlas", memory: "private" as const,
      effort: "high" as const, thinking: "xhigh" as const, persona: "Record only approved changes.", runTimeoutSeconds: 0,
      tools: { allow: ["write", "memory_search", "memory_get"], deny: ["exec"] },
      identity: { emoji: "📒" }, skills: ["review"], openshellPolicy: { landlock: "hard_requirement" as const },
    };
    snap.manifest.ephemerals = [profile];
    snap.manifest.sandbox = { enabled: true, backend: "openshell" };
    const form = formForEphemeral(snap, "scribe");
    expect(form.fields).toMatchObject({ memory: "private", owner: "atlas" });
    form.fields.model = "local/new";
    const updated = buildProposedManifest(snap, form) as { manifest: SquadManifest };
    expect(updated.manifest.ephemerals).toEqual([{ ...profile, model: "local/new" }]);
    expect(snap.manifest.ephemerals[0].model).toBe("local/old");
    form.fields.memory = "";
    const disabled = buildProposedManifest(snap, form) as { manifest: SquadManifest };
    expect(disabled.manifest.ephemerals[0]).not.toHaveProperty("memory");
    expect(disabled.manifest.ephemerals[0].owner).toBe("atlas");
  });

  it("requires the operator to grant memory tools and select the owner for a new private profile", () => {
    const snap = snapshot();
    snap.manifest.sandbox = { enabled: true, backend: "openshell" };
    const form = formForArchetype({ key: "custom:ephemeral", tier: "ephemeral", source: "custom" });
    form.id = "notes";
    form.fields.purpose = "Track continuity";
    form.fields.memory = "private";
    const blocked = buildProposedManifest(snap, form) as { errors: string[] };
    expect(blocked.errors).toEqual([expect.stringContaining("owner"), expect.stringContaining("memory_search")]);
    expect(form.fields.toolsAllow).toBe("");
    form.fields.owner = "atlas";
    form.fields.toolsAllow = "memory_search, memory_get, write";
    const saved = buildProposedManifest(snap, form) as { manifest: SquadManifest };
    expect(saved.manifest.ephemerals.at(-1)?.tools?.allow).toEqual(["memory_search", "memory_get", "write"]);
    expect(parseSquadManifest(saved.manifest).ok).toBe(true);
  });

  it("rejects an empty id for a new node", () => {
    const form = formForArchetype({ key: "custom:specialist", tier: "specialist", source: "custom" });
    const result = buildProposedManifest(snapshot(), form) as { errors: string[] };
    expect(result.errors).toContain("an id is required");
  });

  it("rejects a malformed id for a new node", () => {
    const form = formForArchetype({ key: "custom:specialist", tier: "specialist", source: "custom" });
    form.id = "Not Kebab";
    const result = buildProposedManifest(snapshot(), form) as { errors: string[] };
    expect(result.errors).toContain("ids use lower-kebab: a-z, 0-9, dashes, no leading dash");
  });

  it("rejects a duplicate id for a new node", () => {
    const form = formForArchetype({ key: "custom:specialist", tier: "specialist", source: "custom" });
    form.id = "atlas";
    const result = buildProposedManifest(snapshot(), form) as { errors: string[] };
    expect(result.errors).toContain('id "atlas" is already used');
  });

  it("adds a specialist with a domain", () => {
    const archetype: Archetype = { key: "delivery:specialist:0", tier: "specialist", role: "builder", domain: "delivery", source: "delivery" };
    const form = formForArchetype(archetype);
    form.id = "second-specialist";
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    const added = result.manifest.specialists.find((specialist) => specialist.id === "second-specialist");
    expect(added).toEqual({ id: "second-specialist", role: "builder", domain: "delivery", source: "agent" });
  });

  it("editing an ephemeral keeps the others intact", () => {
    const form = formForEphemeral(snapshot(), "scribe");
    form.fields.purpose = "note taking, revised";
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    expect(result.manifest.ephemerals.find((e) => e.id === "scribe")?.purpose).toBe("note taking, revised");
    expect(result.manifest.ephemerals.find((e) => e.id === "runner")).toEqual({ id: "runner", purpose: "run tests" });
  });

  it("removing an ephemeral drops only that entry", () => {
    const form = formForEphemeral(snapshot(), "scribe");
    const result = buildProposedManifest(snapshot(), form, "remove") as { manifest: SquadManifest };
    expect(result.manifest.ephemerals.map((e) => e.id)).toEqual(["runner"]);
  });

  it("removing a specialist drops only that entry", () => {
    const form = formForMember(snapshot(), "scout-specialist");
    const result = buildProposedManifest(snapshot(), form, "remove") as { manifest: SquadManifest };
    expect(result.manifest.specialists).toEqual([]);
  });

  it("refuses to remove the coordinator", () => {
    const form = formForMember(snapshot(), "atlas");
    const result = buildProposedManifest(snapshot(), form, "remove") as { errors: string[] };
    expect(result.errors).toEqual(["the coordinator cannot be removed from the tab"]);
  });

  it("writes the squad form's name and sandbox fields, blank name deletes it", () => {
    const form = formForSquad(snapshot());
    form.fields.name = "Alpha Squad";
    form.fields.runsIn = "off";
    form.fields.sandboxImage = "node:22";
    form.fields.sandboxNetwork = "isolated";
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    expect(result.manifest.name).toBe("Alpha Squad");
    expect(result.manifest.sandbox).toEqual({ enabled: false, image: "node:22", network: "isolated" });
  });

  it("keeps the squad's ui block through a squad-form save", () => {
    const form = formForSquad(snapshot());
    form.fields.name = "Alpha Squad";
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    expect(result.manifest.ui).toEqual({ skin: "noir", dashboards: ["ops"] });
  });

  it("writes a changed skin, keeping the rest of the ui block", () => {
    const form = formForSquad(snapshot());
    form.fields.skin = "modern";
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    expect(result.manifest.ui).toEqual({ skin: "modern", dashboards: ["ops"] });
  });

  it("blanking the skin field drops ui.skin but keeps sibling ui fields", () => {
    const form = formForSquad(snapshot());
    form.fields.skin = "";
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    expect(result.manifest.ui).toEqual({ dashboards: ["ops"] });
  });

  it("writes a changed dashboards list, keeping the rest of the ui block", () => {
    const form = formForSquad(snapshot());
    form.fields.dashboards = "overview, cost";
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    expect(result.manifest.ui).toEqual({ skin: "noir", dashboards: ["overview", "cost"] });
  });

  it("blanking the dashboards field drops ui.dashboards but keeps sibling ui fields", () => {
    const form = formForSquad(snapshot());
    form.fields.dashboards = "";
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    expect(result.manifest.ui).toEqual({ skin: "noir" });
  });

  it("blanking both skin and dashboards drops the whole ui block", () => {
    const form = formForSquad(snapshot());
    form.fields.skin = "";
    form.fields.dashboards = "";
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    expect(result.manifest.ui).toBeUndefined();
  });

  it("writes ui.victory when set, keeping sibling ui fields", () => {
    const snap = { manifest: manifestWithUi({ skin: "noir" }), members: [], ephemerals: [] };
    const form = formForSquad(snap);
    form.fields.victory = "silent";
    const result = buildProposedManifest(snap, form) as { manifest: SquadManifest };
    expect(result.manifest.ui).toEqual({ skin: "noir", victory: "silent" });
  });

  it("blanking the victory field drops ui.victory but keeps sibling ui fields", () => {
    const snap = { manifest: manifestWithUi({ skin: "noir", victory: "banner" }), members: [], ephemerals: [] };
    const form = formForSquad(snap);
    form.fields.victory = "";
    const result = buildProposedManifest(snap, form) as { manifest: SquadManifest };
    expect(result.manifest.ui).toEqual({ skin: "noir" });
  });

  it("drops the whole ui block when victory is the only field and it is blanked", () => {
    const snap = { manifest: manifestWithUi({ victory: "chiptune" }), members: [], ephemerals: [] };
    const form = formForSquad(snap);
    form.fields.victory = "";
    const result = buildProposedManifest(snap, form) as { manifest: SquadManifest };
    expect(result.manifest.ui).toBeUndefined();
  });

  it("keeps a coordinator's identity through a save that only edits role", () => {
    const form = formForMember(snapshot(), "atlas");
    form.fields.role = "captain";
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    expect(result.manifest.coordinator.identity).toEqual({ emoji: "🧭" });
    expect(result.manifest.coordinator.role).toBe("captain");
  });

  it("keeps a specialist's identity through a save that only edits role", () => {
    const form = formForMember(snapshot(), "scout-specialist");
    form.fields.role = "specialist builder";
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    expect(result.manifest.specialists[0].identity).toEqual({ emoji: "🔨" });
  });

  it("keeps every field the member form does not edit through a save that only edits role", () => {
    const snap = snapshot();
    const kept = { persona: "Checks the work.", skills: ["skills/qa/SKILL.md"], effort: "high" as const, lobster: true, voice: { provider: "acme", voiceId: "v1" } };
    Object.assign(snap.manifest.specialists[0]!, kept);
    const form = formForMember(snap, "scout-specialist");
    form.fields.role = "specialist builder";
    const result = buildProposedManifest(snap, form) as { manifest: SquadManifest };
    expect(result.manifest.specialists[0]).toMatchObject({ ...kept, role: "specialist builder", identity: { emoji: "🔨" } });
  });

  it("prefills, writes and clears a member's token budget", () => {
    const snap = snapshot();
    snap.manifest.specialists[0]!.budget = { tokens: 500, period: "week" };
    const form = formForMember(snap, "scout-specialist");
    expect(form.fields).toMatchObject({ budgetTokens: "500", budgetPeriod: "week" });
    form.fields.budgetTokens = "900";
    form.fields.budgetPeriod = "day";
    expect((buildProposedManifest(snap, form) as { manifest: SquadManifest }).manifest.specialists[0]!.budget).toEqual({ tokens: 900, period: "day" });
    form.fields.budgetTokens = "";
    expect((buildProposedManifest(snap, form) as { manifest: SquadManifest }).manifest.specialists[0]!.budget).toBeUndefined();
    form.fields.budgetTokens = "0";
    expect(buildProposedManifest(snap, form)).toEqual({ errors: ["the token budget must be a whole number above zero"] });
  });

  it("prefills, writes and clears the squad's token budget, and refuses an amount or a warning mark that is not one", () => {
    const snap = snapshot();
    expect(formForSquad(snap).fields).toMatchObject({ squadBudgetTokens: "", squadBudgetPeriod: "month", squadBudgetWarnAt: "" });
    snap.manifest.budget = { tokens: 5000, period: "week", warnAt: 80 };
    const form = formForSquad(snap);
    expect(form.fields).toMatchObject({ squadBudgetTokens: "5000", squadBudgetPeriod: "week", squadBudgetWarnAt: "80" });
    const built = (fields: Record<string, string>) => buildProposedManifest(snap, { ...form, fields: { ...form.fields, ...fields } });
    expect((built({ squadBudgetTokens: "9000", squadBudgetPeriod: "month", squadBudgetWarnAt: "" }) as { manifest: SquadManifest }).manifest.budget).toEqual({ tokens: 9000, period: "month" });
    expect((built({ squadBudgetTokens: "" }) as { manifest: SquadManifest }).manifest.budget).toBeUndefined();
    expect(built({ squadBudgetTokens: "1.5" })).toEqual({ errors: ["the squad token budget must be a whole number above zero"] });
    expect(built({ squadBudgetWarnAt: "100" })).toEqual({ errors: ["the squad budget warning must be a whole percent from 1 to 99"] });
    const { squadBudgetTokens: _tokens, squadBudgetPeriod: _period, squadBudgetWarnAt: _warnAt, ...without } = form.fields;
    expect((buildProposedManifest(snap, { ...form, fields: without }) as { manifest: SquadManifest }).manifest.budget).toEqual({ tokens: 5000, period: "week", warnAt: 80 });
  });

  it("keeps an ephemeral's identity through a save that only edits purpose", () => {
    const form = formForEphemeral(snapshot(), "scribe");
    form.fields.purpose = "note taking, revised";
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    expect(result.manifest.ephemerals.find((e) => e.id === "scribe")?.identity).toEqual({ emoji: "🛰️" });
  });

  it("adds a host specialist with no model, even if a model were somehow supplied", () => {
    const catalog = catalogWithAgents({ ok: true, ms: 0, data: [{ id: "scout-2", name: "Scout Two" }] });
    const form = formForHostAgent(catalog);
    form.fields.role = "builder";
    form.fields.domain = "delivery";
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    const added = result.manifest.specialists.find((specialist) => specialist.id === "scout-2");
    expect(added).toEqual({ id: "scout-2", source: "host", role: "builder", domain: "delivery" });
  });

  it("a save with the untouched, pre-derived defaults still carries role/domain — never empty (coordinator-role/specialist-domain)", () => {
    const catalog = catalogWithAgents({ ok: true, ms: 0, data: [{ id: "scout-2", name: "Scout Two" }] });
    const form = formForHostAgent(catalog);
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    const added = result.manifest.specialists.find((specialist) => specialist.id === "scout-2");
    expect(added).toEqual({ id: "scout-2", source: "host", role: "researcher", domain: "scout-2" });
  });

  it("blanking role/domain in the Advanced fields still drops the keys, same as any other member form", () => {
    const catalog = catalogWithAgents({ ok: true, ms: 0, data: [{ id: "scout-2", name: "Scout Two" }] });
    const form = formForHostAgent(catalog);
    form.fields.role = "";
    form.fields.domain = "";
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    const added = result.manifest.specialists.find((specialist) => specialist.id === "scout-2");
    expect(added).toEqual({ id: "scout-2", source: "host" });
  });

  it("a new specialist with no fields.source becomes a first-class agent", () => {
    const archetype: Archetype = { key: "delivery:specialist:0", tier: "specialist", role: "builder", domain: "delivery", source: "delivery" };
    const form = formForArchetype(archetype);
    form.id = "second-specialist";
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    const added = result.manifest.specialists.find((specialist) => specialist.id === "second-specialist");
    expect(added?.source).toBe("agent");
  });

  it("still rejects a duplicate id for a host specialist", () => {
    const catalog = catalogWithAgents({ ok: true, ms: 0, data: [{ id: "atlas", name: "Atlas" }] });
    const form = formForHostAgent(catalog);
    const result = buildProposedManifest(snapshot(), form) as { errors: string[] };
    expect(result.errors).toContain('id "atlas" is already used');
  });

  it("a brand-new specialist has no identity carried over", () => {
    const archetype: Archetype = { key: "delivery:specialist:0", tier: "specialist", role: "builder", domain: "delivery", source: "delivery" };
    const form = formForArchetype(archetype);
    form.id = "second-specialist";
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    const added = result.manifest.specialists.find((specialist) => specialist.id === "second-specialist");
    expect(added?.identity).toBeUndefined();
  });
});

/** Evaluates `appendEphemerals` exactly as it appears in PANEL_APP_SOURCE. */
function loadRuntimeAppendEphemerals(): typeof appendEphemerals {
  const body = extractFunction(PANEL_APP_SOURCE, "appendEphemerals") + "\nreturn appendEphemerals;";
  return new Function(body)() as typeof appendEphemerals;
}

describe.each([
  ["edit-model.ts", () => appendEphemerals],
  ["panel-app runtime", loadRuntimeAppendEphemerals],
])("appendEphemerals (%s)", (_label, load) => {
  it("appends new proposals after the existing ephemerals", () => {
    const result = load()(manifest(), [{ id: "critic", purpose: "reviews drafts", skills: ["critic"] }]);
    expect("manifest" in result && result.manifest.ephemerals.map((e) => e.id)).toEqual(["scribe", "runner", "critic"]);
  });

  it("skips a proposal whose skills are all already declared", () => {
    const result = load()(manifest(), [{ id: "docs-writer", purpose: "docs", skills: ["docs"] }]);
    expect("manifest" in result && result.manifest.ephemerals.map((e) => e.id)).toEqual(["scribe", "runner"]);
  });

  it("refuses an id already used by a member, an ephemeral, or an earlier proposal", () => {
    const result = load()(manifest(), [
      { id: "atlas", purpose: "x", skills: ["a"] },
      { id: "runner", purpose: "x", skills: ["b"] },
      { id: "dup", purpose: "x", skills: ["c"] },
      { id: "dup", purpose: "x", skills: ["d"] },
    ]);
    expect(result).toEqual({
      errors: ['ephemeral id "atlas" is already used in this squad', 'ephemeral id "runner" is already used in this squad', 'ephemeral id "dup" is already used in this squad'],
    });
  });

  it("never mutates the manifest it was given", () => {
    const input = manifest();
    const before = JSON.stringify(input);
    load()(input, [{ id: "critic", purpose: "reviews drafts", skills: ["critic"] }]);
    expect(JSON.stringify(input)).toBe(before);
  });
});

describe("squad form projects rows (mirrors panel-app.ts)", () => {
  const withProjects = (): SquadManifest => ({
    ...snapshot().manifest,
    projects: [{ id: "web", name: "Web app", path: "/work/web" }, { id: "api", path: "/work/api" }],
    workflows: [{ id: "flow", project: "web", steps: [{ id: "a", title: "A", runner: "atlas" }] }],
  } as SquadManifest);
  const snap = () => ({ ...snapshot(), manifest: withProjects() });

  it("seeds a row per project and saves them back unchanged", () => {
    const form = formForSquad(snap());
    expect(form.fields).toMatchObject({ projRows: "1", projId_r0: "web", projName_r0: "Web app", projPath_r1: "/work/api" });
    const result = buildProposedManifest(snap(), form) as { manifest: SquadManifest };
    expect(result.manifest.projects).toEqual(withProjects().projects);
  });

  it("keeps a project's own-branch setting through the form and drops it when switched off", () => {
    const isolated = { ...snapshot(), manifest: { ...snapshot().manifest, projects: [{ id: "web", path: "/work/web", isolate: "worktree" }] } as SquadManifest };
    const form = formForSquad(isolated);
    expect(form.fields.projIsolate_r0).toBe("worktree");
    const kept = buildProposedManifest(isolated, form) as { manifest: SquadManifest };
    expect(kept.manifest.projects).toEqual([{ id: "web", path: "/work/web", isolate: "worktree" }]);
    const off = buildProposedManifest(isolated, { ...form, fields: { ...form.fields, projIsolate_r0: "" } }) as { manifest: SquadManifest };
    expect(off.manifest.projects).toEqual([{ id: "web", path: "/work/web" }]);
  });

  it("never writes a projects key for a squad that has none", () => {
    const form = formForSquad(snapshot());
    const result = buildProposedManifest(snapshot(), form) as { manifest: SquadManifest };
    expect("projects" in result.manifest).toBe(false);
  });

  it("adds a filled row, drops a blank one, and deletes the key when every row is gone", () => {
    const form = formForSquad(snap());
    const added = buildProposedManifest(snap(), { ...form, fields: { ...form.fields, projId_n0: "docs", projName_n0: "", projPath_n0: "/work/docs", projId_n1: "", projName_n1: "", projPath_n1: "" } }) as { manifest: SquadManifest };
    expect(added.manifest.projects?.map((p) => p.id)).toEqual(["web", "api", "docs"]);
    const bare = { ...snapshot(), manifest: { ...snapshot().manifest, projects: [{ id: "api", path: "/work/api" }] } as SquadManifest };
    const gone = formForSquad(bare);
    const noRows = Object.fromEntries(Object.entries(gone.fields).filter(([k]) => !/^proj(Id|Name|Path)_/.test(k)));
    const result = buildProposedManifest(bare, { ...gone, fields: noRows }) as { manifest: SquadManifest };
    expect("projects" in result.manifest).toBe(false);
  });

  it("refuses a relative path and removing a project a workflow uses", () => {
    const form = formForSquad(snap());
    const rel = buildProposedManifest(snap(), { ...form, fields: { ...form.fields, projPath_r1: "work/api" } }) as { errors: string[] };
    expect(rel.errors[0]).toContain("absolute");
    const dropped = Object.fromEntries(Object.entries(form.fields).filter(([k]) => !k.endsWith("_r0")));
    const used = buildProposedManifest(snap(), { ...form, fields: dropped }) as { errors: string[] };
    expect(used.errors[0]).toContain('scoped to project "web"');
  });
});
