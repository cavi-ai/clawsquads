import { describe, expect, it } from "vitest";

import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { PANEL_STYLE } from "../../../src/control-ui/panel/panel-style.js";
import { extractFunction } from "../../helpers/runtime-source.js";

const names = ["esc", "inFlightModel", "reviewQueueModel", "reviewMetaWords", "reviewPillMarkup", "diffLines", "reviewNoteMarkup", "reviewDiffFileMarkup", "reviewDiffMarkup", "reviewQueueMarkup"];
const body = names.map((name) => extractFunction(PANEL_APP_SOURCE, name)).join("\n") + "\nreturn { reviewQueueModel: reviewQueueModel, reviewQueueMarkup: reviewQueueMarkup, diffLines: diffLines };";
const load = (state: unknown) =>
  new Function("state", "displayNameOf", "clipTitle", body)(state, (id: string) => id.toUpperCase(), (title: string) => title) as {
    reviewQueueModel: (live: unknown) => { cardId: string }[];
    reviewQueueMarkup: () => string;
    diffLines: (patch: string) => { kind: string; text: string; line?: number }[];
  };

const item = (patch: Record<string, unknown>) => ({
  cardId: "c1", title: "Add a note", member: "ana", project: "web", branch: "squad/ana/add-a-note-1", state: "passed", priority: "P1",
  summary: "Adds the note the docs page links to.", comments: [], files: 2, updatedAt: 1, ...patch,
});
const live = (reviews: unknown[], cards: { id: string; status: string }[]) => ({ reviews, cards: { ok: true, data: { list: cards } } });

describe("the review queue in the tab", () => {
  it("lists only the branches whose card waits for review, in the server's order", () => {
    const state = { live: live([item({ cardId: "a" }), item({ cardId: "b" }), item({ cardId: "c" })], [{ id: "a", status: "review" }, { id: "b", status: "running" }, { id: "c", status: "review" }]) };
    expect(load(state).reviewQueueModel(state.live).map((entry) => entry.cardId)).toEqual(["a", "c"]);
    expect(load({ live: null }).reviewQueueMarkup()).toBe("");
    expect(load({ live: live([item({})], [{ id: "c1", status: "done" }]) }).reviewQueueMarkup()).toBe("");
  });

  it("shows each change with its priority, its one or two sentences, and Merge and Send back", () => {
    const html = load({ live: live([item({})], [{ id: "c1", status: "review" }]), cardApproveBusy: {}, reviewBusy: {} }).reviewQueueMarkup();
    expect(html).toContain('aria-label="Review queue"');
    expect(html).toContain('<span class="needs-n">1</span>');
    expect(html).toContain('<span class="pill warn"><i></i>P1</span>');
    expect(html).toContain("<p>Adds the note the docs page links to.</p>");
    expect(html).toContain("ANA · web · 2 files · review passed");
    expect(html).toContain('<button type="button" class="btn sm" data-card-approve="c1">Merge</button>');
    expect(html).toContain('<button type="button" class="btn ghost sm" data-card="c1">Send back</button>');
    expect(html).not.toContain("data-review-run");
  });

  it("offers Review now for a branch with no verdict, and shows comments and the reason a review stopped", () => {
    const open = load({ live: live([item({ state: "open", priority: undefined, summary: undefined, files: 0, error: "No reviewer could be selected." })], [{ id: "c1", status: "review" }]), cardApproveBusy: {}, reviewBusy: {} }).reviewQueueMarkup();
    expect(open).toContain('<span class="pill dim"><i></i>New</span>');
    expect(open).toContain("<p>Waiting for its review.</p>");
    expect(open).toContain('data-review-run="c1">Review now</button>');
    expect(open).toContain('<p class="review-err">No reviewer could be selected.</p>');
    expect(open).toContain("0 files · not reviewed yet");

    const sentBack = load({
      live: live([item({ state: "changes", priority: "P0", files: 1, comments: [{ file: "a.ts", line: 3, body: "Keep <b>this</b>." }, { body: "No tests." }] })], [{ id: "c1", status: "review" }]),
      cardApproveBusy: { c1: true }, reviewBusy: {},
    }).reviewQueueMarkup();
    expect(sentBack).toContain('<span class="pill ko"><i></i>P0</span>');
    expect(sentBack).toContain("<summary>2 comments</summary><ul><li>a.ts:3: Keep &lt;b&gt;this&lt;/b&gt;.</li><li>No tests.</li></ul>");
    expect(sentBack).toContain("1 file · review asked for changes");
    expect(sentBack).toContain('data-card-approve="c1" disabled>Merging…</button>');
  });

  it("offers Discard as a red button, asks in the danger dialog before it throws the branch away, and shows it running", async () => {
    const base = { live: live([item({})], [{ id: "c1", status: "review" }]), cardApproveBusy: {}, reviewBusy: {}, discardBusy: {} };
    const idle = load(base).reviewQueueMarkup();
    expect(idle).toContain('<button type="button" class="btn danger sm" data-review-discard="c1">Discard</button>');
    expect(idle).not.toContain("data-review-discard-yes");

    const busy = load({ ...base, discardBusy: { c1: true } }).reviewQueueMarkup();
    expect(busy).toContain('<button type="button" class="btn danger sm" data-review-discard="c1" disabled>Discarding…</button>');
    expect(busy).not.toContain("data-card-approve");

    const askBody = names.map((name) => extractFunction(PANEL_APP_SOURCE, name)).join("\n") + extractFunction(PANEL_APP_SOURCE, "discardAsk") + extractFunction(PANEL_APP_SOURCE, "askDiscardReview") + "\nreturn askDiscardReview;";
    for (const answer of [false, true]) {
      const asked: unknown[] = [];
      const discarded: string[] = [];
      const ask = new Function("state", "displayNameOf", "clipTitle", "confirmDanger", "discardReview", askBody)(
        base, (id: string) => id, (title: string) => title,
        async (opts: unknown) => { asked.push(opts); return answer; },
        async (id: string) => { discarded.push(id); },
      ) as (id: string) => Promise<void>;
      await ask("c1");
      await ask("gone");
      expect(asked).toEqual([{ title: "Discard squad/ana/add-a-note-1?", message: "Its worktree and its commits are deleted.", confirmLabel: "Discard branch" }]);
      expect(discarded).toEqual(answer ? ["c1"] : []);
    }
    expect(PANEL_APP_SOURCE).toContain('action: "review-discard", args: { cardId: cardId, confirm: true }');
  });

  it("sits under Waiting on you, runs a review from its button, and has its styles", () => {
    expect(PANEL_APP_SOURCE).toContain("needsYouMarkup() + reviewQueueMarkup() + renderNextSteps()");
    expect(PANEL_APP_SOURCE).toContain('var rr = ev.target.closest("[data-review-run]");');
    expect(PANEL_APP_SOURCE).toContain('await postJob("review-run", { cardId: cardId }, "review:" + cardId, "work");');
    expect(PANEL_APP_SOURCE).toContain("reviewBusy: {}");
    expect(PANEL_STYLE).toContain(".review-item {");
  });

  it("lets a project be switched to a branch per card in the squad form", () => {
    const helpers = new Function(
      "dirBarMarkup", "DIR_HINTS",
      ["esc", "projectRowsFromFields", "projectsEditorMarkup"].map((name) => extractFunction(PANEL_APP_SOURCE, name)).join("\n") + "\nreturn { projectRowsFromFields: projectRowsFromFields, projectsEditorMarkup: projectsEditorMarkup };",
    )(() => "", {}) as { projectRowsFromFields: (fields: Record<string, string>) => unknown[]; projectsEditorMarkup: (form: unknown) => string };
    const fields = { projId_r0: "web", projName_r0: "", projPath_r0: "/work/web", projIsolate_r0: "worktree", projId_r1: "api", projName_r1: "", projPath_r1: "/work/api" };
    expect(helpers.projectRowsFromFields(fields)).toEqual([
      { uid: "r0", id: "web", name: "", path: "/work/web", isolate: "worktree" },
      { uid: "r1", id: "api", name: "", path: "/work/api", isolate: "" },
    ]);
    const html = helpers.projectsEditorMarkup({ fields });
    expect(html).toContain('<select data-f="projIsolate_r0" aria-label="How cards work in this project"');
    expect(html).toContain('<option value="worktree" selected>Each card on its own branch</option>');
    expect(html).toContain('<select data-f="projIsolate_r1"');
    expect(html.split('<option value="" selected>Cards share the folder</option>')).toHaveLength(2);
  });
});

describe("a card's diff in the review queue", () => {
  const FILE = "app/notes.txt";
  const PATCH = ["diff --git a/app/notes.txt b/app/notes.txt", "index 5626abf..814f4a4 100644", "--- a/app/notes.txt", "+++ b/app/notes.txt", "@@ -1,2 +1,3 @@", " one", "-two", "+<script>2</script>", "+three", ""].join("\n");
  const queue = (patch: Record<string, unknown>, comments: unknown[] = []) => ({
    live: live([item({ comments })], [{ id: "c1", status: "review" }]),
    cardApproveBusy: {}, reviewBusy: {}, discardBusy: {}, diffView: null, diffNotes: {}, diffDraft: null, diffSendBusy: false, ...patch,
  });

  it("numbers the lines a patch adds or keeps as the new file numbers them", () => {
    expect(load({}).diffLines(PATCH)).toEqual([
      { kind: "hunk", text: "@@ -1,2 +1,3 @@" },
      { kind: "ctx", text: " one", line: 1 },
      { kind: "del", text: "-two" },
      { kind: "add", text: "+<script>2</script>", line: 2 },
      { kind: "add", text: "+three", line: 3 },
    ]);
    expect(load({}).diffLines("Binary files a/logo.png and b/logo.png differ\n")).toEqual([]);
  });

  it("offers the diff closed, and says when it is loading or could not be read", () => {
    const closed = load(queue({})).reviewQueueMarkup();
    expect(closed).toContain('<button type="button" class="btn ghost sm" data-review-diff="c1" aria-expanded="false">Diff</button>');
    expect(closed).not.toContain("rdiff");
    expect(load(queue({ diffView: { cardId: "c1", loading: true, open: {} } })).reviewQueueMarkup()).toContain('<div class="rdiff"><p class="dim">Reading the diff…</p></div>');
    expect(load(queue({ diffView: { cardId: "c1", error: "card <c1> has no branch", open: {} } })).reviewQueueMarkup()).toContain('<p class="review-err">card &lt;c1&gt; has no branch</p>');
    expect(load(queue({ diffView: { cardId: "other", loading: true, open: {} } })).reviewQueueMarkup()).not.toContain("rdiff");
  });

  it("shows the open file's patch escaped, with the reviewer's comments and the operator's under their lines", () => {
    const diff = { cardId: "c1", base: "main", branch: "squad/ana/add-a-note-1", revision: "current", files: [{ file: FILE, cut: true, patch: PATCH }, { file: "app/<b>.txt", cut: false, patch: PATCH }], more: 2, fileMaxBytes: 32768, uncommitted: true };
    const html = load(queue(
      { diffView: { cardId: "c1", diff, open: { [FILE]: true } }, diffNotes: { c1: [{ file: FILE, line: 2, body: "Drop the <tag>.", revision: diff.revision }] }, diffDraft: { cardId: "c1", file: FILE, line: 1, body: "Why <one>?" } },
      [{ file: FILE, line: 3, body: "Name <the> note." }, { file: FILE, line: 99, body: "Far below." }, { body: "Overall fine." }],
    )).reviewQueueMarkup();

    expect(html).toContain('data-review-diff="c1" aria-expanded="true">Hide diff</button>');
    expect(html).toContain('data-diff-file="app/notes.txt" aria-expanded="true">app/notes.txt <span class="dim">cut at 32768 bytes</span></button>');
    expect(html).toContain('data-diff-file="app/&lt;b&gt;.txt" aria-expanded="false">app/&lt;b&gt;.txt</button>');
    expect(html).not.toContain("<script>");
    expect(html.split('<div class="rdiff-l ').length - 1).toBe(5);
    expect(html).toContain('<div class="rdiff-l add"><span class="rdiff-n">2</span><button type="button" class="rdiff-add" data-diff-at="app/notes.txt" data-diff-line="2" aria-label="Comment on line 2">+</button><code>+&lt;script&gt;2&lt;/script&gt;</code></div>');
    expect(html).toContain('<div class="rdiff-l del"><span class="rdiff-n"></span><span></span><code>-two</code></div>');
    const order = [
      "<b>Reviewer</b> line 99: Far below.",
      "<code> one</code>",
      '<textarea data-diff-draft="1" rows="2"',
      "<code>-two</code>",
      "<code>+&lt;script&gt;2&lt;/script&gt;</code>",
      '<b>You</b> Drop the &lt;tag&gt;. <button type="button" class="btn link sm" data-diff-note-remove="0">Remove</button>',
      "<code>+three</code>",
      "<b>Reviewer</b> Name &lt;the&gt; note.",
      '<span class="dim">2 more files are not shown.</span>',
      "The worktree holds work that is not committed yet; the next review commits it.",
      '<button type="button" class="btn sm" data-diff-send="c1">Send back with 1 comment</button>',
    ].map((text) => [text, html.indexOf(text)] as const);
    expect(order.filter(([, index]) => index < 0)).toEqual([]);
    expect(order.map(([, index]) => index)).toEqual(order.map(([, index]) => index).sort((a, b) => a - b));
    expect(html).toContain('aria-label="Comment on app/notes.txt line 1">Why &lt;one&gt;?</textarea>');
    expect(html).not.toContain("<b>Reviewer</b> Overall fine.");
  });

  it("reads the diff with the page's read token and sends the comments through card-return", () => {
    expect(PANEL_APP_SOURCE).toContain('"?diff=" + encodeURIComponent(cardId) + squad + "&token=" + encodeURIComponent(SNAPSHOT.readToken || "")');
    expect(PANEL_APP_SOURCE).toContain('action: "card-return", args: { cardId: cardId, comments: notes, diffRevision: revision }');
    expect(PANEL_APP_SOURCE).toContain("if (reviewDiffClick(ev)) return;");
    expect(PANEL_APP_SOURCE).toContain('if (el && el.matches && el.matches("[data-diff-draft]") && state.diffDraft) state.diffDraft.body = el.value;');
    expect(PANEL_APP_SOURCE).toContain("diffView: null, diffNotes: {}, diffDraft: null, diffSendBusy: false");
    expect(PANEL_STYLE).toContain(".rdiff-l.add");
  });
});
