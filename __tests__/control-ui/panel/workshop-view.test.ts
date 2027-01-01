import { parseHTML } from "linkedom";
import { describe, expect, it, vi } from "vitest";

import { workshopMarkup } from "../../../src/control-ui/data/views/workshop-view.js";
import { renderPanelHtml } from "../../../src/control-ui/panel/panel-html.js";
import type { WorkshopItem, WorkshopProposalItem, WorkshopSuggestionItem } from "../../../src/workshop/workshop-items.js";
import { loadTab, tabFn } from "../../helpers/tab-script.js";

const proposal = (over: Partial<WorkshopProposalItem> = {}): WorkshopProposalItem => ({
  id: "proposal:ship",
  source: "proposal",
  kind: "proposal",
  title: "Ship a change",
  why: ["Add a review step."],
  evidence: [],
  workflowId: "ship",
  replaces: true,
  submittedBy: "quill",
  submittedAt: "2026-12-23T10:05:09.000Z",
  errors: [],
  workflow: { id: "ship", steps: [{ id: "build", title: "Build", runner: "brick" }] } as never,
  diff: ["--- workflow ship in the squad", "+++ workflow ship in this item", "@@ -4,3 +4,4 @@", '       "id": "build",', '-      "runner": "brick"', '+      "runner": "<quill>"'],
  digest: "0123456789abcdef",
  ...over,
});

const signal = (over: Partial<WorkshopSuggestionItem> = {}): WorkshopSuggestionItem => ({
  id: "sent-back-step:ship:build",
  source: "suggestion",
  kind: "sent-back-step",
  title: "Ship a change: step build sent back 2 times",
  why: ["Step build (brick) was sent back 2 times across 2 runs."],
  evidence: ["c1", "c2"],
  targetWorkflowId: "ship",
  draftInstruction: 'Revise "ship" after step "build".',
  workflowId: "ship",
  replaces: true,
  errors: [],
  diff: [],
  digest: "0123456789abcdef",
  ...over,
});

describe("squad suggestions in the Workshop view", () => {
  const fit = {
    id: "squad:host-agent-fit:researcher:scout",
    kind: "host-agent-fit" as const,
    title: "Add Scout (scout) as the squad's researcher",
    why: ["No member of the squad fills the researcher role."],
    evidence: ["skill deep-research (scout)"],
    agent: { id: "scout", slot: "researcher" as const, skill: "deep-research" },
  };
  const idle = {
    id: "squad:idle-member:quill",
    kind: "idle-member" as const,
    title: "quill has not run in 20 days",
    why: ["Its last recorded run ended on 2026-12-03; other members have run in the last 14 days."],
    evidence: ["last run 2026-12-03T12:00:00.000Z"],
    member: { id: "quill", lastRunAt: 1 },
  };

  it("shows a host agent with its reason and the button that opens the Existing-agent form on it", () => {
    const html = workshopMarkup([], [], "propose", [fit]);
    expect(html).toContain('<p class="ws-count"><b>1</b> item to review</p>');
    expect(html).toContain('<section class="panel ws-item" data-ws-item="squad:host-agent-fit:researcher:scout">');
    expect(html).toContain('<span class="ws-kind">host-agent-fit</span><h2>Add Scout (scout) as the squad&#39;s researcher</h2>');
    expect(html).toContain('<ul class="ws-why"><li>No member of the squad fills the researcher role.</li></ul>');
    expect(html).toContain('<p class="dim ws-evidence">Rests on: skill deep-research (scout)</p>');
    expect(html).toContain(
      '<div class="ws-actions"><button type="button" class="btn" data-goto="/add=host:scout?role=researcher">Add to the squad</button><button type="button" class="btn danger" data-ws-discard="squad:host-agent-fit:researcher:scout">Discard</button></div>',
    );
    expect(html).not.toContain("data-ws-apply");
  });

  it("shows an idle member with the button that opens it, after the workflow items", () => {
    const html = workshopMarkup([signal()], [], "propose", [idle]);
    expect(html).toContain("<b>2</b> items to review");
    expect(html).toContain('<span class="ws-kind">Idle member</span><h2>quill has not run in 20 days</h2>');
    expect(html).toContain('<button type="button" class="btn" data-goto="/node=quill">Open quill</button>');
    expect(html.indexOf('data-ws-item="sent-back-step:ship:build"')).toBeLessThan(html.indexOf('data-ws-item="squad:idle-member:quill"'));
  });

  it("escapes what a suggestion carries", () => {
    const html = workshopMarkup([], [], "propose", [{ ...fit, id: 'squad:x"><script>', title: "<b>bold</b>", agent: { ...fit.agent, id: 'a"b/c' } }]);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>bold</b>");
    expect(html).toContain('data-goto="/add=host:a%22b%2Fc?role=researcher"');
  });
});

describe("the Workshop view's markup", () => {
  it("renders a mechanical signal with evidence, Ask coordinator to draft, and Discard (no Apply or fake diff)", () => {
    const html = workshopMarkup([signal()], [], "propose");
    expect(html).toContain('<section class="panel ws-item" data-ws-item="sent-back-step:ship:build">');
    expect(html).toContain('<span class="ws-kind">Sent back</span><h2>Ship a change: step build sent back 2 times</h2>');
    expect(html).toContain('<p class="dim ws-meta">updates workflow ship</p>');
    expect(html).toContain('<ul class="ws-why"><li>Step build (brick) was sent back 2 times across 2 runs.</li></ul>');
    expect(html).toContain('<p class="dim ws-evidence">Rests on: c1, c2</p>');
    expect(html).toMatch(/<button type="button" class="btn" data-ws-draft="sent-back-step:ship:build" data-ws-digest="[a-f0-9]{16}">Ask coordinator to draft<\/button>/);
    expect(html).toContain('<button type="button" class="btn danger" data-ws-discard="sent-back-step:ship:build">Discard</button>');
    expect(html).not.toContain("data-ws-apply");
    expect(html).not.toContain("ws-diff");
    expect(html).not.toContain("ws-same");
    expect(html).toContain('<p class="ws-count"><b>1</b> item to review</p>');
  });

  it("renders temporary-path and new-project signals cleanly", () => {
    const tmpHtml = workshopMarkup([
      signal({ id: "workflow-tmp-path:ship", kind: "workflow-tmp-path", title: "Ship: replace temporary paths" }),
    ], [], "propose");
    expect(tmpHtml).toContain('<span class="ws-kind">Temporary paths</span>');

    const newHtml = workshopMarkup([
      signal({
        id: "project-check-new:app",
        kind: "project-check",
        title: "App: draft a workflow",
        targetWorkflowId: undefined,
        project: "app",
        workflowId: "",
        replaces: false,
      }),
    ], [], "propose");
    expect(newHtml).toContain('<span class="ws-kind">Project check</span>');
    expect(newHtml).toContain('<p class="dim ws-meta">new workflow brief · project app</p>');
  });

  it("shows a pending proposal with its diff, step cards, Apply and Discard buttons", () => {
    const html = workshopMarkup([proposal()], [], "propose");
    expect(html).toContain('<section class="panel ws-item" data-ws-item="proposal:ship">');
    expect(html).toContain('<span class="ws-kind">Proposal</span><h2>Ship a change</h2>');
    expect(html).toContain("workflow ship · 1 step · changes a workflow the squad has · proposed by quill on 2026-12-23 10:05 UTC");
    expect(html).toContain('<pre class="ws-diff" tabindex="0" aria-label="Changes to workflow ship">');
    expect(html).toContain('<span class="ws-l ws-file">--- workflow ship in the squad</span><span class="ws-l ws-file">+++ workflow ship in this item</span><span class="ws-l ws-hunk">@@ -4,3 +4,4 @@</span>');
    expect(html).toContain('<span class="ws-l ws-same">       &quot;id&quot;: &quot;build&quot;,</span>');
    expect(html).toContain('<span class="ws-l ws-del">-      &quot;runner&quot;: &quot;brick&quot;</span>');
    expect(html).toContain('<span class="ws-l ws-add">+      &quot;runner&quot;: &quot;&lt;quill&gt;&quot;</span>');
    expect(html).toContain('<button type="button" class="btn" data-ws-apply="proposal:ship" data-ws-digest="0123456789abcdef">Apply</button>');
    expect(html).toContain('<button type="button" class="btn danger" data-ws-discard="proposal:ship" data-ws-digest="0123456789abcdef">Discard</button>');
  });

  it("names who proposed a proposal and when, and says a new workflow is new", () => {
    const html = workshopMarkup(
      [proposal({ id: "proposal:notes-pass", title: "Notes pass", workflowId: "notes-pass", replaces: false, submittedBy: "quill", submittedAt: "2026-12-23T10:05:09.000Z" })],
      [],
      "propose",
    );
    expect(html).toContain('<span class="ws-kind">Proposal</span><h2>Notes pass</h2>');
    expect(html).toContain("workflow notes-pass · 1 step · new workflow · proposed by quill on 2026-12-23 10:05 UTC");
    expect(html).toContain('aria-label="New workflow notes-pass"');
    expect(html).not.toContain("Rests on:");
  });

  it("disables Apply for invalid proposals and allows a saved pending proposal to finish", () => {
    const broken = workshopMarkup([proposal({ errors: ['step draft: runner "ghost" is not a member'] })], [], "propose");
    expect(broken).toContain('<ul class="errs ws-errors"><li>step draft: runner &quot;ghost&quot; is not a member</li></ul>');
    expect(broken).not.toContain("data-ws-apply");
    expect(broken).toContain("data-ws-discard");
    const saved = workshopMarkup([proposal({ diff: [] })], [], "propose");
    expect(saved).toContain('<p class="dim ws-same">The same as the workflow the squad has now.</p>');
    expect(saved).toContain('data-ws-apply="proposal:ship"');
  });

  it("escapes agent-written text", () => {
    const html = workshopMarkup([signal({ id: 'x"><script>', title: "<b>bold</b>", why: ["<img src=x>"], evidence: ["<i>"] })], ["<u>note</u>"], "propose");
    expect(html).not.toMatch(/<script>|<b>bold|<img|<i>|<u>/);
    expect(html).toContain("&lt;b&gt;bold&lt;/b&gt;");
    expect(html).toContain('<p class="dim ws-note">&lt;u&gt;note&lt;/u&gt;</p>');
  });

  it("says the mode, the sources it could not read, and when nothing waits", () => {
    const empty = workshopMarkup([], ["board crew was not read: closed"], "propose");
    expect(empty).toContain('<p class="dim ws-mode">Mode: propose. Coordinator workflows save automatically. Other submissions and approval removals wait here.</p>');
    expect(empty).toContain('<p class="dim ws-note">board crew was not read: closed</p>');
    expect(empty).toContain('<p class="dim ws-empty">Nothing to review.');
    expect(empty).not.toContain("ws-count");
    expect(workshopMarkup([], [], "auto")).toContain("Mode: auto. Workflows save automatically. Approval removals and suggestions wait here.");
    expect(workshopMarkup([signal(), signal({ id: "b" })], [], "auto")).toContain("<b>2</b> items to review");
  });
});

const render = (workshop: unknown, extra: Record<string, unknown> = {}, snapshot: unknown = { squad: { id: "crew" } }): string =>
  (tabFn("state", "SNAPSHOT", "JOB_LABELS", "progressMarkup", "return renderWorkshop;")({ workshop, ...extra }, snapshot, {}, () => "") as () => string)();
const READING = '<p class="dim">Reading the Workshop…</p>';

describe("the Workshop view in the tab", () => {
  it("is a view of its own under Workflows' Tier-2 sub-tabs", () => {
    const html = renderPanelHtml({ configured: true, team: { name: "T" }, squads: [] } as never);
    expect(html).toContain('<a href="#workflows">Workflows</a>');
    expect(html).toContain('<a href="#cabinet">Board</a>');
    expect(html).toContain('<section class="view" id="view-workflows" hidden></section><section class="view" id="view-workshop" hidden></section>');
    const snap = {
      configured: true,
      nonce: "n1",
      readToken: "tok-1",
      squad: { id: "crew" },
      team: { name: "Crew" },
      squads: [{ id: "crew", name: "Crew" }],
      manifest: { id: "crew", coordinator: { id: "lead" }, specialists: [], ephemerals: [] },
      members: [{ id: "lead", displayName: "Lead", tier: "coordinator" }],
      ephemerals: [],
      doctor: [],
      scopes: [],
    };
    const tab = loadTab({ SNAPSHOT: snap, fetch: () => new Promise(() => {}) });
    const parsed = parseHTML(renderPanelHtml(snap as never, { version: "test", commit: "test", builtAt: "test" } as never));
    tab.document.body.innerHTML = parsed.document.body.innerHTML;
    expect(tab.VIEWS).toContain("#workflows");
    expect(tab.VIEWS).toContain("#workshop");
    expect(tab.VIEWS).toContain("#cabinet");
    tab.state.view = "#workshop";
    tab.state.workshop = { squad: "crew", html: '<section class="panel ws-item">Ready</section>', error: "" };
    expect(tab.renderTier2Bar("workflows")).toContain("Workshop");
    tab.render();
    const workshopEl = tab.document.getElementById("view-workshop");
    expect(workshopEl.hidden).toBe(false);
    expect(workshopEl.innerHTML).toContain("ws-item");
  });

  it("says it is reading until the list arrives, also after another squad is picked", () => {
    expect(render(null)).toBe(READING);
    expect(render({ squad: "crew", loading: true, html: "" })).toBe(READING);
    expect(render({ squad: "other", html: "LIST", error: "" })).toBe(READING);
    expect(render({ squad: "crew", html: "LIST", error: "" }, {}, { configured: false })).toBe(READING);
  });

  it("shows the host's markup under a Refresh button", () => {
    const html = render({ squad: "crew", html: '<section class="panel ws-item"></section>', error: "" });
    expect(html).toContain('<button type="button" class="quiet" data-ws-refresh="1">Refresh</button>');
    expect(html).toContain('<div class="ws-list"><section class="panel ws-item"></section></div>');
  });

  it("keeps the list on screen, marked busy, while an action or a re-read runs", () => {
    for (const waiting of [{ busy: true }, { loading: true }]) {
      const html = render({ squad: "crew", html: "LIST", error: "", ...waiting });
      expect(html).toContain('<div class="ws-list" aria-busy="true">LIST</div>');
      expect(html).toContain('data-ws-refresh="1" disabled>Refresh</button>');
    }
  });

  it("shows why the list could not be read and why an action was refused, escaped", () => {
    const unread = render({ squad: "crew", html: "", error: "<b>ledger closed</b>" });
    expect(unread).toContain("&lt;b&gt;ledger closed&lt;/b&gt;");
    expect(unread).not.toContain("<b>ledger closed</b>");
    const refused = render({ squad: "crew", html: "LIST", error: "" }, { errors: ["<i>changed</i> since it was shown"], errorsAt: "workshop" });
    expect(refused).toContain('<ul class="errs"><li>&lt;i&gt;changed&lt;/i&gt; since it was shown</li></ul>');
    expect(render({ squad: "crew", html: "LIST", error: "" }, { errors: ["elsewhere"], errorsAt: "drawer" })).not.toContain("elsewhere");
  });

  it("updates skill changes without rebuilding an unchanged proposal diff", () => {
    const make = tabFn("viewHead", "workshopViewMarkup", "renderSkillChangesStrip", "skillBlockKept", "restoreSkillBlock", "renderTier2Bar", "return renderWorkshopInto;");
    let markup = "<p>one</p>";
    let skills = "<p>Skill changes</p>";
    const into = make(() => "<header></header>", () => markup, () => skills, vi.fn(), vi.fn(), () => "") as (el: unknown) => void;
    const part = () => ({ writes: 0, html: "", set innerHTML(value: string) { this.writes++; this.html = value; } });
    const parts = { ".ws-header": part(), ".ws-content": part(), ".ws-skill-changes": part() };
    const el = {
      writes: 0,
      firstChild: null as unknown,
      querySelector: (selector: keyof typeof parts) => parts[selector],
      set innerHTML(_value: string) {
        this.writes += 1;
        this.firstChild = {};
        for (const selector of Object.keys(parts) as Array<keyof typeof parts>) parts[selector] = part();
      },
    };
    into(el);
    into(el);
    expect(el.writes).toBe(1);
    expect(parts[".ws-header"].html).toBe("<header></header>");
    expect(parts[".ws-content"].html).toBe("<p>one</p>");
    expect(parts[".ws-skill-changes"].html).toBe(skills);
    skills = "<p>New skill change</p>";
    into(el);
    expect(parts[".ws-skill-changes"].html).toBe(skills);
    expect(parts[".ws-content"].writes).toBe(1);
    markup = "<p>two</p>";
    into(el);
    expect(parts[".ws-content"].writes).toBe(2);
    el.firstChild = null;
    into(el);
    expect(el.writes).toBe(2);
    expect(parts[".ws-content"].html).toBe(markup);
  });
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function page() {
  const state: Record<string, any> = { view: "#workshop", workshop: null, sentTimers: [] };
  const SNAPSHOT: Record<string, any> = { squad: { id: "crew" }, nonce: "n" };
  const reads: Array<(body: unknown) => void> = [];
  const posts: Array<{ sent: unknown[]; answer: (body: unknown) => void }> = [];
  const noop = () => {};
  const source =
    "var CATALOG_GEN = 0;\nvar CATALOG_LOADING = false;\nvar PROG = {};\nvar JOB_LABELS = {};\nreturn { view: workshopViewMarkup, act: workshopAct, enterSquad: enterSquad };";
  const api = tabFn("state", "SNAPSHOT", "fetch", "postJob", "recordsUrl", "render", "newDashboardDesigner", "clearErrors", "applySkin", "refreshTitle", "go", "poll", "progressMarkup", source)(
    state,
    SNAPSHOT,
    () => new Promise((resolve) => reads.push((body) => resolve({ json: async () => body }))),
    (...sent: unknown[]) => new Promise((resolve) => posts.push({ sent, answer: resolve })),
    (query: string) => query,
    noop,
    () => ({}),
    noop,
    noop,
    noop,
    (view: string) => {
      state.view = view;
    },
    noop,
    () => "",
  ) as { view: () => string; act: (action: string, id: string, digest: string) => Promise<void>; enterSquad: () => void };
  /** What a squad switch does: the snapshot swap, enterSquad(), then the view the operator opens. */
  const pick = (squad: string, view = "#fight") => {
    SNAPSHOT.squad = { id: squad };
    api.enterSquad();
    state.view = view;
  };
  const answer = async (body: unknown) => {
    reads.at(-1)!(body);
    await tick();
    await tick();
  };
  return { reads, posts, api, pick, answer };
}

describe("the Workshop view across squads and actions", () => {
  it("reads the list again when the squad was switched while it was loading", async () => {
    const p = page();
    expect(p.api.view()).toBe(READING);
    p.pick("other");
    await p.answer({ ok: true, html: "CREW" });
    p.pick("crew", "#workshop");
    expect(p.api.view()).toBe(READING);
    expect(p.reads).toHaveLength(2);
    await p.answer({ ok: true, html: "FRESH" });
    expect(p.api.view()).toContain('<div class="ws-list">FRESH</div>');
  });

  it("is usable again when the squad was switched while an action was posting", async () => {
    const p = page();
    p.api.view();
    await p.answer({ ok: true, html: "LIST" });
    void p.api.act("workshop-item-discard", "skill-slot:x", "");
    expect(p.api.view()).toContain('data-ws-refresh="1" disabled>Refresh</button>');
    p.pick("other");
    p.posts[0]!.answer(null);
    await tick();
    p.pick("crew", "#workshop");
    expect(p.api.view()).toBe(READING);
    expect(p.reads).toHaveLength(2);
    await p.answer({ ok: true, html: "LIST" });
    expect(p.api.view()).toContain('data-ws-refresh="1">Refresh</button>');
  });

  it("posts an action once while it is in flight, then reads the list again", async () => {
    const p = page();
    p.api.view();
    await p.answer({ ok: true, html: "LIST" });
    void p.api.act("workshop-item-apply", "skill-slot:x", "0123456789abcdef");
    void p.api.act("workshop-item-apply", "skill-slot:x", "0123456789abcdef");
    expect(p.posts.map((post) => post.sent)).toEqual([
      ["workshop-item-apply", { id: "skill-slot:x", digest: "0123456789abcdef" }, "workshop:skill-slot:x", "workshop"],
    ]);
    expect(p.api.view()).toContain('<div class="ws-list" aria-busy="true">LIST</div>');
    p.posts[0]!.answer({ ok: true });
    await tick();
    expect(p.reads).toHaveLength(2);
    expect(p.api.view()).toContain('<div class="ws-list" aria-busy="true">LIST</div>');
    await p.answer({ ok: true, html: "NEXT" });
    expect(p.api.view()).toContain('<div class="ws-list">NEXT</div>');
  });

  it("frees the buttons and keeps the list when an action is refused", async () => {
    const p = page();
    p.api.view();
    await p.answer({ ok: true, html: "LIST" });
    void p.api.act("workshop-item-discard", "skill-slot:x", "");
    expect(p.posts[0]!.sent).toEqual(["workshop-item-discard", { id: "skill-slot:x" }, "workshop:skill-slot:x", "workshop"]);
    p.posts[0]!.answer(null);
    await tick();
    expect(p.reads).toHaveLength(1);
    expect(p.api.view()).toContain('<div class="ws-list">LIST</div>');
    expect(p.api.view()).toContain('data-ws-refresh="1">Refresh</button>');
  });
});
