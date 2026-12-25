import { describe, expect, it } from "vitest";

import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { extractFunction, extractVarDecl, makeFn } from "../../helpers/runtime-source.js";
import { loadParseHash } from "../../helpers/panel-app-runtime.js";

type CreateHelpers = { renderCreate: () => string; createDraft: () => Record<string, unknown>; state: Record<string, unknown> };

/** Evaluates `esc`, `errorsMarkup`, `kebab`, `createDraft`, `isStrandedSquad` (D10's renderCreate
 * dim line), the catalog stub (`emptyCatalog`/`catalogOrLoading`), `workspaceBasename`,
 * `memberRows`, and `renderCreate` exactly as they appear in PANEL_APP_SOURCE, closed over a fresh
 * `state` (`live` and `catalog` seeded from the caller — both null by default: no live poll and no
 * catalog fetch yet) and the caller's `SNAPSHOT`. */
function loadCreateHelpers(snapshot: Record<string, unknown>, live: unknown = null, catalog: unknown = null): CreateHelpers {
  const body =
    extractFunction(PANEL_APP_SOURCE, "esc") +
    "\nvar state = { live: LIVE, catalog: CATALOG };\n" +
    extractFunction(PANEL_APP_SOURCE, "errorsMarkup") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "kebab") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "squadHome") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "deriveCreateDirs") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "createDraft") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "isStrandedSquad") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "emptyCatalog") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "catalogOrLoading") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "workspaceBasename") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "memberRows") +
    "\n" +
    extractVarDecl(PANEL_APP_SOURCE, "DIR_HINTS") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "dirFieldSpec") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "dirBarMarkup") +
    "\n" +
    ["upNeedsAck", "upCanStart", "upMemberState", "startStepMarkup"].map((name) => extractFunction(PANEL_APP_SOURCE, name)).join("\n") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "newSandboxField") +
    extractFunction(PANEL_APP_SOURCE, "modelRoutingFields") +
    extractFunction(PANEL_APP_SOURCE, "explicitSetupModelFields") +
    extractFunction(PANEL_APP_SOURCE, "renderCreate") +
    "\nreturn { renderCreate: renderCreate, createDraft: createDraft, state: state };";
  const factory = makeFn("SNAPSHOT", "LIVE", "CATALOG", body) as (s: unknown, live: unknown, catalog: unknown) => CreateHelpers;
  return factory(snapshot, live, catalog);
}

type CreateDirsHelpers = {
  deriveCreateDirs: (draft: {
    name?: string; id?: string; idEdited?: boolean;
    sharedDir?: string; sharedDirEdited?: boolean; privateRoot?: string; privateRootEdited?: boolean;
  }) => { id: string; home: string; sharedDir: string; privateRoot: string };
};

/** Evaluates `kebab`, `squadHome`, and `deriveCreateDirs` exactly as they appear in PANEL_APP_SOURCE,
 * closed over the caller's `SNAPSHOT` (squadHome reads SNAPSHOT.squadsDir) — standalone from
 * createDraft/renderCreate so a test drives the pure derivation directly off a plain draft object. */
function loadCreateDirsHelpers(snapshot: Record<string, unknown>, state: Record<string, unknown> = {}): CreateDirsHelpers {
  const body =
    "var state = STATE;\n" +
    extractFunction(PANEL_APP_SOURCE, "kebab") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "squadHome") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "deriveCreateDirs") +
    "\nreturn { deriveCreateDirs: deriveCreateDirs };";
  const factory = makeFn("SNAPSHOT", "STATE", body) as (s: unknown, st: unknown) => CreateDirsHelpers;
  return factory(snapshot, state);
}

type SquadSwitchHelpers = {
  squadQuery: () => string;
  replaceSnapshot: (next: Record<string, unknown>) => void;
};

/** Evaluates `squadQuery` and `replaceSnapshot` exactly as they appear in PANEL_APP_SOURCE. Unlike
 * the other pure helpers above, both close over the module-level `SNAPSHOT` — so this loader wraps
 * them in a function that takes a `SNAPSHOT` object of the caller's choosing and returns helpers
 * closed over that same object, letting a test both read and mutate it. */
function loadSquadSwitchHelpers(snapshot: Record<string, unknown>): SquadSwitchHelpers {
  const body =
    extractFunction(PANEL_APP_SOURCE, "squadQuery") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "replaceSnapshot") +
    "\nreturn { squadQuery: squadQuery, replaceSnapshot: replaceSnapshot };";
  const factory = makeFn("SNAPSHOT", body) as (s: Record<string, unknown>) => SquadSwitchHelpers;
  return factory(snapshot);
}

type MemberCardResult = {
  id: string; name: string; face: string; kind: "coordinator" | "specialist" | "specialist"; line1: string;
  model: string; workspace: string | null; gateway: "ok" | "ko" | "unknown"; cards: { total: number; done: number };
} | null;
type MemberCardHelpers = {
  memberCard: (snapshot: unknown, live: unknown, catalogAgents: unknown, id: string) => MemberCardResult;
};

/** Evaluates `esc`, `faceMarkup`, `manifestSpecialist`, `workspaceBasename`, and `memberCard` exactly as
 * they appear in PANEL_APP_SOURCE — memberCard is self-contained (no closure over SNAPSHOT/state),
 * so it runs standalone with every argument passed in. */
function loadMemberCardHelpers(): MemberCardHelpers {
  const body =
    extractFunction(PANEL_APP_SOURCE, "esc") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "faceMarkup") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "manifestSpecialist") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "workspaceBasename") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "memberCard") +
    "\nreturn { memberCard: memberCard };";
  return makeFn(body)() as MemberCardHelpers;
}

type InFlightHelpers = { inFlightModel: (live: unknown) => Array<{ id: string; status: string }> };
function loadInFlightHelpers(): InFlightHelpers {
  const body = extractFunction(PANEL_APP_SOURCE, "inFlightModel") + "\nreturn { inFlightModel: inFlightModel };";
  return makeFn(body)() as InFlightHelpers;
}

function loadCardInner(): (card: Record<string, unknown>) => string {
  const body =
    ["esc", "capitalize", "toolsWord", "memberStatus", "cardRoleLine", "loadoutChipText", "cardHasVoice", "memberCardInner"].map((n) => extractFunction(PANEL_APP_SOURCE, n)).join("\n") +
    "\nreturn memberCardInner;";
  return makeFn(body)() as (card: Record<string, unknown>) => string;
}

describe("memberCard", () => {
  const snapshot = {
    manifest: {
      coordinator: { id: "atlas", source: "host" },
      specialists: [{ id: "vale", domain: "delivery" }],
    },
    members: [
      { id: "atlas", tier: "coordinator", role: "planner", identity: { name: "Manifest Atlas" }, model: "manifest-model" },
      { id: "vale", tier: "specialist", role: "member", domain: "delivery", model: "claw-model" },
    ],
    ephemerals: [{ id: "scout", applied: { model: "scout-model" } }],
  };

  it("prefers manifest identity name over stale gateway name while taking host model and workspace", () => {
    const { memberCard } = loadMemberCardHelpers();
    const live = { gateway: { ok: true, data: { atlas: { known: true, model: "gateway-model", workspace: "/s/private/atlas", identity: { name: "Gateway Atlas" } } } }, cards: { ok: false } };
    const card = memberCard(snapshot, live, [], "atlas");
    expect(card).toMatchObject({ id: "atlas", name: "Manifest Atlas", kind: "coordinator", model: "gateway-model", workspace: "atlas", gateway: "ok", line1: "planner" });
  });

  it("falls back to live gateway, then catalog, then id when manifest has no explicit identity name", () => {
    const { memberCard } = loadMemberCardHelpers();
    const unnamedSnapshot = {
      ...snapshot,
      members: [{ id: "atlas", tier: "coordinator", role: "planner", model: "manifest-model" }, snapshot.members[1]!],
    };
    const catalog = [{ id: "atlas", identityName: "Catalog Atlas", model: "catalog-model", workspace: "/s/private/atlas-ws" }];
    const card = memberCard(unnamedSnapshot, null, catalog, "atlas");
    expect(card).toMatchObject({ name: "Catalog Atlas", model: "catalog-model", workspace: "atlas-ws", gateway: "unknown" });
  });

  it("a claw (non-host) member never takes the host fallback chain: model from the manifest, workspace is its own id, kind specialist", () => {
    const { memberCard } = loadMemberCardHelpers();
    const live = { gateway: { ok: true, data: { vale: { known: false } } }, cards: { ok: false } };
    const card = memberCard(snapshot, live, [], "vale");
    expect(card).toMatchObject({ id: "vale", kind: "specialist", model: "claw-model", workspace: "vale", gateway: "ko", line1: "member · delivery" });
  });

  it("keeps an unresolved model unknown until the gateway answers", () => {
    const { memberCard } = loadMemberCardHelpers();
    const bareSnapshot = { ...snapshot, members: [{ id: "vale", tier: "specialist", domain: "delivery" }] };
    const card = memberCard(bareSnapshot, null, [], "vale");
    expect(card).toMatchObject({ model: "Unknown" });
  });

  it("returns an ephemeral card (unknown gateway, zero cards) for an ephemeral id", () => {
    const { memberCard } = loadMemberCardHelpers();
    const card = memberCard(snapshot, { gateway: { ok: true, data: {} }, cards: { ok: true, data: { byMember: {} } } }, [], "scout");
    expect(card).toEqual({
      id: "scout",
      name: "Scout",
      face: expect.stringContaining("<svg"),
      kind: "ephemeral",
      role: "",
      purpose: "",
      domain: "",
      loadout: null,
      isolation: "runtime",
      skills: [],
      persona: "",
      toolsAllow: [],
      toolsDeny: [],
      agentId: "",
      line1: "",
      model: "scout-model",
      workspace: null,
      gateway: "unknown",
      cards: { total: 0, done: 0 },
    });
  });

  // A standing specialist's card kind is "specialist"; it must never read as a spawn-only ephemeral.
  it("shows the display name, one role line, a model chip with the full id on hover, the loadout chip and registration", () => {
    const inner = loadCardInner();
    const base = { face: "X", name: "Atlas", model: "anthropic/claude-sonnet", gateway: "ok", installed: true, voice: null, voiceAvailable: false };
    const html = inner({ ...base, kind: "specialist", role: "builder", domain: "delivery", loadout: { mode: "narrow", count: 24 } });
    expect(html).toContain('<span class="name">Atlas</span>');
    expect(html).toContain('<span class="role">Builder · delivery</span>');
    expect(html).toContain('<span class="chip" title="anthropic/claude-sonnet">claude-sonnet</span>');
    expect(html).toContain('<span class="chip lo">24 tools</span>');
    expect(html).toContain("Registered");
    expect(html).toContain("avatar");
    expect(inner({ ...base, kind: "coordinator", loadout: null })).toContain('<span class="role">Coordinator</span>');
    expect(inner({ ...base, kind: "coordinator", loadout: null })).toContain("All tools");
  });

  it("never prints unavailable voice text on a card; a voice line appears only when a voiceId is configured", () => {
    const inner = loadCardInner();
    const base = { face: "X", name: "Atlas", model: "m", gateway: "ok", installed: true, kind: "specialist", loadout: null };
    const none = inner({ ...base, voice: null, voiceAvailable: false });
    expect(none).not.toContain("Voice");
    expect(none).not.toContain("unavailable");
    expect(inner({ ...base, voice: null, voiceAvailable: true })).not.toContain("Voice");
    expect(inner({ ...base, voice: { voiceId: "voice-1", label: "Iris", provider: "elevenlabs" } })).toContain("Voice Iris · elevenlabs");
    expect(inner({ ...base, voice: { voiceId: "alloy" } })).toContain("Voice alloy");
    expect(inner({ ...base, voice: { voiceId: "" } })).not.toContain("Voice");
  });

  it("pills a member Ready, Not started or Missing, and an ephemeral On demand with no loadout chip", () => {
    const inner = loadCardInner();
    const base = { face: "X", name: "n", model: "m", kind: "specialist", loadout: null, voice: null };
    expect(inner({ ...base, gateway: "ok", readiness: "Matches" })).toContain("Registered");
    expect(inner({ ...base, gateway: "ok", readiness: "Matches", runtime: { sandboxed: false } })).toContain("Ready");
    expect(inner({ ...base, gateway: "ok", readiness: "Review" })).toContain("Check setup");
    expect(inner({ ...base, gateway: "ok", readiness: "Unknown" })).toContain("Registered");
    expect(inner({ ...base, kind: "ephemeral", readiness: "Pending" })).toContain("Setup pending");
    expect(inner({ ...base, gateway: "ko", installed: false })).toContain("Not started");
    expect(inner({ ...base, gateway: "ko", installed: true })).toContain("Missing");
    const ephemeral = inner({ ...base, kind: "ephemeral", gateway: "unknown", role: "Frontend" });
    expect(ephemeral).toContain("On demand");
    expect(ephemeral).toContain("Frontend");
    expect(ephemeral).not.toContain("Spawns on demand");
    expect(ephemeral).not.toContain("chip lo");

    const derived = inner({ ...base, kind: "ephemeral", gateway: "unknown", purpose: "DevOps: AKS, Kustomize. Skill reference: /tmp/x" });
    expect(derived).toContain("DevOps");
    expect(derived).not.toContain("Spawns on demand");
  });

  it("requires a healthy runtime and matching configuration before showing Ready", () => {
    const { memberCard } = loadMemberCardHelpers();
    const inner = loadCardInner();
    const render = (runtime: unknown, state = "Matches") => {
      const live = {
        gateway: { ok: true, data: { vale: { known: true } } },
        matrix: { readiness: { rows: [{ id: "vale", state }] } },
        runs: runtime ? { ok: true, data: { vale: runtime } } : { ok: false },
      };
      const card = memberCard(snapshot, live, [], "vale");
      expect(card).toMatchObject({ gateway: "ok", readiness: state });
      return inner(card!);
    };
    const shell = (state: string, enabled = true, binds = 0) => ({
      sandboxed: true, backend: "openshell", openshell: { state, enabled, binds },
    });
    const docker = { sandboxed: true, backend: "docker", imagePresent: true };
    for (const runtime of [shell("ready"), docker]) {
      expect(render(runtime)).toContain('<span class="pill ok"><i></i>Ready</span>');
      expect(render(runtime, "Review")).toContain("Check setup");
      expect(render(runtime, "Pending")).toContain("Setup pending");
      expect(render(runtime, "Unknown")).toContain("Registered");
    }
    for (const runtime of [
      shell("unreachable"), shell("outdated"), shell("not-installed"), shell("ready", false), shell("ready", true, 1),
      { ...docker, imagePresent: false }, { ...docker, bindRefused: "/outside" },
    ]) {
      expect(render(runtime)).toContain('<span class="pill warn"><i></i>Check setup</span>');
    }
    for (const runtime of [
      null, shell("unknown"), { sandboxed: true, backend: "openshell" },
      { sandboxed: true, backend: "docker" }, { sandboxed: true, backend: "other" },
    ]) {
      expect(render(runtime)).toContain('<span class="pill dim"><i></i>Registered</span>');
    }
  });

  it("shows a specialist with no display name as its humanised id on the card, never the raw id", () => {
    const { memberCard } = loadMemberCardHelpers();
    const inner = loadCardInner();
    const snap = {
      manifest: { coordinator: { id: "atlas" }, specialists: [{ id: "frontend-lead", domain: "delivery" }] },
      members: [{ id: "frontend-lead", tier: "specialist", role: "builder", domain: "delivery", model: "m" }],
      ephemerals: [{ id: "api-integration", applied: { model: "m" } }],
    };
    const card = memberCard(snap, null, [], "frontend-lead");
    expect(card).toMatchObject({ name: "Frontend Lead" });
    const html = inner(card as Record<string, unknown>);
    expect(html).toContain("Frontend Lead");
    expect(html).not.toContain("FRONTEND-LEAD");
    expect(html).not.toContain("frontend-lead");
    const eph = memberCard(snap, null, [], "api-integration");
    expect(eph).toMatchObject({ name: "API Integration", kind: "ephemeral" });
    expect(inner(eph as Record<string, unknown>)).not.toContain("api-integration");
  });

  it("returns null for an id in neither members nor ephemerals", () => {
    const { memberCard } = loadMemberCardHelpers();
    expect(memberCard(snapshot, null, [], "nobody")).toBeNull();
  });

  it("sums cards.total/done from live.cards.data.byMember", () => {
    const { memberCard } = loadMemberCardHelpers();
    const live = { gateway: { ok: false }, cards: { ok: true, data: { byMember: { vale: { counts: { ready: 2, done: 3 } } } } } };
    const card = memberCard(snapshot, live, [], "vale");
    expect(card).toMatchObject({ cards: { total: 5, done: 3 } });
  });
});

describe("inFlightModel", () => {
  it("returns [] when live.cards is unavailable", () => {
    const { inFlightModel } = loadInFlightHelpers();
    expect(inFlightModel(null)).toEqual([]);
    expect(inFlightModel({ cards: { ok: false } })).toEqual([]);
  });

  it("keeps every card that is not done, in the board's order", () => {
    const { inFlightModel } = loadInFlightHelpers();
    const list = [
      { id: "c1", status: "running" },
      { id: "c2", status: "done" },
      { id: "c3", status: "blocked" },
    ];
    expect(inFlightModel({ cards: { ok: true, data: { list } } }).map((c) => c.id)).toEqual(["c1", "c3"]);
  });
});

describe("PANEL_APP_SOURCE", () => {
  it("is syntactically valid JavaScript", () => {
    expect(() => new Function(PANEL_APP_SOURCE)).not.toThrow();
  });

  it("wires the team name into the shell and gates the avatar filter on document.documentElement", () => {
    expect(PANEL_APP_SOURCE).toContain("SNAPSHOT.team.name");
    expect(PANEL_APP_SOURCE).toContain("function applySkin");
    expect(PANEL_APP_SOURCE).toContain('classList.toggle("pixelate"');
    expect(PANEL_APP_SOURCE).toContain('classList.toggle("scanlines"');
    expect(PANEL_APP_SOURCE).toContain("function loadAvatars");
    expect(PANEL_APP_SOURCE).toContain('"?avatar="');
  });

  it("carries no 'Aspect'/'aspect' wording and no MOVES <select>", () => {
    expect(PANEL_APP_SOURCE.toLowerCase()).not.toContain("aspect");
    expect(PANEL_APP_SOURCE).not.toContain("data-moves");
  });
});

describe("squadQuery and replaceSnapshot", () => {
  it("squadQuery returns &squad=<id> for a configured snapshot", () => {
    const { squadQuery } = loadSquadSwitchHelpers({ configured: true, squad: { id: "squad-alpha" } });
    expect(squadQuery()).toBe("&squad=squad-alpha");
  });

  it("squadQuery returns nothing for an unconfigured snapshot", () => {
    const { squadQuery } = loadSquadSwitchHelpers({ configured: false });
    expect(squadQuery()).toBe("");
  });

  it("replaceSnapshot leaves no key of the previous snapshot behind", () => {
    const snap: Record<string, unknown> = { configured: true, squad: { id: "squad-alpha" }, stale: "gone" };
    const { replaceSnapshot } = loadSquadSwitchHelpers(snap);
    replaceSnapshot({ configured: true, squad: { id: "squad-beta" } });
    expect(snap).toEqual({ configured: true, squad: { id: "squad-beta" } });
    expect(Object.prototype.hasOwnProperty.call(snap, "stale")).toBe(false);
  });
});

describe("parseHash with an unconfigured snapshot", () => {
  it("defaults to #create instead of #fight", () => {
    const { parseHash, getState } = loadParseHash({ configured: false }, "");
    parseHash();
    expect(getState().view).toBe("#create");
  });

  it("forces #create even when the hash names another view", () => {
    const { parseHash, getState } = loadParseHash({ configured: false }, "#fight");
    parseHash();
    expect(getState().view).toBe("#create");
  });

  it("still leaves #create alone as a normal route on a configured snapshot", () => {
    const { parseHash, getState } = loadParseHash({ configured: true }, "#create");
    parseHash();
    expect(getState().view).toBe("#create");
  });
});

// D10: a configured squad whose first-class members are all unknown to the gateway (a preset's
// ids the gateway has never run) lands on #create instead of #fight — but only on a genuinely hash-less
// landing; an operator's own explicit hash still wins.
const STRANDED_SNAPSHOT = { configured: true, members: [{ id: "atlas" }, { id: "vale" }] };
const STRANDED_LIVE = { gateway: { ok: true, data: { atlas: { known: false }, vale: { known: false } } } };
const KNOWN_LIVE = { gateway: { ok: true, data: { atlas: { known: true }, vale: { known: false } } } };

describe("first load with an empty hash", () => {
  const drawerKeyOf = makeFn(extractFunction(PANEL_APP_SOURCE, "drawerKeyOf") + "\nreturn drawerKeyOf;")() as (s: Record<string, unknown>) => string;
  const one = { configured: true, members: [{ id: "solo" }], manifest: { coordinator: { id: "solo" } } };
  const many = { configured: true, members: [{ id: "a" }, { id: "b" }, { id: "c" }], manifest: { coordinator: { id: "a" } } };

  it("opens no drawer for a squad with one member or with several", () => {
    for (const snapshot of [one, many]) {
      const { parseHash, getState } = loadParseHash(snapshot, "");
      parseHash();
      const s = getState();
      expect([s.node, s.add, s.move]).toEqual([null, null, null]);
      expect(drawerKeyOf(s)).toBe("");
    }
  });

  it("still names the drawer once one is open", () => {
    const { parseHash, getState } = loadParseHash(one, "#fight/node=solo");
    parseHash();
    expect(drawerKeyOf(getState())).toBe("solo|||");
  });
});

describe("parseHash with a stranded squad (D10)", () => {
  it("lands on #create when the hash is empty and live data shows zero members known", () => {
    const { parseHash, getState } = loadParseHash(STRANDED_SNAPSHOT, "", STRANDED_LIVE);
    parseHash();
    expect(getState().view).toBe("#create");
  });

  it("still defaults to #fight when live data has not loaded yet (state.live null)", () => {
    const { parseHash, getState } = loadParseHash(STRANDED_SNAPSHOT, "", null);
    parseHash();
    expect(getState().view).toBe("#fight");
  });

  it("does not redirect once at least one member is gateway-known", () => {
    const { parseHash, getState } = loadParseHash(STRANDED_SNAPSHOT, "", KNOWN_LIVE);
    parseHash();
    expect(getState().view).toBe("#fight");
  });

  it("an explicit hash still wins over the stranded redirect", () => {
    const { parseHash, getState } = loadParseHash(STRANDED_SNAPSHOT, "#results", STRANDED_LIVE);
    parseHash();
    expect(getState().view).toBe("#results");
  });
});

const CATALOG_AGENTS_OK = {
  roles: [],
  domains: [],
  models: { ok: false, reason: "n/a", ms: 0 },
  agents: {
    ok: true,
    ms: 1,
    data: [
      { id: "atlas", name: "Atlas", identityEmoji: "🦾", model: "opus", workspace: "/home/alex/workspace-marketing" },
      { id: "vale", name: "Vale", model: "sonnet", workspace: "/home/alex/support-desk", inSquad: "delivery-team" },
    ],
  },
  skills: { ok: false, reason: "n/a", ms: 0 },
};

describe("renderCreate", () => {
  it("labels isolation as applying to new agents when attaching a host roster", () => {
    const { createDraft, renderCreate } = loadCreateHelpers({ presets: [], squads: [], squadsDir: "/srv/squads" }, null, CATALOG_AGENTS_OK);
    expect(renderCreate()).toContain('<label>Sandbox for new agents<select data-f="backend"><option value="openshell" selected>OpenShell</option>');
    Object.assign(createDraft(), { members: ["atlas"], backend: "off" });
    const html = renderCreate();
    expect(html.match(/data-f="backend"/g)).toHaveLength(1);
    expect(html).toContain('<option value="off" selected>Off</option>');
  });

  it("renders a None option first, one <option> per preset, and the id field under Advanced", () => {
    const { renderCreate } = loadCreateHelpers({
      presets: [
        { name: "guarded-crew", coordinator: { id: "planner" }, specialists: [{ id: "builder", domain: "delivery" }], ephemerals: [] },
        { name: "knowledge-lab", coordinator: { id: "lead" }, specialists: [{ id: "investigator", domain: "research" }], ephemerals: [] },
      ],
      squads: [],
      squadsDir: "/srv/squads",
    });
    const html = renderCreate();
    expect(html.match(/<select data-f="preset">(.*?)<\/select>/)?.[1]?.match(/<option/g)).toHaveLength(3);
    expect(html).toContain('<option value="current" selected>Keep current routing</option>');
    expect(html).not.toContain("data-gguf-search");
    expect(html).toContain('<option value="" selected>Agents on this gateway</option>');
    expect(html).toContain('data-f="id"');
    expect(html.indexOf("<summary>Advanced</summary>")).toBeLessThan(html.indexOf('data-f="id"'));
  });

  it("offers verified local models separately from public GGUF lookup on request", () => {
    const { createDraft, renderCreate } = loadCreateHelpers({
      presets: [{ name: "guarded-crew", coordinator: { id: "planner" }, specialists: [], ephemerals: [] }],
      squads: [], squadsDir: "/srv/squads",
    }, null, { ...CATALOG_AGENTS_OK, models: { ok: true, data: [
      { key: "llama-cpp/local", available: true, local: true },
      { key: "llama-cpp/remote", available: true, local: false },
      { key: "other/unknown", available: null, local: true },
    ] } });
    Object.assign(createDraft(), { preset: "guarded-crew", modelRouting: "local-only" });
    const html = renderCreate();
    expect(html).toContain('value="llama-cpp/local"');
    expect(html).not.toContain("llama-cpp/remote");
    expect(html).not.toContain("other/unknown");
    expect(html).toContain("Search Hugging Face");
  });

  it("shows a dim line naming the stranded squad when D10's rule fired (SNAPSHOT.manifest.id)", () => {
    const { renderCreate } = loadCreateHelpers(
      { presets: [], squads: [], squadsDir: "/srv/squads", configured: true, members: [{ id: "atlas" }], manifest: { id: "delivery-team" } },
      STRANDED_LIVE,
    );
    const html = renderCreate();
    expect(html).toContain('<p class="dim">delivery-team has no agents on this gateway</p>');
    // The files-preview .dim paragraph (queried by the name-input listener) must still be first.
    expect(html.indexOf('Files: ')).toBeLessThan(html.indexOf("has no agents on this gateway"));
  });

  it("shows no stranded line for a normal (non-stranded) configured squad", () => {
    const { renderCreate } = loadCreateHelpers(
      { presets: [], squads: [], squadsDir: "/srv/squads", configured: true, members: [{ id: "atlas" }], manifest: { id: "delivery-team" } },
      KNOWN_LIVE,
    );
    expect(renderCreate()).not.toContain("has no agents on this gateway");
  });

  it("shows Loading agents… and a Refresh button while the catalog has not resolved (state.catalog null)", () => {
    const { renderCreate } = loadCreateHelpers({ presets: [], squads: [], squadsDir: "/srv/squads" }, null, null);
    const html = renderCreate();
    expect(html).toContain('data-prog="catalog" role="progressbar"');
    expect(html).toContain("Loading the gateway");
    expect(html).toContain("data-refresh-catalog=\"1\"");
    expect(html).not.toContain('data-f="member"');
  });

  it("shows the failure reason plus an Advanced hint when catalog.agents.ok is false", () => {
    const { renderCreate } = loadCreateHelpers(
      { presets: [], squads: [], squadsDir: "/srv/squads" },
      null,
      { roles: [], domains: [], models: { ok: false, reason: "n/a", ms: 0 }, agents: { ok: false, reason: "gateway unreachable", ms: 5 }, skills: { ok: false, reason: "n/a", ms: 0 } },
    );
    const html = renderCreate();
    expect(html).toContain("gateway unreachable");
    expect(html).toContain("Pick a preset above instead.");
  });

  it("renders one checklist row per catalog agent, disabled with a reason when already inSquad", () => {
    const { renderCreate } = loadCreateHelpers({ presets: [], squads: [], squadsDir: "/srv/squads" }, null, CATALOG_AGENTS_OK);
    const html = renderCreate();
    expect(html).toContain('data-f="member" value="atlas"');
    expect(html).toContain('data-f="member" value="vale"');
    expect(html).toContain("🦾 Atlas");
    expect(html).toContain("opus · workspace-marketing");
    // vale is already in a squad: its row is disabled and names the squad.
    const valeRowStart = html.indexOf('data-f="member" value="vale"');
    const valeRow = html.slice(html.lastIndexOf('<div class="mrow', valeRowStart), html.indexOf("</div>", valeRowStart) + 6);
    expect(valeRow).toContain("disabled");
    expect(html).toContain("in delivery-team");
  });

  it("shows Shared dir/Private root blank until an id exists, the same way Id itself starts blank", () => {
    const { renderCreate } = loadCreateHelpers({ presets: [], squads: [], squadsDir: "/srv/squads" });
    const html = renderCreate();
    expect(html).toContain('<label>Shared dir<input data-f="sharedDir" value=""></label>');
    expect(html).toContain('<label>Private root<input data-f="privateRoot" value=""></label>');
  });

  it("shows the proposal confirmation on New squad when another squad is already configured", () => {
    const { renderCreate, state } = loadCreateHelpers({ configured: true, presets: [], squads: [], squadsDir: "/srv/squads" });
    state.up = { proposalId: "prop-1", phase: "plan", plan: { members: [] } };
    expect(renderCreate()).toContain('data-up-start="1">START</button>');
  });

  it("derives real Shared dir/Private root values off the name-derived id, not placeholders", () => {
    const { renderCreate, createDraft } = loadCreateHelpers({ presets: [], squads: [], squadsDir: "/srv/squads" });
    Object.assign(createDraft(), { name: "Alpha Squad" });
    const html = renderCreate();
    expect(html).toContain('<label>Shared dir<input data-f="sharedDir" value="/srv/squads/alpha-squad/shared"></label>');
    expect(html).toContain('<label>Private root<input data-f="privateRoot" value="/srv/squads/alpha-squad/private"></label>');
  });

  it("keeps an operator-typed Shared dir/Private root instead of the derived value once edited", () => {
    const { renderCreate, createDraft } = loadCreateHelpers({ presets: [], squads: [], squadsDir: "/srv/squads" });
    Object.assign(createDraft(), { name: "Alpha Squad", sharedDir: "/custom/shared", sharedDirEdited: true, privateRoot: "/custom/private", privateRootEdited: true });
    const html = renderCreate();
    expect(html).toContain('<label>Shared dir<input data-f="sharedDir" value="/custom/shared"></label>');
    expect(html).toContain('<label>Private root<input data-f="privateRoot" value="/custom/private"></label>');
  });
});

describe("deriveCreateDirs", () => {
  it("derives id/sharedDir/privateRoot from the name when nothing is edited", () => {
    const { deriveCreateDirs } = loadCreateDirsHelpers({ squadsDir: "/srv/squads" });
    const d = deriveCreateDirs({ name: "Alpha Squad", id: "", idEdited: false, sharedDir: "", sharedDirEdited: false, privateRoot: "", privateRootEdited: false });
    expect(d).toEqual({
      id: "alpha-squad",
      home: "/srv/squads/alpha-squad",
      sharedDir: "/srv/squads/alpha-squad/shared",
      privateRoot: "/srv/squads/alpha-squad/private",
    });
  });

  it("uses the squad folder even when the host has a default workspace", () => {
    const { deriveCreateDirs } = loadCreateDirsHelpers(
      { squadsDir: "/srv/squads" },
      { inference: { office: { hostWorkspace: "/h/agents", source: "agents.defaults.workspace" } } },
    );
    const base = { sharedDir: "", sharedDirEdited: false, privateRoot: "", privateRootEdited: false };
    expect(deriveCreateDirs({ name: "Alpha Squad", id: "", idEdited: false, ...base }).privateRoot).toBe("/srv/squads/alpha-squad/private");
    expect(deriveCreateDirs({ name: "", id: "", idEdited: false, ...base }).privateRoot).toBe("");
  });

  it("leaves everything blank before a name or id exists", () => {
    const { deriveCreateDirs } = loadCreateDirsHelpers({ squadsDir: "/srv/squads" });
    const d = deriveCreateDirs({ name: "", id: "", idEdited: false, sharedDir: "", sharedDirEdited: false, privateRoot: "", privateRootEdited: false });
    expect(d.id).toBe("");
    expect(d.sharedDir).toBe("");
    expect(d.privateRoot).toBe("");
  });

  it("stops deriving the id once idEdited is set, and re-derives sharedDir/privateRoot off the typed id", () => {
    const { deriveCreateDirs } = loadCreateDirsHelpers({ squadsDir: "/srv/squads" });
    const d = deriveCreateDirs({ name: "Alpha Squad", id: "custom-id", idEdited: true, sharedDir: "", sharedDirEdited: false, privateRoot: "", privateRootEdited: false });
    expect(d.id).toBe("custom-id");
    expect(d.sharedDir).toBe("/srv/squads/custom-id/shared");
    expect(d.privateRoot).toBe("/srv/squads/custom-id/private");
  });

  it("freezes only sharedDir when sharedDirEdited is set, leaving privateRoot still deriving", () => {
    const { deriveCreateDirs } = loadCreateDirsHelpers({ squadsDir: "/srv/squads" });
    const d = deriveCreateDirs({ name: "Alpha", id: "", idEdited: false, sharedDir: "/custom/shared", sharedDirEdited: true, privateRoot: "", privateRootEdited: false });
    expect(d.sharedDir).toBe("/custom/shared");
    expect(d.privateRoot).toBe("/srv/squads/alpha/private");
  });

  it("freezes only privateRoot when privateRootEdited is set, leaving sharedDir still deriving", () => {
    const { deriveCreateDirs } = loadCreateDirsHelpers({ squadsDir: "/srv/squads" });
    const d = deriveCreateDirs({ name: "Alpha", id: "", idEdited: false, sharedDir: "", sharedDirEdited: false, privateRoot: "/custom/private", privateRootEdited: true });
    expect(d.privateRoot).toBe("/custom/private");
    expect(d.sharedDir).toBe("/srv/squads/alpha/shared");
  });
});
