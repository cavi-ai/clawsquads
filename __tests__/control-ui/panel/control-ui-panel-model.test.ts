import { describe, expect, it } from "vitest";

import type { Archetype } from "../../../src/control-ui/data/archetypes.js";
import type { Catalog } from "../../../src/control-ui/data/catalog.js";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import {
  formForArchetype,
  formForEphemeral,
  formForHostAgent,
  formForMember,
  formForSquad,
  nextStepsModel,
  type NextStep,
} from "../../../src/tab-rules/edit-model.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import { extractFunction } from "../../helpers/runtime-source.js";
import { snapshot, manifestWithUi, catalogWithAgents } from "../../helpers/panel-model-fixtures.js";

/** Evaluates `nextStepsModel` exactly as it appears in PANEL_APP_SOURCE — pure, no closure over
 * SNAPSHOT/state (see its own doc comment there), so it extracts and runs standalone against the
 * same `(manifest, catalog)` arguments as the TS original. */
function loadRuntimeNextStepsModel(): (manifest: SquadManifest, catalog: Catalog | null) => NextStep[] | null {
  const body = extractFunction(PANEL_APP_SOURCE, "nextStepsModel") + "\nreturn nextStepsModel;";
  return new Function(body)() as (manifest: SquadManifest, catalog: Catalog | null) => NextStep[] | null;
}

describe("formForMember", () => {
  it("prefills a coordinator's form with no domain field", () => {
    const form = formForMember(snapshot(), "atlas");
    expect(form.kind).toBe("member");
    expect(form.isNew).toBe(false);
    expect(form.fields.role).toBe("commander");
    expect(form.fields.model).toBe("");
    expect(form.fields.extraSharedRoots).toBe("");
    expect(form.fields.domain).toBeUndefined();
  });

  it("prefills a specialist's form with a domain and comma-joined extraSharedRoots", () => {
    const form = formForMember(snapshot(), "scout-specialist");
    expect(form.fields.role).toBe("builder");
    expect(form.fields.model).toBe("opus");
    expect(form.fields.domain).toBe("delivery");
    expect(form.fields.extraSharedRoots).toBe("/s/refs, /s/logs");
  });
});

describe("formForEphemeral", () => {
  it("prefills every ephemeral field, joining lists with commas", () => {
    const form = formForEphemeral(snapshot(), "scribe");
    expect(form.kind).toBe("ephemeral");
    expect(form.fields).toEqual({
      name: "",
      emoji: "🛰️",
      role: "",
      domain: "",
      purpose: "note taking",
      owner: "",
      memory: "",
      model: "haiku",
      thinking: "low",
      toolsAllow: "read",
      toolsDeny: "write",
      skills: "docs",
      sharedRoots: "/s/refs",
      runTimeoutSeconds: "120",
    });
  });

  it("defaults absent optional fields to empty strings", () => {
    const form = formForEphemeral(snapshot(), "runner");
    expect(form.fields).toEqual({
      name: "",
      emoji: "",
      role: "",
      domain: "",
      purpose: "run tests",
      owner: "",
      memory: "",
      model: "",
      thinking: "",
      toolsAllow: "",
      toolsDeny: "",
      skills: "",
      sharedRoots: "",
      runTimeoutSeconds: "",
    });
  });
});

describe("formForHostAgent", () => {
  it("defaults hostAgent (and id) to the first squad-eligible agent, role member, domain the id when there is no workspace", () => {
    const catalog = catalogWithAgents({
      ok: true,
      ms: 0,
      data: [
        { id: "atlas", name: "Atlas", inSquad: "squad-alpha" },
        { id: "scout-2", name: "Scout Two" },
        { id: "scribe-3", name: "Scribe Three" },
      ],
    });
    const form = formForHostAgent(catalog);
    expect(form).toEqual({
      kind: "member",
      id: "scout-2",
      isNew: true,
      fields: { source: "host", hostAgent: "scout-2", role: "researcher", domain: "scout-2" },
    });
  });

  it("derives domain from the chosen agent's workspace (D4/D8)", () => {
    const catalog = catalogWithAgents({
      ok: true,
      ms: 0,
      data: [{ id: "scout-2", name: "Scout Two", workspace: "/srv/teams/marketing/workspace-marketing" }],
    });
    const form = formForHostAgent(catalog);
    expect(form.fields.role).toBe("researcher");
    expect(form.fields.domain).toBe("marketing");
  });

  it("falls back to the agent's own id when the derived domain collides with a takenDomains entry", () => {
    const catalog = catalogWithAgents({
      ok: true,
      ms: 0,
      data: [{ id: "scout-2", name: "Scout Two", workspace: "/srv/teams/marketing/workspace-marketing" }],
    });
    const form = formForHostAgent(catalog, new Set(["marketing"]));
    expect(form.fields.domain).toBe("scout-2");
  });

  it("leaves hostAgent and id blank when every host agent is already in a squad", () => {
    const catalog = catalogWithAgents({ ok: true, ms: 0, data: [{ id: "atlas", name: "Atlas", inSquad: "squad-alpha" }] });
    const form = formForHostAgent(catalog);
    expect(form.id).toBe("");
    expect(form.fields.hostAgent).toBe("");
    expect(form.fields.domain).toBe("");
  });

  it("leaves hostAgent and id blank when the agents source is not ok", () => {
    const catalog = catalogWithAgents({ ok: false, reason: "no gateway", ms: 0 });
    const form = formForHostAgent(catalog);
    expect(form.id).toBe("");
    expect(form.fields.hostAgent).toBe("");
  });
});

describe("formForSquad", () => {
  it("prefills name and sandbox settings", () => {
    const form = formForSquad(snapshot());
    expect(form.kind).toBe("squad");
    expect(form.fields.runsIn).toBe("");
    expect(form.fields.name).toBe("");
    expect(form.fields.sandboxImage).toBe("");
    expect(form.fields.sandboxNetwork).toBe("");
  });

  it("prefills skin from ui.skin", () => {
    const form = formForSquad(snapshot());
    expect(form.fields.skin).toBe("noir");
  });

  it("prefills dashboards from ui.dashboards, comma-joined", () => {
    const form = formForSquad(snapshot());
    expect(form.fields.dashboards).toBe("ops");
  });

  it("prefills victory from ui.victory, defaulting to an empty string when absent", () => {
    expect(formForSquad(snapshot()).fields.victory).toBe("");
    const withVictory = { manifest: manifestWithUi({ victory: "chiptune" }), members: [], ephemerals: [] };
    expect(formForSquad(withVictory).fields.victory).toBe("chiptune");
  });
});

describe("nextStepsModel", () => {
  function thinManifest(): SquadManifest {
    const result = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-thin",
      sharedDir: "/s/shared",
      privateRoot: "/s/private",
      coordinator: { id: "orion-lead" },
      specialists: [],
      ephemerals: [],
    });
    if (!result.ok) throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
    return result.manifest;
  }

  function manifestWithLeadOnly(): SquadManifest {
    const result = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-specialist",
      sharedDir: "/s/shared",
      privateRoot: "/s/private",
      coordinator: { id: "atlas" },
      specialists: [{ id: "scout-specialist" }],
      ephemerals: [],
    });
    if (!result.ok) throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
    return result.manifest;
  }

  function manifestWithEphemeralOnly(): SquadManifest {
    const result = parseSquadManifest({
      schemaVersion: 1,
      id: "squad-eph",
      sharedDir: "/s/shared",
      privateRoot: "/s/private",
      coordinator: { id: "atlas" },
      specialists: [],
      ephemerals: [{ id: "scribe", purpose: "note taking" }],
    });
    if (!result.ok) throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
    return result.manifest;
  }

  function scanCatalog(scanWorkspaceSkills: Catalog["scanWorkspaceSkills"]): Catalog {
    return {
      at: 0,
      squadsDir: "/s",
      home: "/home/op",
      presets: [],
      roles: [],
      domains: [],
      squads: [],
      models: { ok: true, data: [], ms: 0 },
      agents: { ok: true, data: [], ms: 0 },
      skills: { ok: true, data: { agent: "orion-lead", list: [] }, ms: 0 },
      sandbox: { ok: true, data: {}, ms: 0 },
      scanWorkspaceSkills,
    };
  }

  it("returns null once the squad has any specialist", () => {
    expect(nextStepsModel(manifestWithLeadOnly(), null)).toBeNull();
  });

  it("returns null once the squad has any ephemeral, even with no specialists", () => {
    expect(nextStepsModel(manifestWithEphemeralOnly(), null)).toBeNull();
  });

  it("returns the ordered six-step list for a coordinator-only squad", () => {
    const steps = nextStepsModel(thinManifest(), null);
    expect(steps).not.toBeNull();
    expect(steps!.map((s) => s.id)).toEqual([
      "add-members",
      "add-specialist",
      "scan-skills",
      "design-workflow",
      "sync-board",
      "give-work",
    ]);
  });

  it("names the coordinator in the scan step and reports no known count when the catalog hasn't scanned yet", () => {
    const steps = nextStepsModel(thinManifest(), null)!;
    const scanStep = steps.find((s) => s.id === "scan-skills")!;
    expect(scanStep.label).toBe("Scan orion-lead's workspace skills");
    expect(scanStep.hint).toContain("orion-lead's workspace");
  });

  it("reports the catalog's candidate count in the scan step's hint once it is known", () => {
    const steps = nextStepsModel(
      thinManifest(),
      scanCatalog({
        ok: true,
        ms: 0,
        data: [
          { name: "a", shape: "tool", signals: [], proposedEphemeral: { id: "a", purpose: "", skills: [] } },
          { name: "b", shape: "tool", signals: [], proposedEphemeral: { id: "b", purpose: "", skills: [] } },
        ],
      }),
    )!;
    const scanStep = steps.find((s) => s.id === "scan-skills")!;
    expect(scanStep.hint).toBe("2 candidates found in orion-lead's workspace so far");
  });

  // Every row now has a real destination: scan-skills opens the SCAN SKILLS drawer and
  // design-workflow the workflow designer, both built in this pass. A row that ever goes back to
  // having nowhere to go carries `disabled` and a `reason` — the type still allows it — but none
  // does today, and a silently dead button is the thing this assertion exists to catch.
  it("leaves every step enabled with a real destination and no reason", () => {
    const steps = nextStepsModel(thinManifest(), null)!;
    for (const step of steps) {
      expect(step.disabled).toBe(false);
      expect(step.reason).toBeUndefined();
      expect(step.target).toBeTruthy();
    }
  });

  // F7: panel-app.ts hand-ports this whole function into the browser runtime string (it can hold
  // no imports), so the two copies can drift silently — they did, for exactly two rows, before this
  // pass. A prior version of this test only asserted that a couple of literal substrings appeared
  // somewhere in PANEL_APP_SOURCE, which never actually invoked the runtime's copy at all and so
  // could not have caught that drift. This extracts and runs the runtime's actual function instead,
  // across the thin squad, a squad with a specialist, one with an ephemeral, and with/without a resolved
  // scan catalog, and compares full deep equality of the result rather than a couple of fields.
  it("agrees with the hand-ported runtime copy by real execution, not a string search", () => {
    const runtimeNextStepsModel = loadRuntimeNextStepsModel();
    const okScanCatalog = scanCatalog({
      ok: true,
      ms: 0,
      data: [
        { name: "a", shape: "tool", signals: [], proposedEphemeral: { id: "a", purpose: "", skills: [] } },
        { name: "b", shape: "agent", signals: [], proposedEphemeral: { id: "b", purpose: "", skills: [] } },
      ],
    });
    const failedScanCatalog = scanCatalog({ ok: false, reason: "no gateway", ms: 0 });
    const cases: Array<{ manifest: SquadManifest; catalog: Catalog | null }> = [
      { manifest: thinManifest(), catalog: null },
      { manifest: thinManifest(), catalog: okScanCatalog },
      { manifest: thinManifest(), catalog: failedScanCatalog },
      { manifest: manifestWithLeadOnly(), catalog: null },
      { manifest: manifestWithEphemeralOnly(), catalog: null },
    ];
    for (const { manifest, catalog } of cases) {
      expect(runtimeNextStepsModel(manifest, catalog)).toEqual(nextStepsModel(manifest, catalog));
    }
  });

  it("points goto steps at their existing destinations and the action step at upsert-board", () => {
    const steps = nextStepsModel(thinManifest(), null)!;
    expect(steps.find((s) => s.id === "add-members")).toMatchObject({ kind: "goto", target: "/add=shape:specialist", disabled: false });
    expect(steps.find((s) => s.id === "add-specialist")).toMatchObject({ kind: "goto", target: "/add=shape:ephemeral", disabled: false });
    expect(steps.find((s) => s.id === "sync-board")).toMatchObject({ kind: "action", target: "upsert-board", disabled: false });
    expect(steps.find((s) => s.id === "give-work")).toMatchObject({ kind: "goto", target: "/move=assign", disabled: false });
  });
});

describe("formForArchetype", () => {
  it("prefills role and domain for a specialist archetype, isNew with a blank id", () => {
    const archetype: Archetype = { key: "delivery:specialist:0", tier: "specialist", role: "builder", domain: "delivery", source: "delivery" };
    const form = formForArchetype(archetype);
    expect(form).toEqual({
      kind: "member",
      id: "",
      isNew: true,
      fields: { role: "builder", model: "", domain: "delivery", extraSharedRoots: "" },
    });
  });

  it("prefills purpose for an ephemeral archetype", () => {
    const archetype: Archetype = { key: "delivery:ephemeral:0", tier: "ephemeral", purpose: "read-only survey", source: "delivery" };
    const form = formForArchetype(archetype);
    expect(form.kind).toBe("ephemeral");
    expect(form.isNew).toBe(true);
    expect(form.id).toBe("");
    expect(form.fields.purpose).toBe("read-only survey");
  });

  it("leaves fields blank for the custom archetypes", () => {
    const custom: Archetype = { key: "custom:specialist", tier: "specialist", source: "custom" };
    const form = formForArchetype(custom);
    expect(form.fields).toEqual({ role: "", model: "", domain: "", extraSharedRoots: "" });
  });
});
