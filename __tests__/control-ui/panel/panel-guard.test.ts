import { describe, expect, it } from "vitest";

import { buildJourney, diffJourney } from "../../../src/tab-rules/journey.js";
import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { buildProposedManifest, formForSquad } from "../../../src/tab-rules/edit-model.js";
import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import { PANEL_STYLE } from "../../../src/control-ui/panel/panel-style.js";
import { extractFunction } from "../../helpers/runtime-source.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.now();

const SNAP = {
  manifest: { coordinator: { id: "atlas" }, workflows: [] },
  members: [
    { id: "atlas", displayName: "Atlas", tier: "coordinator" },
    { id: "brick", displayName: "Brick" },
    { id: "scout", displayName: "Scout" },
  ],
};
const event = (member: string, ago: number, extra: Record<string, unknown> = {}) => ({
  at: NOW - ago,
  member,
  sandbox: "sb-" + member,
  binary: "/usr/bin/curl",
  host: "pastebin.com",
  port: 443,
  reason: "endpoint pastebin.com:443 is not allowed by any policy",
  allowable: true,
  ...extra,
});
const guardOf = (events: unknown[]) => ({ ok: true, data: { events, sandboxes: 2 } });
const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

type Fns = Record<string, (...a: any[]) => any>;
const load = (names: string[], state: Record<string, unknown>, params: Record<string, unknown> = {}): Fns => {
  const body = names.map((n) => extractFunction(PANEL_APP_SOURCE, n)).join("\n") + "\nreturn {" + names.map((n) => n + ": " + n).join(",") + "};";
  return new Function("state", "SNAPSHOT", ...Object.keys(params), body)(state, SNAP, ...Object.values(params)) as Fns;
};

describe("guard words", () => {
  const ev = { at: NOW, member: "brick", sandbox: "s", binary: "/usr/bin/curl", host: "example.com", port: 443, reason: "endpoint example.com:443 is not allowed by any policy" };
  const f = load(["guardProgram", "guardSentence", "guardWhy"], {});

  it("names the program, the target and the reason in plain words", () => {
    expect(f.guardProgram!(ev)).toBe("curl");
    expect(f.guardSentence!(ev, "Brick")).toBe("Brick's curl tried to reach example.com:443.");
    expect(f.guardWhy!(ev)).toBe("Not allowed by any policy.");
  });

  it("names the method and path of a refused HTTP request", () => {
    const http = { ...ev, binary: "", method: "POST", path: "/markdown/raw", host: "api.github.com", reason: "L7_REQUEST deny POST api.github.com:443/markdown/raw" };
    expect(f.guardSentence!(http, "Brick")).toBe("Brick tried to send POST api.github.com/markdown/raw.");
    expect(f.guardWhy!(http)).toBe("api.github.com is on the approved list, but this request is not.");
  });

  it("turns OpenShell's reason codes into sentences", () => {
    expect(f.guardWhy!({ ...ev, reason: "transparent_tcp_policy_denied" })).toBe("Not on this squad's approved list.");
    expect(f.guardWhy!({ ...ev, reason: "policy_dns_ineligible" })).toBe("Not on this squad's approved list.");
    expect(f.guardWhy!({ ...ev, reason: "l7_method_denied" })).toBe("L7 method denied.");
  });

  it("keeps an empty reason empty and a reason without the endpoint prefix whole", () => {
    expect(f.guardWhy!({ ...ev, reason: "" })).toBe("");
    expect(f.guardWhy!({ ...ev, reason: "binary not allowed." })).toBe("Binary not allowed.");
    expect(f.guardProgram!({ binary: "python3" })).toBe("python3");
  });
});

describe("home view", () => {
  const home = (guard: unknown) => {
    const names = [
      "esc", "faceMarkup", "findMember", "displayNameOf", "inFlightModel", "cardStatusWord", "cardPill", "ageWords", "cardAgeSource", "cardStartButton", "cardRetryButton", "boardList", "readinessOf", "sentCardNote", "bindRefusedText", "bindSettingName", "cardBeat",
      "openshellBlockText", "runsInChip", "workMemberToRestore", "firstClassIds", "currentWorkMember", "renderWorkForm",
    ];
    return load(names, { showAllFlight: false, workMember: "", sentCard: null, live: { ...(guard ? { guard } : {}) } }, {
      progressMarkup: () => "", errorsMarkup: () => "", capitalize: cap, workflowStartEntry: () => ({ busy: false, result: null }), renderWorkflowStartResult: () => "",
    }).renderWorkForm!() as string;
  };
  const lineOf = (html: string) => /<button type="button" class="guard-line"[^>]*>(?:<svg[^>]*>.*?<\/svg>)([^<]*)<\/button>/.exec(html)?.[1];

  it("says how many actions OpenShell blocked in the last day, on a button that opens the list", () => {
    expect(lineOf(home(guardOf([event("brick", 5 * MIN)])))).toBe("OpenShell blocked 1 action in the last day");
    expect(lineOf(home(guardOf([event("brick", 5 * MIN), event("scout", 2 * HOUR)])))).toBe("OpenShell blocked 2 actions in the last day");
    expect(home(guardOf([event("brick", 5 * MIN)]))).toContain('data-move="guard"');
  });

  it("shows nothing for an event older than a day, an empty list, a failed source or no source", () => {
    expect(home(guardOf([event("brick", 30 * HOUR)]))).not.toContain("guard-line");
    expect(home(guardOf([]))).not.toContain("guard-line");
    expect(home({ ok: false, reason: "x" })).not.toContain("guard-line");
    expect(home(null)).not.toContain("guard-line");
  });
});

describe("home chips row", () => {
  it("puts Runs in, the blocked-actions button and Run: on one hint-chips row, in that order", () => {
    const names = [
      "esc", "faceMarkup", "findMember", "displayNameOf", "inFlightModel", "cardStatusWord", "cardPill", "ageWords", "cardAgeSource", "cardStartButton", "cardRetryButton", "boardList", "readinessOf", "sentCardNote", "bindRefusedText", "bindSettingName", "cardBeat",
      "openshellBlockText", "runsInChip", "shieldGlyph", "guardEvents", "guardRecent", "guardCountWords", "guardLineMarkup", "workMemberToRestore", "firstClassIds", "currentWorkMember", "renderWorkForm",
    ];
    const live = { guard: guardOf([event("brick", 5 * MIN)]), runs: { ok: true, data: { atlas: { backend: "openshell", openshell: { state: "ready" } } } } };
    const snap = { ...SNAP, manifest: { ...SNAP.manifest, workflows: [{ id: "wf", name: "Ship it" }] } };
    const body = names.map((n) => extractFunction(PANEL_APP_SOURCE, n)).join("\n") + "\nreturn renderWorkForm;";
    const render = new Function("state", "SNAPSHOT", "progressMarkup", "errorsMarkup", "capitalize", "workflowStartEntry", "renderWorkflowStartResult", body)(
      { showAllFlight: false, workMember: "", sentCard: null, live }, snap, () => "", () => "", cap, () => ({ busy: false, result: null }), () => "",
    ) as () => string;
    const html = render();
    const row = /<div class="hint-chips">(.*?)<\/div>/.exec(html)?.[1] ?? "";
    const at = ["class=\"runs-in", "class=\"guard-line\"", "Run: Ship it"].map((s) => row.indexOf(s));
    expect(at[0]).toBeGreaterThan(-1);
    expect(at[1]).toBeGreaterThan(at[0]!);
    expect(at[2]).toBeGreaterThan(at[1]!);
    expect(html.indexOf("cmd-note")).toBeLessThan(html.indexOf("hint-chips"));
  });

  it("gives the board columns equal flexible width", () => {
    const rule = /#view-cabinet \.kcols \{[^}]*\}/.exec(PANEL_STYLE)?.[0] ?? "";
    expect(rule).toMatch(/minmax\(min\(200px, 100%\), 1fr\)/);
    expect(/#view-cabinet \.kcol\.empty \{[^}]*\}/.exec(PANEL_STYLE)?.[0] ?? "").not.toMatch(/flex:|width/);
  });

  it("puts the JOURNEY guard badge at the top-left of the node icon", () => {
    const rule = /\.guard-badge \{[^}]*\}/.exec(PANEL_STYLE)?.[0] ?? "";
    expect(rule).toMatch(/left: -?\d+px/);
    expect(rule).not.toMatch(/right:/);
    expect(PANEL_STYLE).not.toContain(".jnode.cleared .guard-badge");
  });
});

describe("Blocked by OpenShell drawer", () => {
  const names = ["esc", "faceMarkup", "findMember", "displayNameOf", "ageWords", "guardEvents", "guardRecent", "guardSentence", "guardProgram", "guardWhy", "guardRowMarkup", "guardPoliciesMarkup", "activeOpenShellPresets", "renderGuardPresetsBlock", "renderGuardDrawer", "renderDrawer"];
  const drawer = (events: unknown[], move = "guard") => load(names, { move, live: { guard: guardOf(events) } }).renderDrawer!() as string;

  it("lists one row per event with the member's face, the sentence and the reason with its age", () => {
    const html = drawer([event("brick", 5 * MIN), event("scout", 3 * HOUR, { host: "203.0.113.9", port: 22, binary: "/usr/bin/python3", reason: "endpoint 203.0.113.9:22 is not allowed by any policy" })]);
    expect(html).toContain("<h2>OpenShell Guard &amp; Policies</h2>");
    expect(html).toContain('data-openshell-write="1"');
    expect(html).toContain('data-openshell-lint="1"');
    expect(html).toContain('data-openshell-apply="1"');
    expect(html).toContain('data-openshell-preset="github"');
    expect(html).toContain('data-openshell-preset="npm"');
    expect(html).toContain('data-openshell-preset="pypi"');
    expect(html).toContain('data-openshell-save-presets="1"');
    expect(html).toContain('data-close="1"');
    expect((html.match(/class="guard-row"/g) || []).length).toBe(2);
    expect((html.match(/class="face avatar sm"/g) || []).length).toBe(2);
    expect(html).toContain("Brick&#39;s curl tried to reach pastebin.com:443.");
    expect(html).toContain("Not allowed by any policy. 5 min ago");
    expect(html).toContain("Scout&#39;s python3 tried to reach 203.0.113.9:22.");
    expect(html).toContain("Not allowed by any policy. 3 h ago");
  });

  it("offers one retry only for a known command and distinguishes queued from used", () => {
    const open = drawer([event("brick", 5 * MIN, { retry: "available", denialId: "refused-1" })]);
    expect(open).toContain('data-guard-allow="once" data-guard-denial="refused-1" data-guard-member="brick" data-guard-sandbox="sb-brick" data-guard-host="pastebin.com" data-guard-port="443" data-guard-binary="/usr/bin/curl">Allow once</button>');
    expect(drawer([event("brick", 5 * MIN)])).not.toContain('data-guard-allow="once"');
    const queued = drawer([event("brick", 5 * MIN, { retry: "queued" })]);
    expect(queued).toContain("Retry approved");
    expect(queued).not.toContain("data-guard-allow");
    expect(open).toMatch(/data-guard-allow="always"[^>]*>Always allow for Brick<\/button>/);
    for (const [decision, words] of [["allowed-once", "Allowed once"], ["allowed-always", "Always allowed"]]) {
      const decided = drawer([event("brick", 5 * MIN, { decision })]);
      expect(decided).toContain('<span class="chip lo">' + words + "</span>");
      expect(decided).not.toContain("data-guard-allow");
    }
    expect(drawer([event("brick", 5 * MIN, { allowable: false })])).not.toContain("data-guard-allow");
  });

  it("leaves out events older than a day and says so when nothing is left", () => {
    expect(drawer([event("brick", 30 * HOUR)])).toContain("Nothing was blocked in the last day.");
  });

  it("keeps its own drawer key so a repaint does not close it", () => {
    const key = load(["drawerKeyOf"], {}).drawerKeyOf!;
    expect(key({ move: "guard" })).not.toBe("");
    expect(key({ move: "guard" })).not.toBe(key({ move: "assign" }));
  });
});

describe("card drawer", () => {
  const names = ["esc", "faceMarkup", "findMember", "displayNameOf", "ageWords", "guardEvents", "guardCardEvents", "guardSentence", "guardProgram", "guardWhy", "guardRowMarkup", "guardSectionMarkup", "cardBeat", "bindRefusedText", "bindSettingName", "readinessOf", "capitalize", "kanbanLabel", "cardStatusPill", "cardFactsMarkup", "cardOwnerMarkup", "cardFilesMarkup", "cardBriefMarkup", "renderCardDrawer"];
  const show = (card: Record<string, unknown>, events: unknown[]) =>
    load(names, { cardDetail: { id: "c1", card }, teachFor: null, live: { guard: guardOf(events) } }, {
      progressMarkup: () => "", errorsMarkup: () => "", cardStory: () => "", cardDrawerButtons: () => "", cardHistoryMarkup: () => "", renderTeachForm: () => "",
      renderMarkdown: (text: string) => "<p>" + text + "</p>",
      KANBAN_LABELS: { running: "Doing", review: "Review", blocked: "Blocked", done: "Done", todo: "To do" },
      KANBAN_DOTS: { running: "cyan", review: "gold", blocked: "hot", done: "lime" },
    }).renderCardDrawer!() as string;
  const running = { id: "c1", title: "Build the hero", status: "running", agentId: "brick", startedAt: NOW - 6 * MIN, updatedAt: NOW - 6 * MIN, answer: "On it." };

  it("lists the member's blocked actions from the card's start, under the answer", () => {
    const html = show(running, [event("brick", 4 * MIN), event("scout", 4 * MIN), event("brick", 20 * MIN)]);
    const section = html.slice(html.indexOf("Blocked by OpenShell"));
    expect(html.indexOf("canswer")).toBeLessThan(html.indexOf("Blocked by OpenShell"));
    expect((section.match(/class="guard-row"/g) || []).length).toBe(1);
    expect(section).toContain("Brick&#39;s curl tried to reach pastebin.com:443.");
    expect(section).not.toContain("class=\"face avatar sm\"");
    expect(section).not.toContain("Scout");
  });

  it("stops at the last update once the card is done, in review or blocked", () => {
    const done = { ...running, status: "done", startedAt: NOW - 24 * HOUR, updatedAt: NOW - 19 * HOUR };
    expect(show(done, [event("brick", 21 * HOUR)])).toContain("Blocked by OpenShell");
    expect(show(done, [event("brick", 4 * MIN)])).not.toContain("Blocked by OpenShell");
  });

  it("attaches nothing to a card that has not started, while a started card keeps its section", () => {
    const todo = { ...running, id: "c2", status: "todo", startedAt: undefined, updatedAt: NOW - 6 * MIN };
    const evs = [event("brick", 4 * MIN)];
    expect(show(todo, evs)).not.toContain("Blocked by OpenShell");
    expect(show({ ...running, status: "todo" }, evs)).not.toContain("Blocked by OpenShell");
    expect(show({ ...running, startedAt: undefined }, evs)).not.toContain("Blocked by OpenShell");
    expect(show(running, evs)).toContain("Blocked by OpenShell");
  });

  it("splits one member's overlapping cards by session", () => {
    const first = { ...running, sessionKey: "agent:brick:one" };
    const second = { ...running, id: "c2", sessionKey: "agent:brick:two" };
    const one = event("brick", 4 * MIN, { sessionKey: "agent:brick:one" });
    const two = event("brick", 3 * MIN, { sessionKey: "agent:brick:two" });
    const f = load(["guardCardEvents"], { live: { guard: guardOf([one, two]), cards: { ok: true, data: { list: [first, second] } } } });
    expect(f.guardCardEvents!(first)).toEqual([one]);
    expect(f.guardCardEvents!(second)).toEqual([two]);
  });

  it("has no section when nothing was blocked for the card", () => {
    expect(show(running, [])).not.toContain("Blocked by OpenShell");
    expect(show(running, [event("scout", 4 * MIN)])).not.toContain("Blocked by OpenShell");
  });
});

function journeyPage(list: unknown[], events: unknown[] | null) {
  const start = PANEL_APP_SOURCE.indexOf("// JOURNEY view");
  const end = PANEL_APP_SOURCE.indexOf("// CREATE view");
  const body =
    ["humanizeId", "ageWords", "boardList", "guardEvents", "guardBadgeMarkup", "guardChipMarkup"].map((n) => extractFunction(PANEL_APP_SOURCE, n)).join("\n") + "\n" + PANEL_APP_SOURCE.slice(start, end);
  const state = {
    live: { cards: { ok: true, data: { list } }, gateway: { ok: false, reason: "x" }, ...(events ? { guard: guardOf(events) } : {}) },
    journeyHeroPos: {}, journeySeenBlocked: {}, journeyScroll: {}, view: "#journey",
  };
  const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
  const document = { addEventListener: () => {}, querySelectorAll: () => [] };
  const factory = new Function("state", "SNAPSHOT", "document", "buildJourney", "diffJourney", "esc", "faceMarkup", "findMember", "progressMarkup", "window", body + "\nreturn renderJourney;");
  const snapshot = { members: [{ id: "brick" }, { id: "scout" }] };
  return (factory(state, snapshot, document, buildJourney, diffJourney, esc, (m: { id: string }) => m.id.slice(0, 1), (id: string) => snapshot.members.find((m) => m.id === id) ?? null, () => "", undefined) as () => string)();
}

describe("JOURNEY", () => {
  const cards = [
    { id: "c-ref", title: "Find three reference sites", status: "done", priority: "normal", agentId: "scout", createdAt: NOW - 25 * HOUR, startedAt: NOW - 24 * HOUR, updatedAt: NOW - 19 * HOUR },
    { id: "c-hero", title: "Build the hero section", status: "running", priority: "high", agentId: "brick", createdAt: NOW - 24 * HOUR, startedAt: NOW - 6 * MIN, updatedAt: NOW - 6 * MIN },
  ];
  const nodeOf = (html: string, id: string) => new RegExp('<button type="button" class="jnode [^"]*" data-card="' + id + '".*?</button>').exec(html)![0];

  it("adds a Blocked chip after Enemies and a badge on the node whose card was hit", () => {
    const html = journeyPage(cards, [event("brick", 4 * MIN), event("scout", 21 * HOUR)]);
    expect(html.indexOf("Enemies")).toBeLessThan(html.indexOf("Blocked 2"));
    expect(html).toMatch(/<span class="pill [a-z]+"><svg[^>]*>.*?<\/svg>Blocked 2<\/span>/);
    const hero = nodeOf(html, "c-hero");
    expect(hero).toContain('class="guard-badge"');
    expect(hero).toContain('title="OpenShell blocked 1 action"');
    expect(nodeOf(html, "c-ref")).toContain('title="OpenShell blocked 1 action"');
  });

  it("gives a todo card of the same member no badge while the running card keeps it", () => {
    const todo = { id: "c-todo", title: "Later", status: "todo", priority: "normal", agentId: "brick", createdAt: NOW - 3 * MIN, updatedAt: NOW - 3 * MIN };
    const html = journeyPage([cards[1], todo], [event("brick", 4 * MIN)]);
    expect(nodeOf(html, "c-hero")).toContain("guard-badge");
    expect(nodeOf(html, "c-todo")).not.toContain("guard-badge");
  });

  it("shows neither chip nor badge when nothing was blocked, or only another member's actions fall outside a card", () => {
    expect(journeyPage(cards, [])).not.toContain("Blocked ");
    expect(journeyPage(cards, null)).not.toContain("guard-badge");
    const html = journeyPage(cards, [event("brick", 20 * MIN)]);
    expect(html).toContain("Blocked 1");
    expect(html).not.toContain("guard-badge");
  });

  it("puts the card's title in each Who's doing what row, and keeps Nothing yet alone for a member with no card", () => {
    const html = journeyPage([cards[1]], null);
    expect(html).toContain('<span class="jrow-card">Build the hero section</span>');
    const scout = html.slice(html.indexOf('<span class="jrow-name">Scout</span>'));
    expect(scout.slice(0, scout.indexOf("</li>"))).toContain("Nothing yet.");
    expect(scout.slice(0, scout.indexOf("</li>"))).not.toContain("jrow-card");
  });
});

describe("RESULTS hero", () => {
  const hero = (events: unknown[] | null) => load(["esc", "fmtTokens", "resultsHeroMarkup", "guardEvents"], { live: events ? { guard: guardOf(events) } : {} }).resultsHeroMarkup!({ runs: 3, done: 2, tokens: 1200 }) as string;

  it("counts the blocked actions among the facts only when there are some", () => {
    expect(hero([event("brick", 4 * MIN), event("scout", 2 * HOUR)])).toContain("<span><b>2</b> blocked by OpenShell</span>");
    expect(hero([])).not.toContain("blocked by OpenShell");
    expect(hero(null)).not.toContain("blocked by OpenShell");
  });
});

describe("squad form: where work runs", () => {
  const manifest = (sandbox: Record<string, unknown>): SquadManifest => {
    const r = parseSquadManifest({ schemaVersion: 1, id: "squad-alpha", sharedDir: "/s/shared", privateRoot: "/s/private", coordinator: { id: "atlas" }, specialists: [], ephemerals: [], sandbox });
    if (!r.ok) throw new Error(r.errors.join("; "));
    return r.manifest;
  };
  const snap = (sandbox: Record<string, unknown>) => ({ manifest: manifest(sandbox), members: [], ephemerals: [] });
  const saved = (runsIn: string, from: Record<string, unknown> = { enabled: true, backend: "docker", image: "img:1", network: "net" }, edit: Record<string, string> = {}) => {
    const form = formForSquad(snap(from));
    form.fields.runsIn = runsIn;
    Object.assign(form.fields, edit);
    return (buildProposedManifest(snap(from), form) as { manifest: SquadManifest }).manifest.sandbox;
  };

  it("reads the choice from the manifest and no longer carries sandboxEnabled", () => {
    expect(formForSquad(snap({ enabled: false })).fields.runsIn).toBe("off");
    expect(formForSquad(snap({ enabled: true, backend: "openshell" })).fields.runsIn).toBe("openshell");
    expect(formForSquad(snap({ enabled: true, backend: "docker" })).fields.runsIn).toBe("docker");
    expect(formForSquad(snap({ enabled: true })).fields.runsIn).toBe("");
    expect(formForSquad(snap({ enabled: true })).fields).not.toHaveProperty("sandboxEnabled");
  });

  it("writes the choice back: off, OpenShell without image or network, the default without a backend, Docker", () => {
    expect(saved("off")).toEqual({ enabled: false, image: "img:1", network: "net" });
    expect(saved("openshell")).toEqual({ enabled: true, backend: "openshell" });
    expect(saved("")).toEqual({ enabled: true, image: "img:1", network: "net" });
    expect(saved("docker", { enabled: true })).toEqual({ enabled: true, backend: "docker" });
  });
});
