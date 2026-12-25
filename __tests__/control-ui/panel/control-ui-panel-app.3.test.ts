import { describe, expect, it, vi } from "vitest";

import { fitRow as tsFitRow, maxRowChars as tsMaxRowChars } from "../../../src/control-ui/graph/graph-layout.js";
import { deriveDomain as tsDeriveDomain } from "../../../src/host/member/host-member-derive.js";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { PANEL_STYLE } from "../../../src/control-ui/panel/panel-style.js";
import { loadManifestFormHelpers, type SquadForm } from "../../helpers/manifest-form-runtime.js";
import { extractFunction, makeFn } from "../../helpers/runtime-source.js";



type VictoryMark = { done: number; latest: number | null };
type VictoryDetectionHelpers = {
  victoryMark: (live: unknown) => VictoryMark | null;
  victoryFired: (prev: VictoryMark | null, next: VictoryMark | null) => boolean;
};

/** Evaluates `victoryMark` and `victoryFired` exactly as they appear in PANEL_APP_SOURCE — both are
 * pure functions of their arguments alone (no closure over SNAPSHOT/state), so each runs standalone. */
function loadVictoryDetectionHelpers(): VictoryDetectionHelpers {
  const body =
    extractFunction(PANEL_APP_SOURCE, "victoryMark") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "victoryFired") +
    "\nreturn { victoryMark: victoryMark, victoryFired: victoryFired };";
  return makeFn(body)() as VictoryDetectionHelpers;
}

type FanfareNote = { freq: number; at: number; dur: number; wave: "square" | "triangle" };
type FanfareHelpers = { fanfareScore: () => FanfareNote[] };

/** Evaluates `fanfareScore` exactly as it appears in PANEL_APP_SOURCE — a pure function with no
 * arguments and no closure over SNAPSHOT/state. */
function loadFanfareHelpers(): FanfareHelpers {
  const body = extractFunction(PANEL_APP_SOURCE, "fanfareScore") + "\nreturn { fanfareScore: fanfareScore };";
  return makeFn(body)() as FanfareHelpers;
}

describe("victoryMark", () => {
  it("returns null when live is missing or live.cards is not ok", () => {
    const { victoryMark } = loadVictoryDetectionHelpers();
    expect(victoryMark(null)).toBeNull();
    expect(victoryMark({ cards: { ok: false } })).toBeNull();
  });

  it("sums counts.done across byMember and finds the max completedAt among done finished cards", () => {
    const { victoryMark } = loadVictoryDetectionHelpers();
    const live = {
      cards: {
        ok: true,
        data: {
          byMember: { atlas: { counts: { done: 2, ready: 1 } }, vale: { counts: { done: 3 } } },
          finished: [
            { id: "c1", agentId: "atlas", status: "done", sessionKey: "s1", completedAt: 100 },
            { id: "c2", agentId: "vale", status: "review", sessionKey: "s2", completedAt: 500 },
            { id: "c3", agentId: "vale", status: "done", sessionKey: "s3", completedAt: 300 },
          ],
        },
      },
    };
    expect(victoryMark(live)).toEqual({ done: 5, latest: 300 });
  });

  it("latest is null when no finished card has status done", () => {
    const { victoryMark } = loadVictoryDetectionHelpers();
    const live = {
      cards: { ok: true, data: { byMember: {}, finished: [{ id: "c1", agentId: "a", status: "blocked", sessionKey: "s", completedAt: 10 }] } },
    };
    expect(victoryMark(live)).toEqual({ done: 0, latest: null });
  });
});

describe("victoryFired", () => {
  it("never fires when either side is null — this is the seed/no-fire rule (a fresh page's first poll only seeds)", () => {
    const { victoryFired } = loadVictoryDetectionHelpers();
    expect(victoryFired(null, { done: 1, latest: null })).toBe(false);
    expect(victoryFired({ done: 1, latest: null }, null)).toBe(false);
    expect(victoryFired(null, null)).toBe(false);
  });

  it("fires when next.done is greater than prev.done", () => {
    const { victoryFired } = loadVictoryDetectionHelpers();
    expect(victoryFired({ done: 1, latest: null }, { done: 2, latest: null })).toBe(true);
    expect(victoryFired({ done: 2, latest: null }, { done: 2, latest: null })).toBe(false);
  });

  it("fires when next.latest is greater than prev.latest and both are non-null", () => {
    const { victoryFired } = loadVictoryDetectionHelpers();
    expect(victoryFired({ done: 2, latest: 100 }, { done: 2, latest: 200 })).toBe(true);
    expect(victoryFired({ done: 2, latest: 200 }, { done: 2, latest: 200 })).toBe(false);
    expect(victoryFired({ done: 2, latest: 200 }, { done: 2, latest: 100 })).toBe(false);
  });

  it("does not fire on latest alone when prev.latest is null (nothing to compare against yet)", () => {
    const { victoryFired } = loadVictoryDetectionHelpers();
    expect(victoryFired({ done: 2, latest: null }, { done: 2, latest: 200 })).toBe(false);
  });
});

type BannerHelpers = {
  newestDoneCardDetail: (live: unknown) => { member: string; cardId: string; title: string } | null;
  renderBanner: (detail: { member: string; cardId: string; title: string } | null) => string;
  journeyBanner: (cut: boolean) => string;
};

/** Runs `newestDoneCardDetail` and `victory` as they appear in PANEL_APP_SOURCE against a minimal document. */
function loadBannerHelpers(existing?: { remove: () => void }): BannerHelpers {
  const body =
    "var state = { victoryTimer: null }; var shown = '';" +
    "var document = { getElementById: function () { return existing; }, createElement: function () { return { setAttribute: function () {}, innerHTML: '' }; }," +
    " body: { appendChild: function (el) { shown = el.innerHTML; } } };" +
    "function displayNameOf(id) { return 'Atlas'; }\n" +
    extractFunction(PANEL_APP_SOURCE, "esc") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "newestDoneCardDetail") +
    "\n" +
    extractFunction(PANEL_APP_SOURCE, "victory") +
    "\nreturn { newestDoneCardDetail: newestDoneCardDetail, renderBanner: function (d) { victory('banner', d); clearTimeout(state.victoryTimer); return shown; }," +
    " journeyBanner: function (cut) { shown = ''; victory('banner', null, { title: 'BOSS DEFEATED', sub: 'Ship it', quiet: false }, cut); clearTimeout(state.victoryTimer); return shown; } };";
  return makeFn("existing", body)(existing) as BannerHelpers;
}

describe("victory banner naming", () => {
  const live = {
    cards: {
      ok: true,
      data: {
        finished: [{ id: "card-refs", agentId: "atlas", status: "done" }],
        list: [{ id: "card-other", title: "Other" }, { id: "card-refs", title: "Find three reference sites" }],
      },
    },
  };

  it("newestDoneCardDetail takes the title from the board list for the newest done card", () => {
    const { newestDoneCardDetail } = loadBannerHelpers();
    expect(newestDoneCardDetail(live)).toEqual({ member: "atlas", cardId: "card-refs", title: "Find three reference sites" });
  });

  it("newestDoneCardDetail has an empty title when no card carries one", () => {
    const { newestDoneCardDetail } = loadBannerHelpers();
    const bare = { cards: { ok: true, data: { finished: [{ id: "x", agentId: "atlas", status: "done" }], list: [] } } };
    expect(newestDoneCardDetail(bare)?.title).toBe("");
  });

  it("the banner names the card by its title and never shows the card id", () => {
    const { renderBanner } = loadBannerHelpers();
    const html = renderBanner({ member: "atlas", cardId: "card-refs", title: "Find three reference sites" });
    expect(html).toContain("finished “Find three reference sites”");
    expect(html).not.toContain("card-refs");
  });

  it("the banner reads 'finished a card' when the title is empty", () => {
    const { renderBanner } = loadBannerHelpers();
    expect(renderBanner({ member: "atlas", cardId: "card-refs", title: "" })).toContain("Atlas finished a card</div>");
  });

  it("shows a Journey event's banner, and none once the Journey plays the event as its own cut-in", () => {
    const remove = vi.fn();
    const { journeyBanner } = loadBannerHelpers({ remove });
    expect(journeyBanner(false)).toContain('<div class="v-title">BOSS DEFEATED</div><div class="v-sub">Ship it</div>');
    expect(remove).toHaveBeenCalledOnce();
    expect(journeyBanner(true)).toBe("");
    expect(remove).toHaveBeenCalledOnce();
  });
});

describe("fight sounds", () => {
  type Osc = { type: string; frequency: { value: number; ramps: number[] }; started: number[] };
  /** playSfx as it appears in PANEL_APP_SOURCE, on an AudioContext that records what it is asked to play. */
  const loadSfx = (opts: { victory?: string; ctx?: string; hidden?: boolean; motion?: boolean; view?: string } = {}) => {
    const oscs: Osc[] = [];
    const peaks: number[] = [];
    const ctx = {
      state: opts.ctx ?? "running",
      currentTime: 10,
      destination: {},
      createOscillator: () => {
        const osc = { type: "", frequency: { value: 0, ramps: [] as number[], setValueAtTime: () => {}, exponentialRampToValueAtTime(to: number) { this.ramps.push(to); } }, started: [] as number[], connect: () => {}, start(at: number) { this.started.push(at); }, stop: () => {} };
        oscs.push(osc);
        return osc;
      },
      createGain: () => {
        let first = true;
        return { gain: { setValueAtTime: () => {}, linearRampToValueAtTime: (value: number) => { if (first) peaks.push(value); first = false; } }, connect: () => {} };
      },
    };
    const clock = { t: 1000 };
    const body =
      "var SFX_GAP_MS = " + /var SFX_GAP_MS = (\d+);/.exec(PANEL_APP_SOURCE)![1] + "; var SFX_AT = 0;\n" +
      ["victoryMode", "sfxScore", "fanfareScore", "playFanfare", "playSfx"].map((n) => extractFunction(PANEL_APP_SOURCE, n)).join("\n") +
      "\nreturn { playSfx: playSfx, sfxScore: sfxScore, fanfare: function () { playFanfare(audioCtx(), fanfareScore()); } };";
    const api = new Function("SNAPSHOT", "document", "audioCtx", "Date", "state", "journeyMotionOn", body)(
      { manifest: { ui: opts.victory === undefined ? {} : { victory: opts.victory } } }, { hidden: !!opts.hidden }, () => ctx, { now: () => clock.t },
      { view: opts.view ?? "#journey" }, () => opts.motion !== false,
    ) as { playSfx: (kind: string) => boolean; sfxScore: (kind: string) => FanfareNote[]; fanfare: () => void };
    return { api, oscs, peaks, clock };
  };
  const kinds = ["strike", "heavy", "arrow", "orb", "guard", "vs", "ko"];

  it("plays only when the squad chose chiptune, a gesture has started the audio and the tab shows", () => {
    for (const quiet of [
      {}, { victory: "silent" }, { victory: "chiptune", ctx: "suspended" }, { victory: "chiptune", hidden: true },
      { victory: "chiptune", motion: false }, { victory: "chiptune", view: "#fight" },
    ]) {
      const { api, oscs } = loadSfx(quiet);
      expect(api.playSfx("strike")).toBe(false);
      expect(oscs).toHaveLength(0);
    }
    const { api, oscs } = loadSfx({ victory: "chiptune" });
    expect(api.playSfx("strike")).toBe(true);
    expect(oscs).toHaveLength(api.sfxScore("strike").length);
    expect(api.playSfx("whistle")).toBe(false);
  });

  it("drops a blow that lands within the gap of the last sound, never a cut-in's sting", () => {
    const { api, clock } = loadSfx({ victory: "chiptune" });
    expect(api.playSfx("strike")).toBe(true);
    clock.t += 40;
    expect(api.playSfx("heavy")).toBe(false);
    expect(api.playSfx("vs")).toBe(true);
    clock.t += 60;
    expect(api.playSfx("arrow")).toBe(false);
    expect(api.playSfx("ko")).toBe(true);
    clock.t += 70;
    expect(api.playSfx("arrow")).toBe(true);
  });

  it("keeps every fight sound under half a second and quieter than the fanfare, and slides a blow's pitch down", () => {
    const { api, oscs, peaks } = loadSfx({ victory: "chiptune" });
    for (const kind of kinds) {
      const score = api.sfxScore(kind);
      expect(score.length).toBeGreaterThan(0);
      for (const note of score as (FanfareNote & { gain: number })[]) {
        expect(note.at + note.dur).toBeLessThanOrEqual(0.5);
        expect(note.gain).toBeLessThan(0.12);
        expect(note.freq).toBeGreaterThan(20);
      }
    }
    api.playSfx("strike");
    expect(oscs[0]!.frequency.value).toBe(196);
    expect(oscs[0]!.frequency.ramps).toEqual([98]);
    expect(oscs[0]!.started).toEqual([10]);
    expect(peaks).toEqual([0.05, 0.08]);
  });

  it("leaves the fanfare at its own level with no slide", () => {
    const { api, oscs, peaks } = loadSfx({ victory: "chiptune" });
    api.fanfare();
    expect(peaks).toEqual(oscs.map(() => 0.12));
    expect(oscs.flatMap((o) => o.frequency.ramps)).toEqual([]);
  });
});

describe("fanfareScore", () => {
  it("returns 6-12 notes spanning 1.4-2.0s with every freq in 100-2100Hz on a square/triangle wave", () => {
    const { fanfareScore } = loadFanfareHelpers();
    const score = fanfareScore();
    expect(score.length).toBeGreaterThanOrEqual(6);
    expect(score.length).toBeLessThanOrEqual(12);
    const totalLength = Math.max(...score.map((n) => n.at + n.dur));
    expect(totalLength).toBeGreaterThanOrEqual(1.4);
    expect(totalLength).toBeLessThanOrEqual(2.0);
    for (const note of score) {
      expect(note.freq).toBeGreaterThanOrEqual(100);
      expect(note.freq).toBeLessThanOrEqual(2100);
      expect(["square", "triangle"]).toContain(note.wave);
    }
  });

  it("is an ascending square arpeggio resolving up, with a triangle bass well under it", () => {
    const { fanfareScore } = loadFanfareHelpers();
    const score = fanfareScore();
    const squareByTime = score.filter((n) => n.wave === "square").sort((a, b) => a.at - b.at);
    expect(squareByTime[squareByTime.length - 1].freq).toBeGreaterThan(squareByTime[0].freq);
    const bass = score.filter((n) => n.wave === "triangle");
    expect(bass.length).toBeGreaterThan(0);
    const minSquareFreq = Math.min(...squareByTime.map((n) => n.freq));
    for (const note of bass) expect(note.freq).toBeLessThan(minSquareFreq);
  });

  it("is deterministic", () => {
    const { fanfareScore } = loadFanfareHelpers();
    expect(fanfareScore()).toEqual(fanfareScore());
  });
});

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

  it("formForSquad carries victory from ui.victory, defaulting to an empty string", () => {
    const { formForSquad } = loadManifestFormHelpers();
    expect(formForSquad(snapshotWith({ skin: "modern" })).fields.victory).toBe("");
    expect(formForSquad(snapshotWith({ victory: "chiptune" })).fields.victory).toBe("chiptune");
  });

  it("buildProposedManifest writes ui.victory when set and deletes it when blanked", () => {
    const { formForSquad, buildProposedManifest } = loadManifestFormHelpers();
    const snapshot = snapshotWith({ skin: "modern" });
    const form = formForSquad(snapshot);
    form.fields.victory = "silent";
    const built = buildProposedManifest(snapshot, form, "save");
    expect(built.manifest?.ui).toEqual({ skin: "modern", victory: "silent" });

    const snapshot2 = snapshotWith({ skin: "modern", victory: "silent" });
    const form2 = formForSquad(snapshot2);
    form2.fields.victory = "";
    const built2 = buildProposedManifest(snapshot2, form2, "save");
    expect(built2.manifest?.ui).toEqual({ skin: "modern" });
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
    const markup = makeFn(
      extractFunction(PANEL_APP_SOURCE, "esc") + "\n" +
      extractFunction(PANEL_APP_SOURCE, "exportTemplatesMarkup") + "\nreturn exportTemplatesMarkup;",
    )() as (busy: boolean, result: unknown) => string;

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
      const source = ["declaredVoiceOf", "voiceProvidersList", "initVoiceDraft", "resolveVoiceDraftProvider"]
        .map((name) => extractFunction(PANEL_APP_SOURCE, name)).join("\n");
      const save = makeFn("SNAPSHOT", "state", "post", "render", source + "\nasync " +
        extractFunction(PANEL_APP_SOURCE, "saveVoice") + '\nstate.voiceDraft = initVoiceDraft("lead"); state.voiceDraft.label = "Narrator"; return saveVoice;');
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
