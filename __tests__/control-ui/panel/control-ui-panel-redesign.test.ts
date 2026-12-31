import { describe, expect, it } from "vitest";

import { tabFn } from "../../helpers/tab-script.js";

const run = (params: string[], values: unknown[], body: string) => tabFn(...params, body)(...values);

describe("degradedNote", () => {
  const body = "return degradedNote;";
  const note = run([], [], body) as (sources: unknown[]) => string;

  it("shows the errorSummary as the text and the raw host message once, inside a closed Details", () => {
    const raw = "ENOENT: /Users/x/.openclaw/workboard.sqlite port 4010";
    const html = note([
      [{ ok: false, reason: raw, errorSummary: "The Workboard can't be reached right now, so cards are hidden." }, "Workboard"],
      [{ ok: false, reason: raw, errorSummary: "Usage numbers aren't available from the host yet." }, "Usage"],
    ]);
    expect((html.match(/class="degraded"/g) || []).length).toBe(1);
    expect(html).toContain("<p>The Workboard can&#39;t be reached right now, so cards are hidden. Usage numbers aren&#39;t available from the host yet.</p>");
    expect(html.split(raw)).toHaveLength(2);
    const details = html.slice(html.indexOf("<details"));
    expect(details).toContain(raw);
    expect(html).not.toMatch(/<details[^>]* open/);
    expect(html.slice(0, html.indexOf("<details"))).not.toContain("ENOENT");
  });

  it("says a plain sentence per source when the host sent no errorSummary, and nothing when every source is fine", () => {
    const html = note([[{ ok: false, reason: "spawn failed" }, "Usage"], [{ ok: true, data: {} }, "Gateway"], [null, "Ledger"]]);
    expect(html).toContain("Usage numbers aren&#39;t available from the host yet.");
    expect(note([[{ ok: true, data: {} }, "Gateway"], [null, "Workboard"]])).toBe("");
  });
});

describe("a running card's trail", () => {
  const NOW = 1_000_000;
  const beat = (activity: unknown) =>
    run(["state"], [{ live: { activity } }], "return cardBeat;") as (card: unknown, now: number) => string;

  it("counts the tool steps and names the last tool and when it began, with the tokens once known", () => {
    const say = beat({ c1: { calls: 0, tokens: 0, tools: 7, tool: "exec", lastAt: NOW - 5000, thinkingSince: NOW - 3 * 60_000 } });
    expect(say({ id: "c1", status: "running" }, NOW)).toBe("step 7 · exec · just now");
    const later = beat({ c1: { calls: 1, tokens: 4200, tools: 2, tool: "read", lastAt: NOW, toolAt: NOW - 5 * 60_000 } });
    expect(later({ id: "c1", status: "running" }, NOW)).toBe("step 2 · read · 5 min ago · 4k tokens");
  });

  it("says thinking, and for how long, before the first tool", () => {
    expect(beat({ c1: { calls: 0, tokens: 0, tools: 0, lastAt: NOW, thinkingSince: NOW - 5000 } })({ id: "c1", status: "running" }, NOW)).toBe("thinking");
    expect(beat({ c1: { calls: 0, tokens: 0, tools: 0, lastAt: NOW, thinkingSince: NOW - 3 * 60_000 } })({ id: "c1", status: "running" }, NOW)).toBe("thinking for 3 min");
  });

  it("falls back to the time since the last step, and says nothing for a card that is not running", () => {
    const say = beat({ c1: { calls: 1, tokens: 0, tools: 0, lastAt: NOW - 5 * 60_000 } });
    expect(say({ id: "c1", status: "running" }, NOW)).toBe("last step 5 min ago");
    expect(say({ id: "c1", status: "review" }, NOW)).toBe("");
    expect(say({ id: "c2", status: "running" }, NOW)).toBe("");
  });
});

describe("a live read whose board failed", () => {
  const MIN = 60_000;
  const keep = run([], [], "return keepLastGood;") as (prev: unknown, next: Record<string, Record<string, unknown>>, now: number) => void;
  const good = { at: 1000, cards: { ok: true, data: { list: [{ id: "c1" }] } }, gateway: { ok: true, data: { m: 1 } } };

  it("keeps the last good cards and member list with the time they were read and the failure", () => {
    const next = { at: 9000, cards: { ok: false, reason: "timeout", errorSummary: "slow" }, gateway: { ok: true, data: { m: 2 } } };
    keep(good, next, 9000);
    expect(next.cards).toEqual({ ok: true, data: good.cards.data, staleSince: 1000, reason: "timeout", errorSummary: "slow" });
    expect(next.gateway).toEqual({ ok: true, data: { m: 2 } });
    const again = { at: 20000, cards: { ok: false, reason: "timeout" } };
    keep(next, again, 20000);
    expect(again.cards.staleSince).toBe(1000);
  });

  it("lets the failure through after five minutes, and when there was no good read", () => {
    const next = { at: 1000 + 6 * MIN, cards: { ok: false, reason: "timeout" } };
    keep(good, next, 1000 + 6 * MIN);
    expect(next.cards).toEqual({ ok: false, reason: "timeout" });
    const first = { at: 5, cards: { ok: false, reason: "down" } };
    keep(null, first, 5);
    expect(first.cards.ok).toBe(false);
  });

  it("says in the note that the cards shown are the last good ones and from when", () => {
    const note = run(["Date"], [{ now: () => 1000 + 2 * MIN }], "return degradedNote;") as (sources: unknown[]) => string;
    const html = note([[{ ok: true, data: {}, staleSince: 1000, reason: "workboard timed out" }, "Workboard"], [{ ok: true, data: {}, staleSince: 1000 }, "Gateway"]]);
    expect(html).toContain("The Workboard did not answer just now. Showing what it said 2 min ago. The member list did not answer just now. Showing what it said 2 min ago.");
    expect(html).toContain("workboard timed out");
  });
});

describe("a card's status right after an action", () => {
  const board = (at: number, status: string) => ({ at, cards: { ok: true, data: { list: [{ id: "c1", status, updatedAt: 1 }] } } });
  const first = (state: { live: { cards: { data: { list: Array<Record<string, unknown>> } } } }) => state.live.cards.data.list[0]!;

  it("shows the new status at once and keeps it until a live read built after the change arrives", () => {
    const state = { cardPatches: {} as Record<string, unknown>, live: board(1000, "blocked"), liveRequest: 1 };
    let clock = 5000;
    const api = run(["state", "Date"], [state, { now: () => clock }], "return { patch: patchLiveCard, apply: applyCardPatches };") as { patch: (id: string, status: string) => void; apply: () => void };
    api.patch("c1", "running");
    expect(first(state)).toMatchObject({ status: "running", startedAt: 5000, patchedAt: 5000, optimistic: true, updatedAt: 1 });
    state.live = board(4000, "blocked");
    api.apply();
    expect(first(state).status).toBe("running");
    state.live = board(1500, "review");
    state.liveRequest++;
    api.apply();
    expect(first(state).status).toBe("review");
    expect(state.cardPatches).toEqual({});
    api.patch("c1", "done");
    clock = 70000;
    state.live = board(1000, "review");
    api.apply();
    expect(first(state).status).toBe("review");
  });

  it("keeps a sent card visible when the next board read has not seen it", () => {
    const state = { cardPatches: {}, live: board(1000, "blocked"), liveRequest: 1 };
    const api = run(["state", "Date"], [state, { now: () => 5000 }], "return { patch: patchLiveCard, apply: applyCardPatches };") as { patch: (id: string, status: string, draft: object) => void; apply: () => void };
    api.patch("c2", "running", { id: "c2", title: "Draft the brief" });
    state.live = board(1200, "blocked");
    state.liveRequest++;
    api.apply();
    expect(state.live.cards.data.list).toContainEqual(expect.objectContaining({ id: "c2", title: "Draft the brief", status: "running" }));
  });
});

describe("member names", () => {
  const body = "return memberCard;";
  const memberCard = run([], [], body) as (...a: unknown[]) => { name: string };
  const snapshot = {
    manifest: { coordinator: { id: "my-squad-atlas" }, specialists: [{ id: "my-squad-vale", domain: "delivery" }] },
    members: [
      { id: "my-squad-atlas", displayName: "Atlas", tier: "coordinator" },
      { id: "my-squad-vale", displayName: "my-squad-vale", tier: "specialist", domain: "delivery" },
    ],
    ephemerals: [],
  };

  it("names a card by its displayName, and by the humanised id when the member has no name", () => {
    expect(memberCard(snapshot, null, [], "my-squad-atlas").name).toBe("Atlas");
    expect(memberCard(snapshot, null, [], "my-squad-vale").name).toBe("My Squad Vale");
  });

  it("names a graph node by displayName, cuts a long name to its card with an ellipsis, keeps the whole name in the title and writes sentence-case card lines", () => {
    const graphBody =
      "return graphMarkup;";
    const graph = {
      width: 400, height: 200,
      domains: [{ id: "delivery", x: 190, y: 132, w: 220, h: 128 }],
      edges: [{ kind: "assign", to: ["my-squad-vale"], d: "M1 1 L2 2" }],
      captions: [{ x: 10, y: 120, text: "Assigns cards", anchor: "start" }],
      nodes: [{ id: "my-squad-atlas", kind: "coordinator", x: 10, y: 20, w: 250, h: 84 }, { id: "my-squad-vale", kind: "specialist", x: 290, y: 160, w: 250, h: 84 }],
    };
    const graphMarkup = run(
      ["state", "SNAPSHOT", "findMember", "findEphemeral", "memberLive", "gwStatus", "isHostMember", "loadoutChipText", "capitalize"],
      [
        { live: null },
        { graph, members: [{ id: "my-squad-atlas", displayName: "Delivery Operations Coordinator" }, { id: "my-squad-vale", displayName: "Vale" }] },
        (id: string) => ({ id, displayName: id === "my-squad-atlas" ? "Delivery Operations Coordinator" : "Vale", role: "builder" }),
        () => null,
        () => ({ c: { counts: { done: 1, todo: 1 } } }),
        () => null,
        () => false,
        () => "All tools",
        (s: string) => s.charAt(0).toUpperCase() + s.slice(1),
      ],
      "var CHAR_WIDTH_EM = 0.7; var ROW_INSET_PX = 24;\n" + graphBody,
    ) as (g: unknown) => string;
    const svg = graphMarkup(graph);
    const names = [...svg.matchAll(/class="wire-name">([^<]*)</g)].map((m) => m[1]);
    expect(names).toEqual(["Delivery Operations Coo…", "Vale"]);
    expect(svg).toContain("<title>Delivery Operations Coordinator\nCoordinator · All tools\n2 cards · 1 done</title>");
    expect(svg).toContain('aria-label="Delivery Operations Coordinator, Coordinator · All tools"');
    expect(svg).not.toContain(">my-squad");
    expect(svg).toContain('<rect x="10" y="20" width="250" height="84" rx="12"></rect>');
    expect(svg).toContain('<rect x="290" y="160" width="250" height="84" rx="12"></rect>');
    expect(svg).toContain(">Coordinator · All tools<");
    expect(svg).toContain(">Builder · All tools<");
    expect(svg).toContain(">2 cards · 1 done<");
    expect(svg).toContain('class="wire-domain">Delivery</text>');
    expect(svg).not.toMatch(/dasharray|GATEWAY|COORDINATOR/);
    expect(svg).toContain('<svg class="wire wide" viewBox="0 0 400 200" width="400" height="200"');
  });
});

describe("SQUAD view parts", () => {
  const SNAP = {
    manifest: { coordinator: { id: "atlas" }, workflows: [{ id: "plan-build", name: "Plan, build, review" }] },
    members: [{ id: "atlas", displayName: "Atlas", tier: "coordinator" }, { id: "vale", displayName: "Vale", tier: "specialist" }],
  };
  const capitalizeFn = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
  const load = (state: Record<string, unknown>) =>
    run(
      ["state", "SNAPSHOT", "progressMarkup", "errorsMarkup", "capitalize", "workflowStartEntry", "renderWorkflowStartResult"],
      [{ showAllFlight: false, workMember: "", ...state }, SNAP, () => "", () => "", capitalizeFn, () => ({ busy: false, result: null }), () => ""],
      "return { renderInFlight: renderInFlight, renderWorkForm: renderWorkForm, sentCardNote: sentCardNote, ageWords: ageWords, cardAgeSource: cardAgeSource };",
    ) as { renderInFlight: () => string; renderWorkForm: () => string; cardAgeSource: (card: unknown) => number; sentCardNote: (sent: unknown, cards: unknown[], readiness: unknown, nowMs: number) => { text: string; tone: string }; ageWords: (ms: number, now: number) => string };
  const cardsOf = (list: unknown[]) => ({ live: { cards: { ok: true, data: { list } } } });

  const NOW = 1_700_000_000_000;
  const sentBy = (extra: Record<string, unknown> = {}) => ({ id: "c1", member: "vale", at: NOW - 1000, started: true, startError: "", ...extra });
  const onBoard = (status: string) => [{ id: "c1", status }];

  it("a card the host did not start reads as created and not started, with the host's reason", () => {
    const { sentCardNote } = load({});
    expect(sentCardNote(sentBy({ started: false, startError: "owner busy" }), [], null, NOW)).toEqual({ text: "Card created. Not started: owner busy", tone: "bad" });
    expect(sentCardNote(sentBy({ started: false }), [], null, NOW)).toEqual({ text: "Card created. Not started: the host gave no reason", tone: "bad" });
  });

  it("a started card the board does not list yet reads as started on it", () => {
    const { sentCardNote } = load({});
    expect(sentCardNote(sentBy(), [], null, NOW)).toEqual({ text: "Vale started on it.", tone: "ok" });
    expect(sentCardNote(sentBy(), [{ id: "other", status: "running" }], null, NOW)).toEqual({ text: "Vale started on it.", tone: "ok" });
  });

  it("follows the card through running, review and done", () => {
    const { sentCardNote } = load({});
    expect(sentCardNote(sentBy(), onBoard("running"), null, NOW)).toEqual({ text: "Vale is working on it.", tone: "ok" });
    expect(sentCardNote(sentBy(), onBoard("review"), null, NOW)).toEqual({ text: "Vale finished. It is waiting for review.", tone: "ok" });
    expect(sentCardNote(sentBy(), onBoard("done"), null, NOW)).toEqual({ text: "Vale finished it.", tone: "ok" });
  });

  it("a blocked card says its run stopped, and names the missing Docker image when the run check found it missing", () => {
    const { sentCardNote } = load({});
    expect(sentCardNote(sentBy(), onBoard("blocked"), { sandboxed: true, image: "img:1", imagePresent: false }, NOW)).toEqual({
      text: "Vale's run stopped as soon as it started. This gateway runs squad work in the Docker image img:1, and Docker does not have it.",
      tone: "bad",
    });
    const plain = "Vale's run stopped as soon as it started. The gateway's log has the reason.";
    expect(sentCardNote(sentBy(), onBoard("blocked"), null, NOW)).toEqual({ text: plain, tone: "bad" });
    expect(sentCardNote(sentBy(), onBoard("blocked"), { sandboxed: true, image: "img:1", imagePresent: true }, NOW)).toEqual({ text: plain, tone: "bad" });
  });

  it("a card still waiting reads as waiting to start", () => {
    const { sentCardNote } = load({});
    for (const status of ["todo", "ready", "backlog"]) expect(sentCardNote(sentBy(), onBoard(status), null, NOW)).toEqual({ text: "Waiting to start.", tone: "ok" });
  });

  it("says nothing without a sent card or once it is over 10 minutes old", () => {
    const { sentCardNote } = load({});
    expect(sentCardNote(null, [], null, NOW).text).toBe("");
    expect(sentCardNote(sentBy({ at: NOW - 10 * 60_000 }), [], null, NOW).text).toBe("Vale started on it.");
    expect(sentCardNote(sentBy({ at: NOW - 10 * 60_000 - 1 }), [], null, NOW).text).toBe("");
  });

  it("shows the sent card's note in place of the hint, in the hot tone when it went wrong", () => {
    const good = load({ sentCard: { id: "c1", member: "vale", at: Date.now(), started: true, startError: "" } }).renderWorkForm();
    expect(good).toContain('<p class="cmd-note" role="status">Vale started on it.</p>');
    const bad = load({ sentCard: { id: "c1", member: "vale", at: Date.now(), started: false, startError: "owner busy" } }).renderWorkForm();
    expect(bad).toContain('<p class="cmd-note bad" role="status">Card created. Not started: owner busy</p>');
  });

  it("shows who the work goes to when nothing was sent", () => {
    expect(load({ sentCard: null }).renderWorkForm()).toContain('<p class="cmd-note" role="status">Goes to Atlas, who plans and hands out the work.</p>');
    expect(load({ sentCard: null, workMember: "vale" }).renderWorkForm()).toContain('<p class="cmd-note" role="status">Goes straight to Vale.</p>');
  });

  const runsOf = (data: Record<string, unknown>) => ({ ok: true, data, ms: 1 });
  const WARNING = "Work cannot start on this gateway yet. It runs squad work in the Docker image img:1, and Docker does not have it. Build or pull that image, then press Send. docs.openclaw.ai/sandbox";

  it("warns in the hint line when the member the bar sends to has no sandbox image, and keeps Send enabled", () => {
    const html = load({ live: { runs: runsOf({ atlas: { sandboxed: true, image: "img:1", imagePresent: false } }) } }).renderWorkForm();
    expect(html).toContain('<p class="cmd-note bad" role="status">' + WARNING + "</p>");
    expect(html).toContain('<div class="cmd-acts"><button type="button" class="btn ghost sm" data-copy="img:1">Copy image name</button><button type="button" class="btn ghost sm" data-copy="docs.openclaw.ai/sandbox">Copy docs link</button></div>');
    expect(html).toMatch(/data-give-work="1"(?![^>]*disabled)/);
  });

  it("keeps the usual hint when the image is present, unknown, or belongs to a member the bar is not sending to", () => {
    const hint = '<p class="cmd-note" role="status">Goes to Atlas, who plans and hands out the work.</p>';
    expect(load({ live: { runs: runsOf({ atlas: { sandboxed: true, image: "img:1", imagePresent: true } }) } }).renderWorkForm()).toContain(hint);
    expect(load({ live: { runs: runsOf({ atlas: { sandboxed: true, image: "img:1" } }) } }).renderWorkForm()).toContain(hint);
    expect(load({ live: { runs: runsOf({ vale: { sandboxed: true, image: "img:1", imagePresent: false } }) } }).renderWorkForm()).toContain(hint);
    expect(load({ live: { runs: { ok: false, reason: "x" } } }).renderWorkForm()).toContain(hint);
  });

  it("the sent card's note replaces the image warning", () => {
    const html = load({ sentCard: { id: "c1", member: "atlas", at: Date.now(), started: true, startError: "" }, live: { runs: runsOf({ atlas: { sandboxed: true, image: "img:1", imagePresent: false } }) } }).renderWorkForm();
    expect(html).toContain('<p class="cmd-note" role="status">Atlas started on it.</p>');
    expect(html).not.toContain("Work cannot start");
    expect(html).not.toContain("cmd-acts");
  });

  describe("command bar grammar and the baton", () => {
    type Named = { id: string; name: string };
    type Parsed = { kind: string; task: string; pick: Named | null; settled: boolean; matches: Named[] };
    const members: Named[] = [{ id: "crew-atlas", name: "Atlas" }, { id: "crew-brick", name: "Brick" }, { id: "crew-bolt", name: "Bolt" }];
    const workflows: Named[] = [{ id: "web-release", name: "Web release" }];
    const api = run([], [], "return { commandParse: commandParse, commandSuggestMarkup: commandSuggestMarkup, batonHolder: batonHolder, campBatonMarkup: campBatonMarkup };") as {
      commandParse: (text: string, members: Named[], workflows: Named[]) => Parsed;
      commandSuggestMarkup: (cmd: Parsed) => string;
      batonHolder: (entries: Array<{ id: string; activity: { state: string } }>) => string;
      campBatonMarkup: (holder: string, left: number, prev: { id: string; left: number } | null) => string;
    };

    it("reads plain text as a task, @name as a hand-off and /name as a workflow run", () => {
      expect(api.commandParse("fix the nav", members, workflows)).toMatchObject({ kind: "task", task: "fix the nav", pick: null });
      expect(api.commandParse("@brick fix the nav", members, workflows)).toMatchObject({ kind: "member", task: "fix the nav", pick: { id: "crew-brick" }, settled: true });
      expect(api.commandParse("@b", members, workflows)).toMatchObject({ kind: "member", pick: null, settled: false });
      expect(api.commandParse("@b", members, workflows).matches.map((m) => m.id)).toEqual(["crew-brick", "crew-bolt"]);
      expect(api.commandParse("/web-release", members, workflows)).toMatchObject({ kind: "workflow", pick: { id: "web-release" }, settled: true });
      expect(api.commandParse("/nope", members, workflows)).toMatchObject({ kind: "workflow", pick: null, matches: [] });
    });

    it("offers each match as a chip that completes the token, and stops once the token settles", () => {
      const html = api.commandSuggestMarkup(api.commandParse("@b", members, workflows));
      expect(html.match(/data-cmd-fill="/g)).toHaveLength(2);
      expect(html).toContain('data-cmd-fill="@crew-brick "><b>@crew-brick</b><span>Hand it to Brick</span>');
      expect(api.commandSuggestMarkup(api.commandParse("@brick fix", members, workflows))).toBe("");
      expect(api.commandSuggestMarkup(api.commandParse("/x", members, workflows))).toContain("No workflow by that name.");
      expect(api.commandSuggestMarkup(api.commandParse("fix", members, workflows))).toBe("");
    });

    it("sends an @name task to that member and a /name command to the workflow", async () => {
      const sent: unknown[] = [];
      const started: string[] = [];
      const errors: string[][] = [];
      const state: Record<string, unknown> = { sentTimers: [], cardPatches: {} };
      const make = (typed: string) => run(
        ["state", "document", "currentWorkMember", "actionBody", "render", "post", "poll", "SNAPSHOT", "setTimeout", "clearTimeout", "commandMembers", "commandWorkflows", "runWorkflowStart", "setErrors"],
        [state, { querySelector: () => ({ value: typed }) }, () => "crew-atlas", (_kind: string, form: unknown) => { sent.push(form); return { action: "assign", args: {} }; },
          () => undefined, async () => ({ ok: true }), () => undefined, { nonce: "n" }, () => 1, () => undefined, () => members, () => workflows, (id: string) => started.push(id), (lines: string[]) => errors.push(lines)],
        "return giveWork;",
      ) as () => Promise<void>;
      await make("@brick fix the nav")();
      expect(sent[0]).toEqual({ fields: { assignMember: "crew-brick", task: "fix the nav", priority: "normal", notes: "" } });
      expect(state.workMember).toBe("crew-brick");
      await make("/web-release")();
      await make("@missing fix the nav")();
      await make("@b fix the nav")();
      await make("/web-release fix the nav")();
      expect(started).toEqual(["web-release"]);
      expect(sent).toHaveLength(1);
      expect(errors).toEqual([
        ["Choose a member for this task."],
        ["Choose a member for this task."],
        ["Use the workflow command without a task."],
      ]);
    });

    it("requires a member id when display names collide", () => {
      const roster = [{ id: "crew-two--", name: "Sam" }, { id: "crew-two", name: "Sam" }];
      const ambiguous = api.commandParse("@sam review the change", roster, workflows);
      expect(ambiguous.pick).toBeNull();
      expect(api.commandSuggestMarkup(ambiguous)).toContain('data-cmd-fill="@crew-two ">');
      expect(api.commandParse("@crew-two-- review the change", roster, workflows).pick).toEqual(roster[0]);
      expect(api.commandParse("@crew-two review the change", roster, workflows).pick).toEqual(roster[1]);
    });

    it("gives the baton to the member working a card and starts it where it last rested", () => {
      const entries = [{ id: "a", activity: { state: "idle" } }, { id: "b", activity: { state: "review" } }, { id: "c", activity: { state: "running" } }];
      expect(api.batonHolder(entries)).toBe("c");
      expect(api.batonHolder(entries.slice(0, 2))).toBe("b");
      expect(api.batonHolder(entries.slice(0, 1))).toBe("");
      expect(api.campBatonMarkup("c", 72, { id: "b", left: 40 })).toContain('class="camp-baton pass" data-baton="c" data-left="72" style="left:40%"');
      expect(api.campBatonMarkup("c", 72, { id: "c", left: 72 })).toContain('class="camp-baton" data-baton="c" data-left="72" style="left:72%" aria-hidden="true"');
      expect(api.campBatonMarkup("b", 28, { id: "c", left: 72 })).toContain('data-left="28" style="left:72%" data-side="west" aria-hidden="true"');
      expect(api.campBatonMarkup("", -1, null)).toBe("");
    });
  });

  describe("giveWork", () => {
    function sendWith(state: Record<string, unknown>, answer: unknown) {
      const timers: Array<{ fn: unknown; ms: number }> = [];
      const cleared: unknown[] = [];
      const polls: number[] = [];
      const renders: Array<unknown> = [];
      const post = async () => answer;
      state.cardPatches = {};
      const source = "return giveWork;";
      const give = run(
        ["commandMembers", "commandWorkflows", "state", "document", "currentWorkMember", "actionBody", "render", "post", "poll", "SNAPSHOT", "setTimeout", "clearTimeout"],
        [() => [], () => [], state, { querySelector: () => ({ value: "write it" }) }, () => "vale", () => ({ action: "assign", args: {} }), () => renders.push(state.sentCard ?? null), post, () => polls.push(1), { nonce: "n" },
          (fn: unknown, ms: number) => { timers.push({ fn, ms }); return timers.length; }, (id: unknown) => cleared.push(id)],
        source,
      ) as () => Promise<void>;
      return { give, timers, cleared, polls, renders };
    }

    it("remembers the created card, reads the board at once and again after 3 s and 10 s", async () => {
      const state: Record<string, unknown> = { workBusy: false, sentCard: null, sentTimers: [] };
      const t = sendWith(state, { ok: true, cardId: "c9", started: false, startError: "owner busy" });
      const before = Date.now();
      await t.give();
      expect(state.sentCard).toMatchObject({ id: "c9", member: "vale", started: false, startError: "owner busy" });
      expect((state.sentCard as { at: number }).at).toBeGreaterThanOrEqual(before);
      expect(t.polls).toHaveLength(1);
      expect(t.timers.map((x) => x.ms)).toEqual([3000, 10000]);
      expect(state.workJustSent).toBe(true);
    });

    it("a new Send clears the previous note and its pending reads", async () => {
      const state: Record<string, unknown> = { workBusy: false, sentCard: { id: "old", member: "vale", at: 1, started: true, startError: "" }, sentTimers: [11, 12] };
      const t = sendWith(state, { ok: false });
      await t.give();
      expect(state.sentCard).toBeNull();
      expect(t.cleared).toEqual([11, 12]);
      expect(state.sentTimers).toEqual([]);
    });

    it("an answer with no card id leaves no note", async () => {
      const state: Record<string, unknown> = { workBusy: false, sentCard: null, sentTimers: [] };
      await sendWith(state, { ok: true, started: true }).give();
      expect(state.sentCard).toBeNull();
    });
  });

  it("puts one face chip per first-class member in the command bar, the coordinator pressed, and no member select", () => {
    const html = load({ live: null }).renderWorkForm();
    expect(html).toContain('<section class="cmd" aria-label="Give work">');
    expect(html).toContain('placeholder="What should the squad do?  Try @name or /workflow"');
    expect(html).toContain('<div class="cmd-suggest" data-cmd-suggest="1" hidden></div></section>');
    expect(html.match(/data-work-pick="/g)).toHaveLength(2);
    expect(html).toContain('data-work-pick="atlas" aria-pressed="true"');
    expect(html).toContain('data-work-pick="vale" aria-pressed="false"');
    expect(html).not.toContain('data-work="member"');
    expect(html).not.toContain("<select");
    expect(html).toContain(">Send</button>");
    expect(load({ workBusy: true }).renderWorkForm()).toContain("Sending…");
  });

  it("presses the picked member and keeps the coordinator pressed when the pick is gone", () => {
    expect(load({ workMember: "vale" }).renderWorkForm()).toContain('data-work-pick="vale" aria-pressed="true"');
    expect(load({ workMember: "gone" }).renderWorkForm()).toContain('data-work-pick="atlas" aria-pressed="true"');
  });

  it("offers one Run chip per workflow through the same attribute the board's Start workflow button uses", () => {
    const html = load({}).renderWorkForm();
    expect(html).toContain('<button type="button" class="chip run" data-workflow-start="plan-build">Run: Plan, build, review</button>');
  });

  it("lists open cards as rows with the assignee's name and a link to the board; done cards stay out", () => {
    const html = load(cardsOf([
      { id: "c1", title: "Plan it", status: "running", agentId: "vale", createdAt: Date.now() - 6 * 60000 },
      { id: "c2", title: "Old", status: "done", agentId: "atlas" },
    ])).renderInFlight();
    expect(html).toContain('<a class="link" href="#cabinet">See the board</a>');
    expect(html).toContain('data-card="c1"');
    expect(html).toContain("Plan it");
    expect(html).toContain("· Vale");
    expect(html).toContain("Running");
    expect(html).toContain('<span class="age">6 min</span>');
    expect(html).not.toContain("Old");
  });

  it("puts a small Start button beside a todo row, outside the row's own button, and none on a running one", () => {
    const html = load(cardsOf([
      { id: "c1", title: "Plan it", status: "todo", agentId: "vale" },
      { id: "c2", title: "Build it", status: "running", agentId: "atlas" },
    ])).renderInFlight();
    expect(html).toContain('</button><button type="button" class="btn ghost sm" data-card-start="c1">Start</button><button type="button" class="btn ghost c-cancel sm" data-card-cancel="c1">Cancel</button></div>');
    expect(html).toContain("To do");
    expect(html).not.toContain('data-card-start="c2"');
    expect(html).not.toContain('class="btn" data-card-start');
    expect(html).not.toContain("Dispatch board");
  });

  it("leaves review and blocked cards to the queue: Right now lists only what is running or waiting to start", () => {
    const html = load(cardsOf([
      { id: "r1", title: "Check it", status: "review", agentId: "vale" },
      { id: "b1", title: "Fix it", status: "blocked", agentId: "vale" },
      { id: "n1", title: "Build it", status: "running", agentId: "atlas" },
    ])).renderInFlight();
    expect(html.match(/class="frow"/g)).toHaveLength(1);
    expect(html).toContain('data-card="n1"');
    expect(html).not.toContain('data-card="r1"');
    expect(html).not.toContain('data-card="b1"');
    expect(html).not.toContain("data-card-retry");
    expect(load(cardsOf([{ id: "r1", title: "Check it", status: "review", agentId: "vale" }, { id: "b1", title: "Fix it", status: "blocked", agentId: "vale" }])).renderInFlight()).toBe("");
  });

  it("caps Right now at six rows until Show all is on", () => {
    const list = Array.from({ length: 8 }, (_, n) => ({ id: "c" + n, title: "Card " + n, status: "todo", agentId: "vale" }));
    const collapsed = load(cardsOf(list)).renderInFlight();
    expect(collapsed.match(/class="frow"/g)).toHaveLength(6);
    expect(collapsed).toContain("Show all 8");
    const open = load({ ...cardsOf(list), showAllFlight: true }).renderInFlight();
    expect(open.match(/class="frow"/g)).toHaveLength(8);
    expect(open).toContain("Show fewer");
  });

  it("says nothing when the board has no open card", () => {
    expect(load(cardsOf([])).renderInFlight()).toBe("");
    expect(load(cardsOf([{ id: "c1", title: "Old", status: "done" }])).renderInFlight()).toBe("");
  });

  const ageOf = (html: string, id: string) => new RegExp('data-card="' + id + '"[\\s\\S]*?class="age">([^<]*)<').exec(html)![1];
  const DAY = 86_400_000;

  it("counts a running card's age from when it started, not from when it was created", () => {
    const now = Date.now();
    const html = load(cardsOf([{ id: "r", title: "Run", status: "running", agentId: "atlas", createdAt: now - DAY, startedAt: now - 6 * 60_000, updatedAt: now - 60_000 }])).renderInFlight();
    expect(ageOf(html, "r")).toBe("6 min");
  });

  it("counts a review or blocked card's age from its last update", () => {
    const now = Date.now();
    const { cardAgeSource, ageWords } = load({});
    expect(ageWords(cardAgeSource({ id: "v", status: "review", createdAt: now - 3 * DAY, startedAt: now - 2 * DAY, updatedAt: now - 23 * 3_600_000 }), now)).toBe("23 h");
    expect(ageWords(cardAgeSource({ id: "b", status: "blocked", createdAt: now - 3 * DAY, startedAt: now - 2 * DAY, updatedAt: now - 22 * 3_600_000 }), now)).toBe("22 h");
  });

  it("counts a waiting card's age from its creation", () => {
    const now = Date.now();
    const html = load(cardsOf([
      { id: "t", title: "Todo", status: "todo", agentId: "vale", createdAt: now - 4 * 3_600_000, updatedAt: now - 60_000 },
      { id: "q", title: "Ready", status: "ready", agentId: "vale", createdAt: now - 5 * 3_600_000, updatedAt: now - 60_000 },
    ])).renderInFlight();
    expect(ageOf(html, "t")).toBe("4 h");
    expect(ageOf(html, "q")).toBe("5 h");
  });

  it("words a card's age as now, minutes, hours or days", () => {
    const { ageWords } = load({});
    const now = 10_000_000_000;
    expect(ageWords(now - 20_000, now)).toBe("now");
    expect(ageWords(now - 6 * 60_000, now)).toBe("6 min");
    expect(ageWords(now - 2 * 3_600_000, now)).toBe("2 h");
    expect(ageWords(now - 3 * 86_400_000, now)).toBe("3 d");
  });
});

describe("top bar freshness line", () => {
  const updatedLine = run([], [], "return updatedLine;") as (at: number) => string;

  it("reads in sentence case with spaced units", () => {
    expect(updatedLine(Date.now() - 18_000)).toBe("Updated 18 s ago");
    expect(updatedLine(Date.now() - 5 * 60_000)).toBe("Updated 5 min ago");
    expect(updatedLine(Date.now() - 3 * 3_600_000)).toBe("Updated 3 h ago");
  });
});

describe("squadSentence", () => {
  const sentence = run([], [], "return squadSentence;") as (live: unknown, members: unknown[]) => string;
  const members = [{ id: "atlas", name: "Atlas" }, { id: "vale", name: "Vale" }, { id: "juno", name: "Juno" }];
  const live = (list: unknown[]) => ({ cards: { ok: true, data: { list } } });
  const card = (id: string, agentId: string, status: string, title = "Task " + id) => ({ id, agentId, status, title });

  it("says everyone is at camp when there are no cards", () => {
    expect(sentence(null, members)).toBe("Everyone is at camp. Give them something to do.");
    expect(sentence(live([]), members)).toBe("Everyone is at camp. Give them something to do.");
  });

  it("names who is on what, coordinator first, and ends with the done count", () => {
    expect(sentence(live([card("1", "vale", "running", "Build"), card("2", "atlas", "running", "Plan"), card("3", "juno", "done")]), members)).toBe(
      "Atlas is on “Plan”. Vale is on “Build”. 1 of 3 cards done.",
    );
  });

  it("names two runners at most, then counts what waits on you", () => {
    const list = [card("1", "atlas", "running"), card("2", "vale", "running"), card("3", "juno", "running"), card("4", "juno", "review")];
    expect(sentence(live(list), members)).toBe("Atlas is on “Task 1”. Vale is on “Task 2”. 1 card waits on you. 0 of 4 cards done.");
  });

  it("counts review and blocked cards as waiting on you, and says so when nothing else runs", () => {
    expect(sentence(live([card("1", "atlas", "running"), card("2", "vale", "review"), card("3", "juno", "blocked")]), members)).toBe(
      "Atlas is on “Task 1”. 2 cards wait on you. 0 of 3 cards done.",
    );
    expect(sentence(live([card("1", "juno", "blocked")]), members)).toBe("Nothing is running. 1 card waits on you. 0 of 1 cards done.");
  });

  it("counts waiting cards when nobody is running, in review or blocked", () => {
    expect(sentence(live([card("1", "vale", "todo"), card("2", "atlas", "ready"), card("3", "juno", "done")]), members)).toBe("2 waiting to start. 1 of 3 cards done.");
  });

  it("cuts a title longer than 40 characters at 39 plus an ellipsis", () => {
    const long = "x".repeat(41);
    expect(sentence(live([card("1", "atlas", "running", long)]), members)).toContain("“" + "x".repeat(39) + "…”");
    expect(sentence(live([card("1", "atlas", "running", "y".repeat(40))]), members)).toContain("“" + "y".repeat(40) + "”");
  });
});

describe("card optimistic patches, discarding flags, and review-discard revisions", () => {
  it("preserves server updatedAt on optimistic patches and hides conflicting actions while discarding", async () => {
    const card = { id: "c1", title: "Build", status: "todo", agentId: "vale", updatedAt: 42 };
    const st: Record<string, any> = {
      liveRequest: 1, cardPatches: {}, cardStartBusy: {}, cardCancelBusy: {}, discardBusy: {},
      cardDetail: { id: "c1", card: { ...card } }, cardView: "c1",
      live: { at: 10, cards: { ok: true, data: { list: [card] } }, reviews: [] },
    };
    const api = run(["state", "SNAPSHOT", "post", "render", "poll"], [
      st, { nonce: "n1", members: [{ id: "vale", displayName: "Vale" }] },
      async () => ({ ok: true, cardId: "c1" }), () => {}, async () => {},
    ], "return { startCard, cardRevisionOf, cardDrawerButtons, reviewQueueMarkup, renderInFlight };") as {
      startCard: (id: string) => Promise<void>;
      cardRevisionOf: (c: Record<string, unknown>) => number | undefined;
      cardDrawerButtons: (c: Record<string, unknown>) => string;
      reviewQueueMarkup: () => string;
      renderInFlight: () => string;
    };
    await api.startCard("c1");
    expect(card.updatedAt).toBe(42);
    expect((card as Record<string, unknown>).optimistic).toBe(true);
    expect(typeof (card as Record<string, unknown>).patchedAt).toBe("number");
    expect(api.cardRevisionOf(card)).toBeUndefined();
    expect(api.cardRevisionOf(st.cardDetail.card)).toBeUndefined();
    expect(api.cardDrawerButtons(card)).not.toContain("data-card-revision");

    st.live.reviews = [{ cardId: "c1", member: "vale", project: "site", branch: "b1", files: 1, comments: [], state: "discarding" }];
    for (const status of ["todo", "blocked", "review"]) {
      const html = api.cardDrawerButtons({ id: "c1", status, updatedAt: 99 });
      expect(html).toContain('data-review-discard="c1" data-card-revision="99"');
      expect(html).not.toMatch(/data-card-(start|retry|approve)|data-return-open/);
    }
    st.live.cards.data.list = [{ id: "c1", title: "Live", status: "todo", updatedAt: 99 }];
    expect(api.renderInFlight()).toContain('data-review-discard="c1" data-card-revision="99"');
    expect(api.renderInFlight()).not.toContain("data-card-start");
    expect(api.reviewQueueMarkup()).toContain('data-review-discard="c1" data-card-revision="99"');
    const optimistic = { id: "c1", status: "todo", updatedAt: 99, optimistic: true };
    st.live.cards.data.list = [optimistic];
    expect(api.cardDrawerButtons(optimistic)).toContain('data-review-discard="c1" disabled>Retry discard</button>');
    expect(api.reviewQueueMarkup()).toContain('data-review-discard="c1" disabled>Retry discard</button>');
    st.live.cards.data.list = [];
    expect(api.reviewQueueMarkup()).toContain('data-review-discard="c1">Retry discard</button>');
    expect(api.reviewQueueMarkup()).not.toContain("data-card-revision");
  });
});
