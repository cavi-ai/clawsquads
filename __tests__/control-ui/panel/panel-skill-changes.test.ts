import { describe, expect, it } from "vitest";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { esc, load } from "../../helpers/panel-function.js";
import { extractFunction } from "../../helpers/runtime-source.js";

const DAY = 86_400_000;
const row = (id: string, member: string, skillName: string, action: string, daysAgo: number, source = "workshop") => ({
  id,
  member,
  skillName,
  action,
  source,
  updatedAt: new Date(Date.now() - daysAgo * DAY).toISOString(),
});
const feed = [
  { id: "h2", action: "patch", actor: "review", summary: "Tightened <the> steps", at: Date.UTC(2026, 9, 23), versionId: "v2", undo: "restore" },
  { id: "h1", action: "create", actor: "agent", summary: "", at: Date.UTC(2026, 9, 8), undo: "archive" },
];
const KEY = "vale/debugging";

function page(state: Record<string, unknown>, skillChanges: unknown[] = [row("c1", "vale", "debugging", "updated", 56), row("c0", "vale", "debugging", "created", 76), row("c2", "rue", "testing", "created", 3, "clawhub")], refusal = "") {
  return load("renderSkillChangesStrip", {
    esc,
    state,
    SNAPSHOT: { skillChanges },
    ago: (ms: number) => Math.round((Date.now() - ms) / DAY) + " d",
    displayNameOf: (id: string) => id.charAt(0).toUpperCase() + id.slice(1),
    errorsMarkup: (at: string) => (refusal && at === "skills" ? "[refused: " + refusal + "]" : ""),
    progressMarkup: (_slot: string, label: string, busy: boolean) => (busy ? "[wait: " + label + "]" : ""),
  })() as string;
}

describe("the Skill changes block", () => {
  it("shows one row per member and skill with how many changes it has and its last one, and no Undo before a skill is open", () => {
    const html = page({});
    expect(html.split("data-skill-open=")).toHaveLength(3);
    expect(html).toContain('data-skill-open="vale/debugging" aria-expanded="false"');
    expect(html).toContain('<span class="sc-skill">debugging</span><span class="sc-member">Vale</span>');
    expect(html).toContain('<span class="sc-count dim">2 changes</span>');
    expect(html).toContain('<span class="sc-when dim">last changed 56 d ago</span>');
    expect(html).toContain('<span class="sc-count dim">1 change</span>');
    expect(html).toContain('<span class="sc-when dim">last created 3 d ago</span>');
    expect(html).not.toContain("data-skill-undo");
    expect(html).not.toContain("sc-detail");
  });

  it("shows an action the tab does not name as the host recorded it", () => {
    expect(page({}, [row("c9", "vale", "debugging", "constructor", 2)])).toContain("last constructor 2 d ago");
  });

  it("shows the wait under the open row while the host's record is read", () => {
    const html = page({ skillOpen: KEY, skillDetail: { key: KEY, busy: true } });
    expect(html).toContain('data-skill-open="vale/debugging" aria-expanded="true"');
    expect(html).toContain('<div class="sc-detail" role="region" aria-label="Changes to debugging">[wait: Reading the changes]</div>');
    expect(page({ skillOpen: KEY, skillDetail: { key: "rue/testing", changes: feed } })).toContain("[wait: Reading the changes]");
  });

  it("lists the open skill's changes with what each did, who made it, when and why, and offers Undo on the newest only", () => {
    const html = page({ skillOpen: KEY, skillDetail: { key: KEY, changes: feed } });
    expect(html).toContain("<b>Changed its instructions</b>");
    expect(html).toMatch(/by a learning review · [^<]*2026[^<]* · \d+ d ago/);
    expect(html).toContain('<p class="sc-why">Tightened &lt;the&gt; steps</p>');
    expect(html).toContain("<b>Created the skill</b>");
    expect(html).toContain("by Vale · ");
    expect(html).toContain('data-skill-diff="h2" aria-expanded="false">What changed<');
    expect(html).toContain('data-skill-diff="h1"');
    expect(html.split("data-skill-undo=")).toHaveLength(2);
    expect(html).toContain('<button type="button" class="btn danger" data-skill-undo="h2">Undo this change</button>');
    expect(html).not.toContain("Confirm undo");
  });

  it("shows the undo in flight on its disabled button, with the wait under the change", () => {
    const busy = page({ skillOpen: KEY, skillUndoBusy: true, skillDetail: { key: KEY, changes: feed } });
    expect(busy).toContain('<button type="button" class="btn danger" data-skill-undo="h2" disabled>Undoing…</button>');
    expect(busy).toContain("[wait: Restoring the skill]");
  });

  it("shows the lines of the change that is open, each marked as added, removed or a position, or the host's note when it has none", () => {
    const diff = ["--- before this change", "+++ after this change", "@@ -1,2 +1,2 @@", " one", "+two <b>", "-old"];
    const html = page({ skillOpen: KEY, skillDetail: { key: KEY, changes: feed, diffChange: "h2", diff } });
    expect(html).toContain('data-skill-diff="h2" aria-expanded="true">Hide the lines<');
    expect(html).toContain('<pre class="sc-diff"><span class="hunk">--- before this change</span>\n<span class="hunk">+++ after this change</span>\n<span class="hunk">@@ -1,2 +1,2 @@</span>\n<span> one</span>\n<span class="add">+two &lt;b&gt;</span>\n<span class="del">-old</span>\n</pre>');
    expect(html.split("<pre")).toHaveLength(2);
    expect(page({ skillOpen: KEY, skillDetail: { key: KEY, changes: feed, diffChange: "h2", diffBusy: true } })).toContain("[wait: Reading the lines]");
    expect(page({ skillOpen: KEY, skillDetail: { key: KEY, changes: feed, diffChange: "h1", diff: [], diffNote: "The host keeps no copy <x>" } })).toContain('<p class="sc-why dim">The host keeps no copy &lt;x&gt;</p>');
  });

  it("says so when the host lists no change to the skill, with where the skill came from, and offers no Undo", () => {
    const html = page({ skillOpen: "rue/testing", skillDetail: { key: "rue/testing", changes: [] } });
    expect(html).toContain("Skill workshop on the host lists no change to testing, so there is nothing to show or undo here. The skill was installed from ClawHub.");
    expect(html).not.toContain("data-skill-undo");
    expect(page({ skillOpen: KEY, skillDetail: { key: KEY, changes: [] } })).toContain("nothing to show or undo here.</p>");
  });

  it("shows why a read failed and offers to read again", () => {
    const html = page({ skillOpen: KEY, skillDetail: { key: KEY, failed: "The host could not list the changes to debugging: <closed>" } });
    expect(html).toContain("The host could not list the changes to debugging: &lt;closed&gt;");
    expect(html).toContain('data-skill-reload="vale/debugging">Read again<');
  });

  it("says a refused undo once, beside the newest change of the open skill, or at the foot of the block when no skill is open", () => {
    const open = page({ skillOpen: KEY, skillDetail: { key: KEY, changes: feed } }, undefined, "not undone");
    expect(open.split("[refused: not undone]")).toHaveLength(2);
    expect(open.indexOf("[refused: not undone]")).toBeGreaterThan(open.indexOf('data-skill-undo="h2"'));
    expect(open.indexOf("[refused: not undone]")).toBeLessThan(open.indexOf("<b>Created the skill</b>"));
    for (const detail of [{ key: KEY, busy: true }, { key: KEY, failed: "no answer" }, { key: KEY, changes: [] }]) {
      expect(page({ skillOpen: KEY, skillDetail: detail }, undefined, "not undone").split("[refused: not undone]")).toHaveLength(2);
    }
    const closed = page({}, undefined, "not undone");
    expect(closed.split("[refused: not undone]")).toHaveLength(2);
    expect(closed.endsWith("[refused: not undone]</section>")).toBe(true);
  });

  it("wires every control once, and keeps one definition of each function", () => {
    for (const attr of ["data-skill-open", "data-skill-reload", "data-skill-diff", "data-skill-undo"]) {
      expect(PANEL_APP_SOURCE.split('closest("[' + attr + ']")')).toHaveLength(2);
    }
    expect(PANEL_APP_SOURCE).not.toContain("data-skill-undo-confirm");
    expect(PANEL_APP_SOURCE).not.toContain("skillUndoConfirm");
    for (const name of ["renderSkillChangesStrip", "skillUndoAsk", "beginSkillUndo", "confirmSkillUndo", "openSkillChanges", "toggleSkillDiff"]) {
      expect(PANEL_APP_SOURCE.split("function " + name + "(")).toHaveLength(2);
    }
  });
});

describe("reading and undoing from the Skill changes block", () => {
  const SNAPSHOT = { nonce: "n1", readToken: "t 1" };
  const document = { activeElement: null, body: null, querySelectorAll: () => [] };

  function world(state: Record<string, unknown>, replies: unknown[]) {
    const urls: string[] = [];
    const posts: Array<[string, Record<string, unknown>, string]> = [];
    const toasts: string[] = [];
    let polls = 0;
    const ctx = {
      state,
      SNAPSHOT,
      document,
      location: { pathname: "/panel" },
      squadQuery: () => "&squad=s",
      render: () => {},
      clearErrors: () => {},
      toast: (text: string) => { toasts.push(text); },
      poll: () => { polls += 1; },
      fetch: async (url: string) => {
        urls.push(url);
        const reply = replies.shift();
        return { json: async () => { if (reply === undefined) throw new Error("no body"); return reply; } };
      },
    };
    return { ctx, urls, posts, toasts, polls: () => polls };
  }

  it("opens a skill by reading the host's record of it, and closes it on a second click", async () => {
    const state: Record<string, any> = {};
    const { ctx, urls } = world(state, [{ ok: true, changes: feed }]);
    const open = load("openSkillChanges", ctx);
    await open(KEY);
    expect(urls).toEqual(["/panel?skillChanges=1&member=vale&skill=debugging&squad=s&token=t%201"]);
    expect(state.skillOpen).toBe(KEY);
    expect(state.skillDetail).toEqual({ key: KEY, busy: false, changes: feed });
    await open(KEY);
    expect(state.skillOpen).toBeNull();
    expect(state.skillDetail).toBeNull();
    expect(urls).toHaveLength(1);
  });

  it("keeps the host's reason when the read is refused, and a plain one when there is no answer", async () => {
    const state: Record<string, any> = {};
    const refused = world(state, [{ ok: false, errors: ["vale is not a member of squad s"] }]);
    await load("openSkillChanges", refused.ctx)(KEY);
    expect(state.skillDetail).toEqual({ key: KEY, busy: false, failed: "vale is not a member of squad s" });
    const silent = world(state, []);
    await load("loadSkillChanges", silent.ctx)(KEY);
    expect(state.skillDetail).toEqual({ key: KEY, busy: false, failed: "Could not read this skill's changes." });
  });

  it("drops an answer that arrives after another skill was opened", async () => {
    const state: Record<string, any> = {};
    const { ctx } = world(state, [{ ok: true, changes: feed }]);
    const pending = load("loadSkillChanges", ctx)(KEY);
    const other = { key: "rue/testing", busy: true };
    state.skillDetail = other;
    await pending;
    expect(state.skillDetail).toBe(other);
    expect(other).toEqual({ key: "rue/testing", busy: true });
  });

  it("reads one change's lines, and hides them again without another read", async () => {
    const state: Record<string, any> = { skillDetail: { key: KEY, changes: feed } };
    const { ctx, urls } = world(state, [{ ok: true, diff: ["+two"], note: "n" }]);
    const toggle = load("toggleSkillDiff", ctx);
    await toggle("h2");
    expect(urls).toEqual(["/panel?skillChanges=1&member=vale&skill=debugging&change=h2&squad=s&token=t%201"]);
    expect(state.skillDetail).toMatchObject({ diffChange: "h2", diffBusy: false, diff: ["+two"], diffNote: "n" });
    await toggle("h2");
    expect(state.skillDetail).toMatchObject({ diffChange: null, diff: null, diffNote: null });
    expect(urls).toHaveLength(1);
  });

  it("undoes the change it showed as the newest, by name, then reads the skill's changes again", async () => {
    const state: Record<string, any> = { skillOpen: KEY, skillDetail: { key: KEY, changes: feed } };
    const { ctx, urls, posts, toasts, polls } = world(state, [{ ok: true, changes: feed.slice(1) }]);
    const undo = load("confirmSkillUndo", { ...ctx, post: async (path: string, body: Record<string, unknown>, at: string) => { posts.push([path, body, at]); return { ok: true }; } }, "async ");
    await undo("h2");
    expect(posts).toEqual([["/plugins/clawsquads/panel/action", { nonce: "n1", action: "workshop-undo", args: { skill: "debugging", member: "vale", change: "h2", confirm: true } }, "skills"]]);
    expect(toasts).toEqual(["Undone: debugging is as it was before its last change."]);
    expect(urls).toHaveLength(1);
    expect(state.skillDetail.changes).toEqual(feed.slice(1));
    expect(state.skillUndoBusy).toBe(false);
    expect(polls()).toBe(1);
  });

  it("reads the changes again after a refused undo, without saying it was undone", async () => {
    const state: Record<string, any> = { skillOpen: KEY, skillDetail: { key: KEY, changes: feed } };
    const { ctx, urls, toasts, polls } = world(state, [{ ok: true, changes: feed }]);
    await load("confirmSkillUndo", { ...ctx, post: async () => null }, "async ")("h2");
    expect(toasts).toEqual([]);
    expect(urls).toHaveLength(1);
    expect(polls()).toBe(0);
  });

  it("posts nothing when the change it was asked for is not the newest one, or an undo is in flight", async () => {
    const posts: unknown[] = [];
    const post = async (...args: unknown[]) => { posts.push(args); return { ok: true }; };
    const stale: Record<string, any> = { skillDetail: { key: KEY, changes: feed } };
    await load("confirmSkillUndo", { ...world(stale, []).ctx, post }, "async ")("h1");
    const busy: Record<string, any> = { skillUndoBusy: true, skillDetail: { key: KEY, changes: feed } };
    await load("confirmSkillUndo", { ...world(busy, []).ctx, post }, "async ")("h2");
    expect(posts).toEqual([]);
  });

  it("asks in the danger dialog what Undo does before it runs: back to the saved copy, or archived when nothing older exists", () => {
    const ask = load("skillUndoAsk", { displayNameOf: (id: string) => id.charAt(0).toUpperCase() + id.slice(1) }, extractFunction(PANEL_APP_SOURCE, "skillUndoArchives") + "\n");
    expect(ask("vale", "debugging", feed[0])).toEqual({
      title: "Undo this change to debugging?",
      message: "Undo puts debugging back to the copy saved before this change. The host saves the current text first, so Skill workshop can bring it back.",
      confirmLabel: "Undo change",
    });
    expect(ask("vale", "debugging", feed[1])).toEqual({
      title: "Undo this change to debugging?",
      message: "Undo archives debugging: Vale stops using it. Skill workshop on the host can restore it.",
      confirmLabel: "Archive debugging",
    });
  });

  it("undoes nothing when the dialog is cancelled, and undoes the newest change when its red button is pressed", async () => {
    for (const answer of [false, true]) {
      const state: Record<string, any> = { skillOpen: KEY, skillDetail: { key: KEY, changes: feed } };
      const asked: unknown[] = [];
      const undone: string[] = [];
      const ctx = {
        state,
        displayNameOf: (id: string) => id,
        clearErrors: () => {},
        confirmDanger: async (opts: unknown) => { asked.push(opts); return answer; },
        confirmSkillUndo: async (id: string) => { undone.push(id); },
      };
      await load("beginSkillUndo", ctx, "function skillUndoAsk(member, skill, change) { return { title: skill + '?' }; }\n")("h2");
      expect(asked).toEqual([{ title: "debugging?" }]);
      expect(undone).toEqual(answer ? ["h2"] : []);
    }
  });

  it("asks nothing for a change that is not the newest one, or while an undo is in flight", async () => {
    const asked: unknown[] = [];
    const ctx = (state: Record<string, unknown>) => ({ state, displayNameOf: (id: string) => id, clearErrors: () => {}, confirmDanger: async (opts: unknown) => { asked.push(opts); return true; }, confirmSkillUndo: async () => {} });
    await load("beginSkillUndo", ctx({ skillDetail: { key: KEY, changes: feed } }))("h1");
    await load("beginSkillUndo", ctx({ skillUndoBusy: true, skillDetail: { key: KEY, changes: feed } }))("h2");
    expect(asked).toEqual([]);
  });

  it("keeps the keyboard on the block's control and the shown lines where they were scrolled through a rebuild of the view", () => {
    const focused: string[] = [];
    const oldButton = { closest: (selector: string) => (selector === ".skill-changes" ? {} : null), hasAttribute: (name: string) => name === "data-skill-diff", getAttribute: (name: string) => (name === "data-skill-diff" ? "h2" : null) };
    const page: Record<string, any> = { activeElement: oldButton, body: null, querySelector: () => ({ scrollTop: 140 }), querySelectorAll: () => [] };
    const state: Record<string, any> = { skillDetail: { key: KEY, changes: feed, diffChange: "h2" } };
    const kept = load("skillBlockKept", { state, document: page })();
    expect(kept).toEqual({ attr: "data-skill-diff", value: "h2", lines: "h2", scroll: 140 });

    const rebuiltLines = { scrollTop: 0 };
    page.activeElement = null;
    page.querySelector = () => rebuiltLines;
    page.querySelectorAll = (selector: string) => (selector === ".skill-changes [data-skill-diff]" ? [{ disabled: false, getAttribute: () => "h2", focus: () => { focused.push("h2"); } }] : []);
    const restore = load("restoreSkillBlock", { state, document: page });
    restore(kept);
    expect(rebuiltLines.scrollTop).toBe(140);
    expect(focused).toEqual(["h2"]);

    state.skillDetail.diffChange = "h1";
    rebuiltLines.scrollTop = 0;
    restore(kept);
    expect(rebuiltLines.scrollTop).toBe(0);
  });

  it("keeps nothing for a keyboard that is outside the block", () => {
    const outside = { closest: () => null, hasAttribute: () => true, getAttribute: () => "x" };
    const page = { activeElement: outside, body: null, querySelector: () => null, querySelectorAll: () => [] };
    expect(load("skillBlockKept", { state: {}, document: page })()).toEqual({ attr: "", value: "", lines: null, scroll: 0 });
  });

  it("leaves the keyboard where it is when another control holds it", () => {
    const focused: string[] = [];
    const held = { id: "elsewhere" };
    const page = { activeElement: held, body: null, querySelectorAll: () => [{ disabled: false, getAttribute: () => "h2", focus: () => { focused.push("moved"); } }] };
    load("focusSkillControl", { document: page })("data-skill-undo", "h2");
    expect(focused).toEqual([]);
  });

  it("says a created skill was archived", async () => {
    const state: Record<string, any> = { skillOpen: KEY, skillDetail: { key: KEY, changes: feed.slice(1) } };
    const { ctx, toasts } = world(state, [{ ok: true, changes: [] }]);
    await load("confirmSkillUndo", { ...ctx, post: async () => ({ ok: true }) }, "async ")("h1");
    expect(toasts).toEqual(["Undone: debugging is archived."]);
  });
});
