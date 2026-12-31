import { describe, expect, it, vi } from "vitest";

import { fitRow as tsFitRow, maxRowChars as tsMaxRowChars } from "../../../src/control-ui/graph/graph-layout.js";
import { deriveDomain as tsDeriveDomain } from "../../../src/host/member/host-member-derive.js";
import { cardDetail } from "../../../src/control-ui/register/card-detail.js";
import { laneLine } from "../../../src/squad/squad-workflow.js";
import { loadTab, tabFnPlainJobs as makeFn } from "../../helpers/tab-script.js";

describe("BOARD kanban", () => {
  const body = "return { kanbanModel: kanbanModel, kanbanCardMarkup: kanbanCardMarkup, renderCardDrawer: renderCardDrawer, cardStory: cardStory };";
  const statuses = ["triage", "backlog", "todo", "scheduled", "ready", "running", "review", "blocked", "done"];
  type Card = { id: string; title: string; status: string; agentId?: string; updatedAt: number; stranded: boolean; sessionKey?: string };
  const load = (state: unknown) =>
    makeFn("state", "SNAPSHOT", "KANBAN_STATUSES", "KANBAN_DONE_SHOWN", "faceMarkup", "parent", body)(state, { members: [{ id: "vale", displayName: "Vale" }] }, statuses, 10, (m: { id: string }) => "F:" + m.id, {}) as {
      kanbanModel: (list: Card[]) => Array<{ status: string; total: number; cards: Card[] }>;
      kanbanCardMarkup: (c: Card) => string;
      renderCardDrawer: () => string;
      cardStory: (c: Record<string, unknown>, nowMs: number) => string;
    };
  const card = (id: string, status: string, over: Partial<Card> = {}): Card => ({ id, title: "T " + id, status, agentId: "vale", updatedAt: Date.now(), stranded: false, ...over });

  it("puts every card in its status column, in Workboard order, and a new status at the end", () => {
    const cols = load({}).kanbanModel([card("a", "running"), card("b", "ready"), card("c", "running"), card("d", "shelved")]);
    expect(cols.map((c) => c.status)).toEqual(["triage", "backlog", "todo", "scheduled", "ready", "running", "review", "blocked", "done", "shelved"]);
    expect(cols.find((c) => c.status === "running")!.cards.map((c) => c.id)).toEqual(["a", "c"]);
    expect(cols.find((c) => c.status === "shelved")!.total).toBe(1);
  });

  it("shows only the 10 newest done cards but counts them all", () => {
    const done = Array.from({ length: 14 }, (_, i) => card("d" + i, "done"));
    const col = load({}).kanbanModel(done).find((c) => c.status === "done")!;
    expect(col.total).toBe(14);
    expect(col.cards).toHaveLength(10);
  });

  it("a card is a button carrying its id, and says when it was never claimed", () => {
    const html = load({}).kanbanCardMarkup(card("c1", "ready", { stranded: true }));
    expect(html).toContain('<button type="button" class="kcard stranded" data-card="c1">');
    expect(html).toContain("not claimed");
    expect(html).toContain('<span class="kface">F:vale</span>');
    expect(html).toMatch(/<span class="kmeta">Vale · now · ⚠ not claimed<\/span>/);
  });

  it("the drawer offers Open run session only when the card has a session", () => {
    const withSession = load({ cardDetail: { id: "c1", card: { ...card("c1", "review"), priority: "high", attempts: 2, events: [], sessionKey: "agent:vale:x" } } }).renderCardDrawer();
    expect(withSession).toContain("data-card-session");
    expect(withSession).toContain("T c1");
    const without = load({ cardDetail: { id: "c1", card: { ...card("c1", "ready"), priority: "normal", attempts: 0, events: [] } } }).renderCardDrawer();
    expect(without).not.toContain("data-card-session");
    expect(without).not.toContain("No run session yet.");
    expect(load({ cardDetail: { id: "c1", error: "card c1 is not on board dev" } }).renderCardDrawer()).toContain("Could not load the card: card c1 is not on board dev");
  });

  it("the drawer offers Start for a todo, backlog or ready card and not for a running one", () => {
    for (const status of ["todo", "backlog", "ready"]) {
      const html = load({ cardDetail: { id: "c1", card: { ...card("c1", status), priority: "normal", attempts: 0, events: [] } } }).renderCardDrawer();
      expect(html).toContain('data-card-start="c1"');
    }
    const running = load({ cardDetail: { id: "c1", card: { ...card("c1", "running"), priority: "normal", attempts: 0, events: [] } } }).renderCardDrawer();
    expect(running).not.toContain("data-card-start");
  });
});

describe("card drawer: the story, the answer and the buttons", () => {
  const NOW = 1_700_000_000_000;
  const MIN = 60_000;
  const body =
    "return { cardStory: cardStory, cardEventWords: cardEventWords, renderCardDrawer: renderCardDrawer };";
  type Api = { cardStory: (c: Record<string, unknown>, now: number) => string; renderCardDrawer: () => string };
  const load = (state: unknown) => makeFn("state", "SNAPSHOT", "parent", body)(state, { members: [{ id: "vale", displayName: "Vale" }], ephemerals: [{ id: "scout", purpose: "Reads the repo" }] }, {}) as Api;
  const detail = (status: string, over: Record<string, unknown> = {}) => ({ id: "c1", title: "Write the brief", status, agentId: "vale", priority: "normal", attempts: 1, events: [], updatedAt: Date.now() - 6 * MIN, ...over });
  const drawer = (status: string, over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => load({ cardDetail: { id: "c1", card: detail(status, over) }, ...extra }).renderCardDrawer();

  it("cardStory says where the card stands in one sentence for each status", () => {
    const { cardStory } = load({});
    expect(cardStory({ status: "running", agentId: "vale", startedAt: NOW - 3 * MIN, updatedAt: NOW - MIN }, NOW)).toBe("Vale is working on it. Started 3 min ago.");
    expect(cardStory({ status: "running", agentId: "vale", updatedAt: NOW - 2 * 3_600_000 }, NOW)).toBe("Vale is working on it. Started 2 h ago.");
    expect(cardStory({ status: "review", agentId: "vale", updatedAt: NOW - 6 * MIN }, NOW)).toBe("Vale finished 6 min ago. It is waiting for your review.");
    expect(cardStory({ status: "done", updatedAt: NOW - 3 * 86_400_000 }, NOW)).toBe("Done 3 d ago.");
    expect(cardStory({ status: "blocked", agentId: "vale", updatedAt: NOW - 50 * MIN, attempts: 1 }, NOW)).toBe("Vale's run stopped 50 min ago.");
    expect(cardStory({ status: "blocked", agentId: "vale", updatedAt: NOW - 50 * MIN, attempts: 3 }, NOW)).toBe("Vale's run stopped 50 min ago. Tried 3 times.");
    for (const status of ["todo", "ready", "backlog"]) expect(cardStory({ status, createdAt: NOW - 4 * 3_600_000, updatedAt: NOW - MIN }, NOW)).toBe("Waiting to start. Given 4 h ago.");
    expect(cardStory({ status: "review", updatedAt: NOW - 6 * MIN }, NOW)).toContain("Nobody finished");
  });

  it("opens on the card's title and story from the board while its detail loads", () => {
    const live = { cards: { ok: true, data: { list: [{ id: "c1", title: "Write the brief", status: "review", agentId: "vale", updatedAt: Date.now() - 6 * MIN }] } } };
    const open = (id: string) =>
      (makeFn("state", "SNAPSHOT", body)({ cardDetail: { id, loading: true }, live, progress: {} }, { members: [{ id: "vale", displayName: "Vale" }] }) as Api).renderCardDrawer();
    expect(open("c1")).toContain("<h2>Write the brief</h2>");
    expect(open("c1")).toContain("Vale finished 6 min ago. It is waiting for your review.");
    expect(open("c1")).toContain("Loading the rest");
    expect(open("c1")).toContain('<span class="cpill gold"><i></i>Review</span>');
    expect(open("c9")).toContain("<h2>Card</h2>");
    expect(open("c9")).toContain("Loading the card");
  });

  it("titles the drawer with the card and tells the story under it", () => {
    const html = drawer("review");
    expect(html).toContain("<h2>Write the brief</h2>");
    expect(html).not.toContain("<h2>Card</h2>");
    expect(html).toContain("Vale finished 6 min ago. It is waiting for your review.");
  });

  it("shows What <Name> said only when the card carries an answer, as formatted text with its markup escaped", () => {
    const withAnswer = drawer("review", { answer: "Two typos <fixed>.\n\n- intro\n- **outro**" });
    expect(withAnswer).toContain('<div class="lbl">What Vale said</div><div class="canswer cprose"><p>Two typos &lt;fixed&gt;.</p><ul><li>intro</li><li><strong>outro</strong></li></ul></div>');
    expect(drawer("blocked", { answer: "Stopped." })).toContain('<div class="canswer hot cprose"><p>Stopped.</p></div>');
    expect(drawer("done", { answer: "Shipped." })).toContain('<div class="canswer lime cprose"><p>Shipped.</p></div>');
    expect(drawer("review")).not.toContain("What Vale said");
  });

  it("heads the drawer with the status in the board's words, a priority other than normal and the try count past the first", () => {
    expect(drawer("review")).toContain('<div class="ctop"><span class="cpill gold"><i></i>Review</span></div>');
    expect(drawer("running", { priority: "high", attempts: 3 })).toContain('<div class="ctop"><span class="cpill cyan"><i></i>Doing</span><span class="cchip">High priority</span><span class="cchip">Try 3</span></div>');
    expect(drawer("todo", { awaitingApproval: true })).toContain('<span class="cpill gold"><i></i>Waiting for approval</span>');
    expect(drawer("shelved")).toContain('<span class="cpill dim"><i></i>Shelved</span>');
  });

  it("names who has the card beside their face, and says Unassigned for a card nobody has", () => {
    const html = drawer("review");
    expect(html).toContain('<span class="cwho"><b>Vale</b><span class="cstory">Vale finished 6 min ago. It is waiting for your review.</span></span></div>');
    expect(html).not.toContain('<span class="cface"></span>');
    expect(drawer("todo", { agentId: undefined })).toContain('<div class="cowner"><span class="cface"></span><span class="cwho"><b>Unassigned</b>');
  });

  it("lays the card's brief out as its words, then what the step spawns, reads, writes and checks, and never shows the raw notes", () => {
    const brief = { text: "Draft the **plan**.\n\n1. Read the spec\n2. List the risks", profile: "scout", inputs: ["docs/spec.md", "src/a.ts"], outputs: ["docs/plan.md"], check: "The plan names every <risk>." };
    const html = drawer("todo", { notes: laneLine("scout") + "\nDraft the **plan**.\nInputs: docs/spec.md, src/a.ts\nOutputs: docs/plan.md\nVerify: The plan names every <risk>.", brief });
    expect(html).toContain('<section class="csec"><div class="lbl">Brief</div><div class="cbrief cprose"><p>Draft the <strong>plan</strong>.</p><ol><li>Read the spec</li><li>List the risks</li></ol></div><dl class="cspec">');
    expect(html).toContain('<div><dt>Profile</dt><dd><span class="cchip eph">scout</span><small>Reads the repo</small></dd></div>');
    expect(html).toContain('<div><dt>Reads</dt><dd><code class="cfile">docs/spec.md</code><code class="cfile">src/a.ts</code></dd></div>');
    expect(html).toContain('<div><dt>Writes</dt><dd><code class="cfile">docs/plan.md</code></dd></div>');
    expect(html).toContain('<div><dt>Check</dt><dd class="ccheck">The plan names every &lt;risk&gt;.</dd></div>');
    expect(html).not.toMatch(/Lane: the lane|Inputs: |Outputs: |Verify: /);
  });

  it("shows a brief of words alone without the rows, a profile the squad no longer lists as spawned for this card, and no Brief for a card without one", () => {
    const words = drawer("todo", { brief: { text: "Fix the typo." } });
    expect(words).toContain('<div class="lbl">Brief</div><div class="cbrief cprose"><p>Fix the typo.</p></div></section>');
    expect(words).not.toContain("cspec");
    expect(words).not.toContain("cbrief-more");
    const url = "https://example.com/foo/bar";
    const emphasis = drawer("todo", { brief: { text: "**" + url + "**, *See " + url + "*, and " + url + "*." } });
    expect(emphasis).toContain("<strong>" + url + "</strong>, <em>See " + url + "</em>, and " + url + "*.");
    expect(drawer("todo", { brief: { text: "", profile: "ghost" } })).toContain('<span class="cchip eph">ghost</span><small>Spawned for this card</small>');
    expect(drawer("todo")).not.toContain(">Brief<");
    expect(drawer("todo", { brief: { text: "" } })).not.toContain(">Brief<");
  });

  it("renders JSON briefs as structured key-value rows and arrays without raw JSON dumps, with HTML escaped", () => {
    const raw = JSON.stringify({
      shiftId: "shift-01",
      tags: ["<pipeline>", "urgent"],
      doneWhen: "workboard_complete with /srv/projects/publishing/shared/reports/.tmp/record.md",
      owner: "editor",
      extraNote: "Verify sweep",
    });
    const html = drawer("blocked", { brief: { text: raw } });
    expect(html).toContain('<dl class="cbrief-kv">');
    expect(html).toContain("<dt>Shift id</dt>");
    expect(html).toContain('<span class="cchip">&lt;pipeline&gt;</span>');
    expect(html).toContain("<code>workboard_complete</code>");
    expect(html).toContain('<code class="cpath" title="/srv/projects/publishing/shared/reports/.tmp/record.md">…/.tmp/record.md</code>');
    expect(html).toContain('<details class="cbrief-more"><summary>Show full brief (2 more fields)</summary>');
    expect(html).not.toContain('{"shiftId"');
  });

  it("splits dense labeled plain-text briefs into scannable rows, keeps 2-clause semicolon sentences intact, and folds overflow", () => {
    const dense =
      "Shift id: shift-01. Reads .tmp/pipeline/shift-01/submitted.md and run card abcdef12. " +
      "Next shift id: shift-02, created only under record.md conditions. " +
      "Done when: workboard_complete with the shift table, workspace-lock verify, and HANDOFF.md updated. " +
      "Full rules: /srv/projects/publishing/shared/reports/.tmp/pipeline/record.md. " +
      "Inspect the cover and verify exported images for chapters that changed during the final review; unchanged chapters keep the previous view_image check. " +
      "Last export pass; report stats; HANDOFF.md backup. " +
      "Next shift only after three chapters have been released.";
    const html = drawer("blocked", { brief: { text: dense } });
    expect(html).toContain('<dl class="cbrief-kv">');
    expect(html).toContain("<dt>Shift id</dt>");
    expect(html).toContain("<dt>Next shift id</dt>");
    expect(html).toContain("<dt>Done when</dt>");
    expect(html).toContain('<code class="cpath">.tmp/pipeline/shift-01/submitted.md</code>');
    expect(html).toContain("<code>workboard_complete</code>");
    expect(html).toContain('<code class="cpath" title="/srv/projects/publishing/shared/reports/.tmp/pipeline/record.md">…/pipeline/record.md</code>');
    expect(html).toContain('<details class="cbrief-more"><summary>Show full brief</summary>');
    expect(html).toContain("<li>Inspect the cover and verify exported images for chapters that changed during the final review; unchanged chapters keep the previous <code>view_image</code> check.</li>");
    expect(html).toContain("<li>Last export pass</li><li>report stats</li><li><code class=\"cpath\">HANDOFF.md</code> backup.</li>");
    expect(html).toContain("<li>Next shift only after three chapters have been released.</li>");
  });

  it("Send back opens a note for the member in place of its button, keeps what was typed, and locks while it sends", () => {
    const open = drawer("review", {}, { returnFor: "c1", returnNote: "Tighten <the> intro" });
    expect(open).not.toContain("data-return-open");
    expect(open).not.toContain("data-card-approve");
    expect(open).toContain('<label class="lbl" for="creturn-note">What should Vale change?</label>');
    expect(open).toContain('data-return-note="c1" rows="3" maxlength="400">Tighten &lt;the&gt; intro</textarea>');
    expect(open).toContain('data-return-send="c1">Send back</button>');
    expect(open).toContain("Vale gets your note on the card and starts it again.");
    const busy = drawer("review", {}, { returnFor: "c1", returnNote: "x", returnBusy: true });
    expect(busy).toContain('data-return-send="c1" disabled>Sending…</button>');
    expect(drawer("review", {}, { returnFor: "other" })).not.toContain("creturn");
    expect(drawer("running", {}, { returnFor: "c1" })).not.toContain("creturn");
  });

  it("offers one row of buttons per status", () => {
    const rev = detail("review").updatedAt;
    const review = drawer("review", { sessionKey: "agent:vale:x", updatedAt: rev });
    expect(review).toContain(`<button type="button" class="btn" data-card-approve="c1">Approve</button><button type="button" class="btn ghost" data-return-open="c1">Send back</button><button type="button" class="btn ghost c-cancel" data-card-cancel="c1" data-card-revision="${rev}">Cancel</button><button type="button" class="btn ghost" data-card-session="1">Open run session</button>`);
    const blocked = drawer("blocked", { sessionKey: "agent:vale:x", updatedAt: rev });
    expect(blocked).toContain(`<button type="button" class="btn" data-card-retry="c1">Try again</button><button type="button" class="btn ghost c-cancel" data-card-cancel="c1" data-card-revision="${rev}">Cancel</button><button type="button" class="btn ghost" data-card-session="1">Open run session</button>`);
    for (const status of ["todo", "ready", "backlog"]) {
      const waiting = drawer(status, { sessionKey: "agent:vale:x", updatedAt: rev });
      expect(waiting).toContain('data-card-start="c1"');
      expect(waiting).toContain(`data-card-cancel="c1" data-card-revision="${rev}"`);
      expect(waiting).not.toContain("data-card-approve");
    }
    for (const status of ["scheduled", "triage"]) {
      const queued = drawer(status, { sessionKey: "agent:vale:x", updatedAt: rev });
      expect(queued).toContain(`data-card-cancel="c1" data-card-revision="${rev}"`);
      expect(queued).toContain('data-card-session="1"');
    }
    const held = drawer("todo", { awaitingApproval: true, updatedAt: rev }, { live: { reviews: [{ cardId: "c1", state: "open" }] } });
    expect(held).not.toContain("data-card-start");
    expect(held).not.toContain("data-review-discard");
    expect(held).toContain(`data-card-cancel="c1" data-card-revision="${rev}"`);
    const branched = drawer("todo", { updatedAt: rev }, { live: { reviews: [{ cardId: "c1", state: "open" }] } });
    expect(branched).toContain(`data-review-discard="c1" data-card-revision="${rev}">Discard branch</button>`);
    expect(branched).not.toContain("data-card-cancel");
    const running = drawer("running", { sessionKey: "agent:vale:x", updatedAt: rev });
    expect(running).toContain("Open run session");
    expect(running).toContain(`data-card-cancel="c1" data-archive-running title="Remove from the board. The run may continue." data-card-revision="${rev}">Archive</button>`);
    expect(running).not.toMatch(/data-card-(start|approve|retry)/);
    expect(drawer("done")).toContain("Save as skill for Vale");
    expect(drawer("done")).not.toContain("data-card-cancel");
    expect(drawer("done", { sessionKey: "agent:vale:x" })).toContain('data-card-session="1"');
    expect(drawer("done", { sessionKey: "agent:vale:x" })).toContain("Open run session");
    expect(drawer("review")).not.toContain("data-card-session");
    expect(drawer("review")).not.toContain(">Close<");
  });

  it("links a standalone finished card to its run while embedded cards use the host bridge", () => {
    const card = detail("done", { sessionKey: "agent:vale:workboard:c1", sessionPath: "/console/chat/vale/workboard/c1" });
    const tab = loadTab({
      state: { cardDetail: { id: card.id, card } },
      SNAPSHOT: { members: [{ id: "vale", displayName: "Vale" }], ephemerals: [] },
    });
    const drawer = tab.document.createElement("div");
    drawer.innerHTML = tab.renderCardDrawer();
    expect(drawer.querySelector("a.btn")?.getAttribute("href")).toBe(card.sessionPath);

    const postMessage = vi.fn();
    tab.parent = { postMessage };
    drawer.innerHTML = tab.renderCardDrawer();
    const button = drawer.querySelector("button[data-card-session]");
    expect(button).not.toBeNull();
    tab.onPanelClick({ target: button });
    expect(postMessage).toHaveBeenCalledWith({ type: "openclaw-plugin-session-open", sessionKey: card.sessionKey, agentId: card.agentId }, "*");
  });

  it("shows the Workboard result when the session answer is unavailable", () => {
    const html = drawer("review", { summary: "Brief saved to **docs**.", answerUnavailable: true });
    expect(html).toContain("Workboard result");
    expect(html).toContain("Brief saved to <strong>docs</strong>.");
  });

  it("disables the button while its request runs", () => {
    expect(drawer("review", {}, { cardApproveBusy: { c1: true } })).toContain('data-card-approve="c1" disabled>Approving…</button>');
    expect(drawer("blocked", {}, { cardRetryBusy: { c1: true } })).toContain('data-card-retry="c1" disabled>Starting…</button>');
    expect(drawer("todo", { updatedAt: 9 }, { cardCancelBusy: { c1: true } })).toContain('data-card-cancel="c1" data-card-revision="9" disabled>Cancelling…</button>');
  });

  it("Cancel posts card-cancel, removes the card from state.live, closes the drawer, and polls", async () => {
    const calls: unknown[] = [];
    const cleared: number[] = [];
    let polls = 0;
    let closedTo = "";
    const tab = loadTab({
      SNAPSHOT: { nonce: "n1", members: [{ id: "vale", displayName: "Vale" }], ephemerals: [] },
      state: { cardView: "c1", view: "#cabinet", cardCancelBusy: {}, sentCard: { id: "c1" }, sentTimers: [31, 32], live: { cards: { ok: true, data: { list: [{ id: "c1", status: "todo" }, { id: "c2", status: "todo" }] } } } },
      clearTimeout: (id: number) => cleared.push(id),
      post: async (...args: unknown[]) => { calls.push(args); return { ok: true, cardId: "c1", archived: true }; },
      render: () => {},
      toast: () => {},
      go: (v: string) => { closedTo = v; },
      poll: async () => { polls += 1; },
    });
    await tab.cancelCard("c1");
    expect(calls).toEqual([["/plugins/clawsquads/panel/action", { nonce: "n1", action: "card-cancel", args: { cardId: "c1" } }, "drawer"]]);
    expect(tab.state.live.cards.data.list).toEqual([{ id: "c2", status: "todo" }]);
    expect(tab.state.sentCard).toBeNull();
    expect(tab.state.sentTimers).toEqual([]);
    expect(cleared).toEqual([31, 32]);
    expect(closedTo).toBe("#cabinet");
    expect(polls).toBe(1);
  });

  it("renders Markdown links and emphasis together with brief references", () => {
    const html = drawer("todo", { brief: { text: "---\nhello\n---\n\nSee [spec](https://example.com/spec), https://example.com/foo/bar, [[Notes|notes]], ![diagram](docs/flow.png), **eph:helper**, and *eph:visual-**." } });
    expect(html).toContain("<p>--- hello ---</p>");
    expect(html).toContain("https://example.com/foo/bar");
    expect(html).not.toContain('<code class="cpath">com/foo/bar</code>');
    expect(html).toContain('spec <span class="dim">(https://example.com/spec)</span>');
    expect(html).toContain('data-lib-open-title="Notes">notes</button>');
    expect(html).toContain('diagram <span class="dim">(docs/flow.png)</span>');
    expect(html).toContain('<strong><span class="cchip eph">eph:helper</span></strong>');
    expect(html).toContain('<em><span class="cchip eph">eph:visual-*</span></em>.');
  });

  it("formats numbered briefs with eph chips, agent pills, tool code, arrows, and shortened paths", () => {
    const html = drawer("todo", {
      brief: {
        text: "Call squad_roster({}) and sessions_spawn:\n1. eph:visual-director -> write /srv/teams/media/workspace/productions/v2/visuals/storyboard.md.\n2. eph:visual-* -> notify agent:machine:main when done.",
      },
    });
    expect(html).toContain("<ol>");
    expect(html).toContain('<code>squad_roster</code>');
    expect(html).toContain('<code>sessions_spawn</code>');
    expect(html).toContain('<span class="cchip eph">eph:visual-director</span>');
    expect(html).toContain('<span class="cchip eph">eph:visual-*</span>');
    expect(html).toContain(" → ");
    expect(html).toContain('title="/srv/teams/media/workspace/productions/v2/visuals/storyboard.md">…/visuals/storyboard.md</code>');
    expect(html).toContain('<code class="cagent">agent:machine:main</code>');
  });

  it("History is a timeline of the plain-word events, newest first, each with how long ago, and absent for a card with none", () => {
    const at = (min: number) => Date.now() - min * MIN;
    const events = [
      { kind: "moved", at: at(5), fromStatus: "running", toStatus: "review" },
      { kind: "orchestration", at: at(6) },
      { kind: "execution_updated", at: at(6) },
      { kind: "moved", at: at(7), fromStatus: "blocked", toStatus: "todo" },
      { kind: "moved", at: at(8), fromStatus: "running", toStatus: "blocked" },
      { kind: "moved", at: at(9), fromStatus: "todo", toStatus: "running" },
      { kind: "attempt_started", at: at(9) },
      { kind: "moved", at: at(30), fromStatus: "review", toStatus: "done" },
      { kind: "moved", at: at(40), fromStatus: "todo", toStatus: "ready" },
      { kind: "linked", at: at(45) },
      { kind: "created", at: at(60) },
    ];
    const html = drawer("review", { events });
    const history = html.slice(html.indexOf('<details class="chist">'));
    expect(history).toContain('<summary data-card-history="1">History</summary><ol class="cevents">');
    const items = [...history.matchAll(/<li><i><\/i><span>([^<]*)<\/span><time>([^<]*)<\/time><\/li>/g)].map((m) => [m[1], m[2]]);
    expect(items).toEqual([["Finished", "5 min ago"], ["Put back in To do", "7 min ago"], ["Stopped", "8 min ago"], ["Started", "9 min ago"], ["Approved", "30 min ago"], ["Moved to Ready", "40 min ago"], ["Given", "1 h ago"]]);
    expect(drawer("review", { events }, { cardHistoryOpen: true })).toContain('<details class="chist" open>');
    expect(drawer("review")).not.toContain("chist");
    expect(drawer("review", { events: [{ kind: "orchestration", at: at(6) }] })).not.toContain("chist");
  });
});

describe("card drawer: opening a card, the detail it keeps and the reload after a board read", () => {
  const body =
    "return { openCard: openCard, refreshOpenCard: refreshOpenCard };";
  type Row = { id: string; title: string; status: string; agentId: string; updatedAt: number };
  const row = (over: Partial<Row> = {}): Row => ({ id: "c1", title: "Write the brief", status: "review", agentId: "vale", updatedAt: 100, ...over });
  const detailOf = (r: Row) => ({ ...r, priority: "normal", attempts: 1, events: [] });
  const answer = (card: unknown) => ({ status: 200, json: async () => ({ ok: true, card }) });
  const make = (replies: unknown[], list: Row[] = [row()]) => {
    const urls: string[] = [];
    const counts = { renders: 0 };
    const state: Record<string, any> = { cardView: null, cardDetail: null, returnFor: "", returnNote: "", teachFor: null, live: { cards: { ok: true, data: { list } } } };
    const fetchFn = async (url: string) => {
      urls.push(url);
      const reply = replies.shift();
      if (reply instanceof Error) throw reply;
      return reply;
    };
    const api = makeFn("state", "SNAPSHOT", "fetch", "location", "squadQuery", "render", body)(
      state, { readToken: "tok 1" }, fetchFn, { pathname: "/plugins/clawsquads/panel" }, () => "&squad=dev", () => { counts.renders += 1; },
    ) as { openCard: (id: string) => void; refreshOpenCard: () => void };
    return { api, urls, state, counts, list };
  };
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it("opens from the board's row at once and reads the card's detail once", async () => {
    const { api, urls, state, counts } = make([answer(detailOf(row()))]);
    api.openCard("c1");
    expect(state.cardDetail).toEqual({ id: "c1", loading: true });
    expect(state.cardHistoryOpen).toBe(true);
    expect(counts.renders).toBe(1);
    expect(urls).toEqual(["/plugins/clawsquads/panel?card=c1&squad=dev&token=tok%201"]);
    await settle();
    expect(state.cardDetail).toEqual({ id: "c1", card: detailOf(row()) });
    expect(counts.renders).toBe(2);
  });

  it("reopens a card it already read with no second read while the board shows it unchanged", async () => {
    const { api, urls, state } = make([answer(detailOf(row()))]);
    api.openCard("c1");
    await settle();
    state.cardView = null;
    state.cardDetail = null;
    api.openCard("c1");
    expect(state.cardDetail).toEqual({ id: "c1", card: detailOf(row()) });
    expect(urls).toHaveLength(1);
  });

  it("retries unavailable history on the next board read without hiding the current detail", async () => {
    const card = { ...detailOf(row()), summary: "Brief saved." };
    const { api, urls, state } = make([
      answer({ ...card, answerUnavailable: true }),
      answer({ ...card, answer: "Brief written." }),
    ]);
    api.openCard("c1");
    await settle();
    api.refreshOpenCard();
    expect(state.cardDetail.card.summary).toBe("Brief saved.");
    await settle();
    expect(state.cardDetail.card.answer).toBe("Brief written.");
    api.refreshOpenCard();
    expect(urls).toHaveLength(2);
  });

  it("reads the detail again when the board shows the card changed since it was read", async () => {
    const { api, urls, state, list } = make([answer(detailOf(row())), answer(detailOf(row({ status: "done", updatedAt: 200 })))]);
    api.openCard("c1");
    await settle();
    list[0] = row({ status: "done", updatedAt: 200 });
    api.openCard("c1");
    expect(state.cardDetail).toEqual({ id: "c1", loading: true });
    expect(urls).toHaveLength(2);
    await settle();
    expect(state.cardDetail.card.status).toBe("done");
  });

  it("after a board read, reloads the open card only when the board shows it changed, one read at a time, keeping the card on screen meanwhile", async () => {
    const { api, urls, state, list } = make([answer(detailOf(row())), answer(detailOf(row({ updatedAt: 300 })))]);
    api.openCard("c1");
    await settle();
    api.refreshOpenCard();
    expect(urls).toHaveLength(1);
    list[0] = row({ updatedAt: 300 });
    api.refreshOpenCard();
    api.refreshOpenCard();
    expect(urls).toHaveLength(2);
    expect(state.cardDetail.card.updatedAt).toBe(100);
    await settle();
    expect(state.cardDetail.card.updatedAt).toBe(300);
    api.refreshOpenCard();
    expect(urls).toHaveLength(2);
  });

  it("does nothing after a board read while no card is open or its first read is still out", async () => {
    const { api, urls } = make([answer(detailOf(row()))]);
    api.refreshOpenCard();
    expect(urls).toHaveLength(0);
    api.openCard("c1");
    api.refreshOpenCard();
    expect(urls).toHaveLength(1);
    await settle();
  });

  it("says why when the first read fails, by the server's reason, the HTTP status or the network error", async () => {
    const refused = make([{ status: 200, json: async () => ({ ok: false, errors: ["card c1 is not on board dev"] }) }]);
    refused.api.openCard("c1");
    await settle();
    expect(refused.state.cardDetail).toEqual({ id: "c1", error: "card c1 is not on board dev" });
    const badBody = make([{ status: 502, json: async () => { throw new Error("not json"); } }]);
    badBody.api.openCard("c1");
    await settle();
    expect(badBody.state.cardDetail).toEqual({ id: "c1", error: "HTTP 502" });
    const offline = make([new Error("Failed to fetch")]);
    offline.api.openCard("c1");
    await settle();
    expect(offline.state.cardDetail).toEqual({ id: "c1", error: "Failed to fetch" });
    offline.api.openCard("c1");
    expect(offline.urls).toHaveLength(2);
  });

  it("keeps the card on screen when a reload fails", async () => {
    const { api, state, list } = make([answer(detailOf(row())), new Error("Failed to fetch")]);
    api.openCard("c1");
    await settle();
    list[0] = row({ updatedAt: 300 });
    api.refreshOpenCard();
    await settle();
    expect(state.cardDetail).toEqual({ id: "c1", card: detailOf(row()) });
  });

  it("keeps a detail that arrives after another card was opened, without putting it in that card's drawer", async () => {
    const { api, urls, state, counts } = make([answer(detailOf(row()))], [row(), row({ id: "c2", title: "Other" })]);
    api.openCard("c1");
    state.cardView = "c2";
    state.cardDetail = { id: "c2", loading: true };
    await settle();
    expect(state.cardDetail).toEqual({ id: "c2", loading: true });
    expect(counts.renders).toBe(1);
    api.openCard("c1");
    expect(state.cardDetail).toEqual({ id: "c1", card: detailOf(row()) });
    expect(urls).toHaveLength(1);
  });

  it("drops a Send back note and an open Teach form when another card opens, and keeps the note for the same card", async () => {
    const { api, state } = make([answer(detailOf(row())), answer(detailOf(row({ id: "c2" })))], [row(), row({ id: "c2" })]);
    state.returnFor = "c1";
    state.returnNote = "Tighten the intro";
    state.teachFor = "c1";
    api.openCard("c1");
    expect([state.returnFor, state.returnNote, state.teachFor]).toEqual(["c1", "Tighten the intro", null]);
    api.openCard("c2");
    expect([state.returnFor, state.returnNote]).toEqual(["", ""]);
    await settle();
  });
});

describe("card drawer: Approve and Try again", () => {
  const body =
    "return { approveCard: approveCard, retryCard: retryCard };";
  const make = (reply: unknown, state: Record<string, unknown> = {}) => {
    const calls: unknown[][] = [];
    const log: string[] = [];
    const st = { cardApproveBusy: {}, cardRetryBusy: {}, cardPatches: {}, live: null, cardView: "c1", view: "/board", errors: null, errorsAt: "", ...state };
    const api = makeFn("state", "SNAPSHOT", "post", "render", "go", "poll", "openCard", body)(
      st, { nonce: "n1" },
      async (path: string, b: unknown, at: string) => { calls.push([path, b, at]); return reply; },
      () => log.push("render"), (h: string) => log.push("go:" + h), () => log.push("poll"), (id: string) => log.push("open:" + id),
    ) as { approveCard: (id: string) => Promise<void>; retryCard: (id: string) => Promise<void> };
    return { api, calls, log, st };
  };

  it("Approve posts card-approve from the drawer, then closes it and polls", async () => {
    const { api, calls, log } = make({ ok: true, cardId: "c1" });
    await api.approveCard("c1");
    expect(calls).toEqual([["/plugins/clawsquads/panel/action", { nonce: "n1", action: "card-approve", args: { cardId: "c1" } }, "drawer"]]);
    expect(log).toEqual(["render", "go:/board", "poll"]);
  });

  it("Approve keeps the drawer open when the action is refused", async () => {
    const { api, log, st } = make({ ok: false, errors: ["nope"] });
    await api.approveCard("c1");
    expect(log).toEqual(["render", "render", "poll"]);
    expect(st.cardApproveBusy).toEqual({});
  });

  it("Try again posts card-retry from the drawer, reloads the card and polls", async () => {
    const { api, calls, log } = make({ ok: true, cardId: "c1", started: true });
    await api.retryCard("c1");
    expect(calls).toEqual([["/plugins/clawsquads/panel/action", { nonce: "n1", action: "card-retry", args: { cardId: "c1" } }, "drawer"]]);
    expect(log).toEqual(["render", "open:c1", "poll"]);
  });

  it("Try again from a Right now row uses the work surface and only re-renders", async () => {
    const { api, calls, log } = make({ ok: true, cardId: "c1", started: true }, { cardView: null });
    await api.retryCard("c1");
    expect(calls[0]![2]).toBe("work");
    expect(log).toEqual(["render", "render", "poll"]);
  });

  it("Try again says so when the card is back in To do but did not start", async () => {
    const { api, st } = make({ ok: true, cardId: "c1", started: false, startError: "owner busy" });
    await api.retryCard("c1");
    expect(st.errors).toEqual(["It is back in To do but did not start: owner busy"]);
    expect(st.errorsAt).toBe("drawer");
  });
});

describe("Save as skill (card drawer, a done card)", () => {
  type DoneCard = { id: string; title: string; status: string; agentId?: string; workspacePath?: string; notes?: string; events?: Array<{ kind?: string; at: number; fromStatus?: string; toStatus?: string }>; usage?: unknown };
  const body =
    "return { teachEvidenceDraft: teachEvidenceDraft, renderTeachForm: renderTeachForm, renderCardDrawer: renderCardDrawer };";
  const load = (state: unknown, projects: Array<{ id: string; name?: string; path: string }> = []) =>
    makeFn("state", "SNAPSHOT", body)(state, { manifest: { id: "dev", projects }, members: [{ id: "vale", displayName: "Vale" }] }) as {
      teachEvidenceDraft: (c: DoneCard) => string;
      renderTeachForm: (c: DoneCard) => string;
      renderCardDrawer: () => string;
    };
  const doneCard = (over: Partial<DoneCard> = {}): DoneCard => ({ id: "c1", title: "Ship the thing", status: "done", agentId: "vale", events: [], ...over });

  it("teachEvidenceDraft joins notes, the newest event, and usage only when present", () => {
    const { teachEvidenceDraft } = load({});
    expect(teachEvidenceDraft(doneCard())).toBe("");
    expect(teachEvidenceDraft(doneCard({ notes: "went fine" }))).toBe("went fine");
    const withEvent = teachEvidenceDraft(doneCard({ events: [{ kind: "moved", at: Date.now(), fromStatus: "review", toStatus: "done" }] }));
    expect(withEvent).toContain("moved review -> done");
    expect(teachEvidenceDraft(doneCard({ usage: { tokens: 5 } }))).toContain('usage: {"tokens":5}');
  });

  it("the drawer shows a quiet Save as skill button with destination help for a done card, not for any other status", () => {
    const doneHtml = load({ cardDetail: { id: "c1", card: doneCard() } }).renderCardDrawer();
    expect(doneHtml).toContain("Save as skill for Vale");
    expect(doneHtml).toContain('class="btn ghost sm" data-teach-open="1"');
    expect(doneHtml).toContain("Skill Workshop skill for Vale");
    const project = { id: "app", name: "Example App", path: "/repos/app" };
    const projectDetail = { id: "c1", card: cardDetail({
      ...doneCard(),
      metadata: { automation: { workspace: { kind: "dir", path: project.path } } },
    }) };
    const projectHtml = load({ cardDetail: projectDetail }, [project]).renderCardDrawer();
    expect(projectHtml).toContain("Save as project skill");
    expect(projectHtml).toContain("Example App/.agents/skills/");
    const projectForm = load({ cardDetail: projectDetail, teachFor: "c1" }, [project]).renderCardDrawer();
    expect(projectForm).toContain("Save project skill");
    expect(projectForm).toContain("Example App/.agents/skills/");
    const readyHtml = load({ cardDetail: { id: "c1", card: doneCard({ status: "ready" }) } }).renderCardDrawer();
    expect(readyHtml).not.toContain("data-teach-open");
  });

  it("opens the form in place of the button once state.teachFor matches the card id", () => {
    const html = load({ teachFor: "c1", cardDetail: { id: "c1", card: doneCard() } }).renderCardDrawer();
    expect(html).not.toContain("data-teach-open");
    expect(html).toContain('data-teach="skill"');
    expect(html).toContain("data-teach-submit");
  });

  it("prefills Goal from the card title and Evidence from teachEvidenceDraft", () => {
    const html = load({}).renderTeachForm(doneCard({ title: "Ship the thing", notes: "went fine" }));
    expect(html).toContain('data-teach="goal" value="Ship the thing"');
    expect(html).toContain("went fine");
  });

  it("offers New skill… and a hidden name/description block, plus every Workshop-generated catalog skill", () => {
    const html = load({ catalog: { skills: { ok: true, data: { list: [{ name: "debugging", source: "openclaw-workshop" }] } } } }).renderTeachForm(doneCard());
    expect(html).toContain('<option value="debugging">debugging</option>');
    expect(html).toContain('<option value="__new__">New skill…</option>');
    expect(html).toContain("data-teach-new hidden");
    expect(html).toContain('data-teach="newSkillName"');
  });

  it("excludes a catalog skill Workshop did not generate — Workshop can only edit its own", () => {
    const html = load({
      catalog: { skills: { ok: true, data: { list: [{ name: "1password", source: "openclaw-workspace" }, { name: "debugging", source: "openclaw-workshop" }] } } },
    }).renderTeachForm(doneCard());
    expect(html).not.toContain('value="1password"');
    expect(html).toContain('<option value="debugging">debugging</option>');
  });

  it("reflects state.teachSkill as the selected option and shows New skill's fields only when it is picked", () => {
    const withWorkshopSkill = load({
      teachSkill: "debugging",
      catalog: { skills: { ok: true, data: { list: [{ name: "debugging", source: "openclaw-workshop" }] } } },
    }).renderTeachForm(doneCard());
    expect(withWorkshopSkill).toContain('<option value="debugging" selected>debugging</option>');
    expect(withWorkshopSkill).toContain('<option value="__new__">New skill…</option>');
    expect(withWorkshopSkill).toContain("data-teach-new hidden");

    const withNewSkill = load({ teachSkill: "__new__", teachNewSkillName: "my-skill", teachNewSkillDescription: "does a thing" }).renderTeachForm(doneCard());
    expect(withNewSkill).toContain('<option value="__new__" selected>New skill…</option>');
    expect(withNewSkill).not.toMatch(/data-teach-new hidden/);
    expect(withNewSkill).toContain('data-teach="newSkillName" placeholder="lowercase-with-hyphens" value="my-skill"');
    expect(withNewSkill).toContain('data-teach="newSkillDescription" placeholder="When the agent should use this skill" value="does a thing"');
  });

  it("shows the result message and hides the fields once teachResult is set", () => {
    const html = load({ teachResult: "Skill triage updated: patched step 3" }).renderTeachForm(doneCard());
    expect(html).toContain("Skill triage updated: patched step 3");
    expect(html).not.toContain('data-teach="skill"');
  });

  it("disables Save skill and shows Saving skill… while teachBusy", () => {
    const html = load({ teachBusy: true }).renderTeachForm(doneCard());
    expect(html).toContain("Saving skill…");
    expect(html).toContain('data-teach-submit="1" disabled');
    expect(html).toContain('data-session-key="1">agent:vale:clawsquads:dev:teach<');
    expect(load({}).renderTeachForm(doneCard())).not.toContain("data-session-key");
  });
});

describe("Skill changes block (SQUAD view)", () => {
  type SkillChange = { id: string; member: string; skillName: string; action: string; source: string; updatedAt: string };
  const body =
    "return { renderSkillChangesStrip: renderSkillChangesStrip };";
  const load = (state: unknown, snapshot: { skillChanges?: SkillChange[] }) =>
    makeFn("state", "SNAPSHOT", body)(state, snapshot) as { renderSkillChangesStrip: () => string };
  const change = (id: string, member: string, skillName: string): SkillChange => ({ id, member, skillName, action: "updated", source: "workshop", updatedAt: new Date().toISOString() });

  it("words a skill's last change and its age like the home view, never in capitals", () => {
    const old = { ...change("c1", "vale", "debugging"), updatedAt: new Date(Date.now() - 76 * 86_400_000).toISOString() };
    const html = load({}, { skillChanges: [old] }).renderSkillChangesStrip();
    expect(html).toContain('<span class="sc-when dim">last changed 76 d ago</span>');
    expect(html).not.toMatch(/>\d+[SMHD]</);
  });

  it("renders nothing for a squad with no skill changes", () => {
    expect(load({}, { skillChanges: [] }).renderSkillChangesStrip()).toBe("");
    expect(load({}, {}).renderSkillChangesStrip()).toBe("");
  });

  it("offers no Undo on a row: Undo sits under the change it undoes, once the skill is open", () => {
    const html = load({}, { skillChanges: [change("c1", "vale", "debugging"), change("c2", "vale", "debugging")] }).renderSkillChangesStrip();
    expect(html).toContain("Vale");
    expect(html).toContain('data-skill-open="vale/debugging"');
    expect(html.split("data-skill-open=")).toHaveLength(2);
    expect(html).not.toContain("data-skill-undo");
    expect(html).not.toContain("data-proposal");
  });
});
