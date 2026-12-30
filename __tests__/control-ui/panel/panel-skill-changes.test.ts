import { parseHTML } from "linkedom";
import { describe, expect, it, vi } from "vitest";
import { renderPanelHtml } from "../../../src/control-ui/panel/panel-html.js";
import { esc, load } from "../../helpers/panel-function.js";
import { loadTab } from "../../helpers/tab-script.js";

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

  it("lists the open skill's changes read-only with what each did, who made it, when and why, pointing edits to Skill Workshop", () => {
    const html = page({ skillOpen: KEY, skillDetail: { key: KEY, changes: feed } });
    expect(html).toContain("Read-only log of squad skill changes. Edit or revert skills in OpenClaw Skill Workshop.");
    expect(html).toContain("<b>Changed its instructions</b>");
    expect(html).toMatch(/by a learning review · [^<]*2026[^<]* · \d+ d ago/);
    expect(html).toContain('<p class="sc-why">Tightened &lt;the&gt; steps</p>');
    expect(html).toContain("<b>Created the skill</b>");
    expect(html).toContain("by Vale · ");
    expect(html).toContain('data-skill-diff="h2" aria-expanded="false">What changed<');
    expect(html).toContain('data-skill-diff="h1"');
    expect(html).not.toContain("data-skill-undo");
    expect(html).not.toContain("Undo this change");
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

  it("says so when the host lists no change to the skill, with where the skill came from", () => {
    const html = page({ skillOpen: "rue/testing", skillDetail: { key: "rue/testing", changes: [] } });
    expect(html).toContain("No recorded changes for testing in OpenClaw Skill Workshop. The skill was installed from ClawHub.");
    expect(html).not.toContain("data-skill-undo");
    expect(page({ skillOpen: KEY, skillDetail: { key: KEY, changes: [] } })).toContain("No recorded changes for debugging in OpenClaw Skill Workshop.</p>");
  });

  it("shows why a read failed and offers to read again", () => {
    const html = page({ skillOpen: KEY, skillDetail: { key: KEY, failed: "The host could not list the changes to debugging: <closed>" } });
    expect(html).toContain("The host could not list the changes to debugging: &lt;closed&gt;");
    expect(html).toContain('data-skill-reload="vale/debugging">Read again<');
  });

  it("shows a read error once inside the open skill detail, or at the foot of the block when closed", () => {
    const open = page({ skillOpen: KEY, skillDetail: { key: KEY, changes: feed } }, undefined, "read failed");
    expect(open.split("[refused: read failed]")).toHaveLength(2);
    for (const detail of [{ key: KEY, busy: true }, { key: KEY, failed: "no answer" }, { key: KEY, changes: [] }]) {
      expect(page({ skillOpen: KEY, skillDetail: detail }, undefined, "read failed").split("[refused: read failed]")).toHaveLength(2);
    }
    const closed = page({}, undefined, "read failed");
    expect(closed.split("[refused: read failed]")).toHaveLength(2);
    expect(closed.endsWith("[refused: read failed]</section>")).toBe(true);
  });

  it("wires open, reload, and diff controls once via real click delegation with no undo controls", async () => {
    const urls: string[] = [];
    const snap = {
      configured: true,
      nonce: "n1",
      readToken: "t 1",
      squad: { id: "s" },
      team: { name: "Squad S" },
      squads: [{ id: "s", name: "Squad S" }],
      manifest: { id: "s", coordinator: { id: "vale" }, specialists: [], ephemerals: [] },
      members: [{ id: "vale", displayName: "Vale" }],
      ephemerals: [],
      doctor: [],
      scopes: [],
      skillChanges: [row("c1", "vale", "debugging", "updated", 2)],
    };
    const tab = loadTab({
      SNAPSHOT: snap,
      fetch: vi.fn(async (url: string) => {
        urls.push(String(url));
        return { ok: true, status: 200, json: async () => ({ ok: true, changes: feed, diff: ["+line"], note: "" }) };
      }),
    });
    const parsed = parseHTML(renderPanelHtml(snap as never, { version: "test", commit: "test", builtAt: "test" } as never));
    tab.document.body.innerHTML = parsed.document.body.innerHTML;
    const host = tab.document.createElement("div");
    host.innerHTML = tab.renderSkillChangesStrip();
    tab.document.body.appendChild(host);
    expect(host.querySelector("[data-skill-undo]")).toBeNull();

    host.querySelector('[data-skill-open="vale/debugging"]').click();
    await new Promise((r) => setTimeout(r, 0));
    const skillUrls = () => urls.filter((u) => u.includes("skillChanges=1"));
    expect(skillUrls()).toHaveLength(1);
    expect(skillUrls()[0]).toContain("skillChanges=1&member=vale&skill=debugging");

    host.innerHTML = tab.renderSkillChangesStrip();
    expect(host.querySelector("[data-skill-undo]")).toBeNull();
    host.querySelector('[data-skill-diff="h2"]').click();
    await new Promise((r) => setTimeout(r, 0));
    expect(skillUrls()).toHaveLength(2);
    expect(skillUrls()[1]).toContain("change=h2");

    tab.state.skillDetail = { key: KEY, failed: "boom" };
    host.innerHTML = tab.renderSkillChangesStrip();
    host.querySelector('[data-skill-reload="vale/debugging"]').click();
    await new Promise((r) => setTimeout(r, 0));
    expect(skillUrls()).toHaveLength(3);
  });
});

describe("reading from the Skill changes block", () => {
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
    load("focusSkillControl", { document: page })("data-skill-diff", "h2");
    expect(focused).toEqual([]);
  });
});
