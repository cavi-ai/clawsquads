import { describe, expect, it } from "vitest";

import { loadTab, type TabScope } from "../../helpers/tab-script.js";

function squadSnapshot(id: string, extra: Record<string, unknown> = {}) {
  return {
    configured: true, nonce: "n", readToken: "t",
    squad: { id, name: id }, manifest: { id, coordinator: { id: "lead" }, specialists: [], ephemerals: [], workflows: [] },
    members: [], ephemerals: [], squads: [], skins: [],
    ...extra,
  };
}

/** The tab on a configured squad, with render/go/poll quiet so a test drives the state by hand. */
function squadTab(id = "alpha", extra: Record<string, unknown> = {}): TabScope {
  const tab = loadTab({ SNAPSHOT: squadSnapshot(id, extra) });
  Object.assign(tab, { render: () => {}, go: () => {}, poll: async () => {} });
  return tab;
}

/** A history whose replaceState writes the hash the way the browser does (no hashchange). */
function recordingHistory(tab: TabScope) {
  const written: string[] = [];
  tab.history = {
    replaceState: (_state: unknown, _title: string, url: string) => {
      written.push(url);
      tab.location.hash = url.slice(url.indexOf("#"));
    },
  };
  return written;
}

describe("enterSquad", () => {
  it("drops every squad-scoped draft, scan, and pending sent-card poll from the squad left behind", () => {
    const tab = squadTab();
    const cleared: unknown[] = [];
    tab.clearTimeout = (id: unknown) => { cleared.push(id); };
    Object.assign(tab.state, {
      discover: [{ name: "scout" }], discoverBusy: true, discoverDismissed: ["scout"], discoverUnscanned: [{ memberId: "lead", reason: "x" }],
      scan: { checked: { a: true } }, scanAskBusy: true, scanAskResult: { candidates: [], proposal: [] },
      sentCard: { id: "c1", member: "lead" }, sentTimers: [41, 42],
      exportResult: { ok: true }, skillOpen: "lead/notes", skillDetail: { key: "lead/notes" },
      libClipOpen: true, libraryConnectionsOpen: true,
    });

    tab.replaceSnapshot(squadSnapshot("beta"));
    tab.enterSquad();

    expect(tab.state).toMatchObject({
      discover: null, discoverBusy: false, discoverDismissed: [], discoverUnscanned: [],
      scan: null, scanAskBusy: false, scanAskResult: null,
      sentCard: null, sentTimers: [], exportResult: null, skillOpen: null, skillDetail: null,
      libClipOpen: false, libraryConnectionsOpen: false,
    });
    expect(cleared).toEqual([41, 42]);
    tab.dismissDiscoverCandidate("helper");
    expect(tab.state.discoverDismissed).toEqual(["helper"]);
  });
});

describe("squad actions", () => {
  it.each([
    ["runReview", "reviewBusy", "review-run"],
    ["discardReview", "discardBusy", "review-discard"],
    ["sendDiffComments", "diffSendBusy", "card-return"],
    ["runHistoryBump", "historyBusy", "manifest-bump"],
  ])("ignores an old %s reply after switching away and back", async (run, busyKey, action) => {
    const tab = squadTab("alpha", { manifestDigest: "original" });
    const first = Promise.withResolvers<unknown>();
    const second = Promise.withResolvers<unknown>();
    const sent: unknown[] = [];
    tab.toast = () => {};
    tab.fetch = async (_url: string, init: RequestInit) => {
      const reply = sent.length === 0 ? first : second;
      sent.push(JSON.parse(String(init.body)).action);
      return { status: 200, json: () => reply.promise };
    };
    const id = "card-1";
    const start = () => {
      tab.state.diffView = { cardId: id, diff: { revision: "rev" } };
      tab.state.diffNotes[id] = [{ revision: "rev", file: "file.ts", body: "Update this" }];
      return tab[run](action === "manifest-bump" ? "patch" : id) as Promise<void>;
    };
    const busy = () => Boolean(action.startsWith("review-") ? tab.state[busyKey][id] : tab.state[busyKey]);
    const old = start();
    tab.replaceSnapshot(squadSnapshot("beta"));
    tab.enterSquad();
    tab.replaceSnapshot(squadSnapshot("alpha", { manifestDigest: "fresh" }));
    tab.enterSquad();
    const current = start();
    first.resolve({ ok: true, snapshot: squadSnapshot("alpha", { manifestDigest: "old" }) });
    await old;
    expect(tab.SNAPSHOT.manifestDigest).toBe("fresh");
    expect(busy()).toBe(true);
    expect(sent).toEqual([action, action]);

    second.resolve({ ok: true, to: "1.0.1" });
    await current;
    expect(busy()).toBe(false);
  });

  it("leaves a new review active when an old resumed review completes", async () => {
    const tab = squadTab();
    const waiting = Promise.withResolvers<void>();
    const job = Promise.withResolvers<unknown>();
    const request = Promise.withResolvers<unknown>();
    tab.toast = () => {};
    tab.sleepMs = () => { waiting.resolve(); return Promise.resolve(); };
    tab.state.jobRef = "old.review-run";
    const args = { cardId: "card-1" };
    let reads = 0;
    tab.fetch = async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") return { status: 200, json: () => request.promise };
      const body = ++reads === 1 ? { id: "old", action: "review-run", state: "running", args } : job.promise;
      return { status: 200, json: async () => body };
    };
    const resumed = tab.resumeJob();
    await waiting.promise;
    expect(tab.state.reviewBusy[args.cardId]).toBeTruthy();
    tab.replaceSnapshot(squadSnapshot("beta"));
    tab.enterSquad();
    tab.replaceSnapshot(squadSnapshot("alpha", { manifestDigest: "fresh" }));
    tab.enterSquad();
    const current = tab.runReview(args.cardId);
    job.resolve({ id: "old", action: "review-run", state: "done", args, result: { snapshot: squadSnapshot("alpha") } });
    await resumed;
    expect(tab.SNAPSHOT.manifestDigest).toBe("fresh");
    expect(tab.state.reviewBusy[args.cardId]).toBeTruthy();
    request.resolve({ ok: true });
    await current;
    expect(tab.state.reviewBusy[args.cardId]).toBeUndefined();
  });

  it.each(["beta", "gamma"])("validates a proposal for beta whose job returns %s", async (resultSquad) => {
    const tab = squadTab();
    const up = { proposalId: "proposal-1", proposalReview: "preview-revision", squadId: "beta", phase: "plan", plan: {} };
    tab.state.up = up;
    tab.toast = () => {};
    tab.announceSquadReady = () => {};
    const reads: string[] = [];
    tab.fetch = async (url: string, init?: RequestInit) => {
      if (init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toMatchObject({
          squad: "alpha", action: "squad-proposal-approve", args: { id: "proposal-1", confirm: true, proposalReview: "preview-revision" },
        });
        return { status: 202, json: async () => ({ ok: true, jobId: "start-job" }) };
      }
      reads.push(url);
      if (url.includes("?job=")) {
        return { status: 200, json: async () => ({
          id: "start-job", action: "squad-proposal-approve", state: "done",
          result: { squad: resultSquad, snapshot: squadSnapshot(resultSquad) },
        }) };
      }
      return { ok: true, status: 200, json: async () => squadSnapshot("beta") };
    };
    await tab.startUp();
    expect(reads[0]).toContain("?job=start-job&squad=alpha");
    if (resultSquad === "beta") {
      expect(reads[1]).toContain("?snapshot=1&squad=beta");
      expect(tab.SNAPSHOT.squad.id).toBe("beta");
      expect(tab.state.up).toBeNull();
    } else {
      expect(reads).toHaveLength(1);
      expect(tab.SNAPSHOT.squad.id).toBe("alpha");
      expect(up).toMatchObject({ phase: "failed", error: "The gateway returned a different job or squad." });
    }
  });
});

describe("fetchDiscoverEphemerals", () => {
  function scanTab() {
    const tab = squadTab();
    const replies: Array<(body: unknown) => void> = [];
    const toasts: unknown[] = [];
    tab.fetch = () => new Promise((resolve) => replies.push((body) => resolve({ json: async () => body })));
    tab.toast = (...args: unknown[]) => { toasts.push(args); };
    return { tab, replies, toasts };
  }
  const found = { candidates: [{ name: "alpha-scout" }], unscanned: [{ memberId: "lead", reason: "offline" }] };

  it("lands the candidates for the squad that asked", async () => {
    const { tab, replies } = scanTab();
    const pending = tab.fetchDiscoverEphemerals();
    expect(tab.state.discoverBusy).toBe(true);
    replies[0]!(found);
    await pending;
    expect(tab.state).toMatchObject({ discover: found.candidates, discoverUnscanned: found.unscanned, discoverBusy: false });
  });

  it("drops a reply that lands after a squad switch, leaving the new squad free to scan", async () => {
    const { tab, replies, toasts } = scanTab();
    const pending = tab.fetchDiscoverEphemerals();
    tab.replaceSnapshot(squadSnapshot("beta"));
    tab.enterSquad();
    const next = tab.fetchDiscoverEphemerals();
    expect(replies).toHaveLength(2);

    replies[0]!(found);
    await pending;
    expect(tab.state).toMatchObject({ discover: null, discoverUnscanned: [], discoverBusy: true });

    replies[1]!({ errors: ["beta has no members"] });
    await next;
    expect(tab.state.discoverBusy).toBe(false);
    expect(toasts).toEqual([["Discover scan failed: beta has no members", "err"]]);
  });

  it("drops a reply once the session went stale", async () => {
    const { tab, replies, toasts } = scanTab();
    const pending = tab.fetchDiscoverEphemerals();
    tab.state.stale = true;
    replies[0]!(found);
    await pending;
    expect(tab.state.discover).toBeNull();
    expect(toasts).toEqual([]);
  });

  it("drops an ABA reply after switching alpha -> beta -> alpha, leaving alpha's new scan intact", async () => {
    const { tab, replies } = scanTab();
    const first = tab.fetchDiscoverEphemerals();
    tab.replaceSnapshot(squadSnapshot("beta"));
    tab.enterSquad();
    tab.replaceSnapshot(squadSnapshot("alpha"));
    tab.enterSquad();
    const second = tab.fetchDiscoverEphemerals();
    expect(replies).toHaveLength(2);

    replies[0]!(found);
    await first;
    expect(tab.state).toMatchObject({ discover: null, discoverBusy: true });

    const fresh = { candidates: [{ name: "alpha-fresh" }], unscanned: [] };
    replies[1]!(fresh);
    await second;
    expect(tab.state).toMatchObject({ discover: fresh.candidates, discoverBusy: false });
  });

  it("does not clear another squad's scanAskBusy when an older runScanAsk settles", async () => {
    const tab = squadTab();
    const jobs: Array<(body: unknown) => void> = [];
    tab.postJob = () => new Promise((resolve) => jobs.push(resolve));
    tab.state.catalog = { scanWorkspaceSkills: { ok: true, data: [{ name: "scout", source: "ws" }] } };
    tab.state.scan = { checked: { scout: true } };
    const first = tab.runScanAsk();
    expect(tab.state.scanAskBusy).toBe(true);
    tab.replaceSnapshot(squadSnapshot("beta"));
    tab.enterSquad();
    tab.state.catalog = { scanWorkspaceSkills: { ok: true, data: [{ name: "beta-scout", source: "ws" }] } };
    tab.state.scan = { checked: { "beta-scout": true } };
    const second = tab.runScanAsk();
    expect(jobs).toHaveLength(2);

    jobs[0]!(null);
    await first;
    expect(tab.state.scanAskBusy).toBe(true);
    expect(tab.state.scanAskResult).toBeNull();

    jobs[1]!({ ok: true, proposal: [{ id: "beta-scout" }], sessionKey: "s-beta" });
    await second;
    expect(tab.state.scanAskBusy).toBe(false);
    expect(tab.state.scanAskResult).toMatchObject({ sessionKey: "s-beta" });
  });

  it("drops an async waitJob result that finishes after a squad switch", async () => {
    const { tab, replies, toasts } = scanTab();
    const job = Promise.withResolvers<unknown>();
    const entered = Promise.withResolvers<void>();
    tab.setJobRef = () => {};
    tab.finishJobRef = () => {};
    tab.waitJob = () => { entered.resolve(); return job.promise; };
    const pending = tab.fetchDiscoverEphemerals();
    replies[0]!({ jobId: "job-alpha" });
    await entered.promise;
    tab.replaceSnapshot(squadSnapshot("beta"));
    tab.enterSquad();
    job.resolve({ state: "done", result: found });
    await pending;
    expect(tab.state).toMatchObject({ discover: null, discoverUnscanned: [], discoverBusy: false });
    expect(toasts).toEqual([]);
  });
});

describe("scan job transport", () => {
  it.each(["posted", "resumed", "discover"])("drops the %s result after switching away and back", async (mode) => {
    const tab = squadTab();
    recordingHistory(tab);
    const discover = mode === "discover";
    const action = discover ? "scan-ephemerals" : "scan-propose";
    const slot = discover ? "discover" : "scan-ask";
    const toasts: unknown[] = [];
    tab.toast = (...args: unknown[]) => { toasts.push(args); };
    const polling = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<unknown>();
    tab.fetch = async (url: string, init?: RequestInit) => {
      if (init?.method === "POST" || url.includes("?scan=ephemerals")) return { status: 202, json: async () => ({ ok: true, jobId: "old" }) };
      expect(url).toContain("?job=old");
      polling.resolve();
      return { status: 200, json: () => reply.promise };
    };
    tab.state.catalog = { scanWorkspaceSkills: { ok: true, data: [{ name: "scout", source: "ws" }] } };
    tab.state.scan = { checked: { scout: true } };
    if (mode === "resumed") tab.state.jobRef = "old." + action;
    const pending = discover ? tab.fetchDiscoverEphemerals() : mode === "posted" ? tab.runScanAsk() : tab.resumeJob();
    await polling.promise;

    tab.replaceSnapshot(squadSnapshot("beta"));
    tab.enterSquad();
    const fresh = squadSnapshot("alpha", { manifestDigest: "fresh" });
    tab.replaceSnapshot(fresh);
    tab.enterSquad();
    tab.setJobRef("current." + action);
    tab.PROG[slot] = { step: 0, of: 0 };
    const hash = tab.location.hash;
    reply.resolve({
      id: "old", action, state: "done", step: 9, of: 9, args: { skills: ["scout"] },
      result: { snapshot: squadSnapshot("alpha", { manifestDigest: "old" }), proposal: [{ id: "scout" }], candidates: [{ name: "scout" }] },
    });
    await pending;

    expect(tab.SNAPSHOT.manifestDigest).toBe("fresh");
    expect(tab.state.scanAskResult).toBeNull();
    expect(tab.state.discover).toBeNull();
    expect(tab.state.jobRef).toBe("current." + action);
    expect(tab.location.hash).toBe(hash);
    expect(tab.PROG[slot]).toEqual({ step: 0, of: 0 });
    expect(toasts).toEqual([]);
  });
});

describe("openCard over a node drawer", () => {
  it("takes /node= out of the hash and keeps the workflow pick and job", () => {
    const tab = squadTab();
    const written = recordingHistory(tab);
    tab.location.hash = "#select/node=writer&wf=pipeline&job=j1.scan";
    tab.parseHash();
    expect(tab.state.node).toBe("writer");

    tab.openCard("card-7");
    expect(written).toEqual(["#select&wf=pipeline&job=j1.scan"]);
    tab.parseHash();
    expect(tab.state).toMatchObject({ view: "#select", node: null, wf: "pipeline", jobRef: "j1.scan", cardView: "card-7" });
  });

  it("puts the card in the hash when the host refuses replaceState, so the hashchange reopens the card", () => {
    const tab = squadTab();
    tab.history = { replaceState: () => { throw new Error("opaque origin"); } };
    tab.location.hash = "#select/node=writer&wf=pipeline";
    tab.openCard("card-7");
    expect(tab.location.hash).toBe("#select/card=card-7&wf=pipeline");

    tab.state.cardView = null;
    tab.onPanelHashChange();
    expect(tab.state).toMatchObject({ node: null, cardView: "card-7", openCardOnLoad: null });
  });
});

describe("hashchange", () => {
  it("opens the card a #cabinet/card= link names and drops a card drawer the next plain hash leaves behind", () => {
    const tab = squadTab();
    recordingHistory(tab);
    tab.location.hash = "#cabinet/card=c9";
    tab.onPanelHashChange();
    expect(tab.state).toMatchObject({ view: "#cabinet", cardView: "c9", openCardOnLoad: null });
    expect(tab.state.cardDetail).toMatchObject({ id: "c9" });

    tab.state.hostScan = { agent: "old", busy: false };
    tab.location.hash = "#results";
    tab.onPanelHashChange();
    expect(tab.state).toMatchObject({ view: "#results", cardView: null, cardDetail: null, hostScan: null });
  });

  it("reasserts the squad's skin unless the custom-look editor stays open in the same drawer", () => {
    const skin = { id: "camp", tokens: { bg: "#120e24" } };
    const tab = squadTab("alpha", { skin });
    recordingHistory(tab);
    const applied: unknown[] = [];
    tab.applySkin = (s: unknown) => { applied.push(s); };
    tab.document.getElementById("drawer").innerHTML = '<div data-skin-editor="1"></div>';
    tab.state.node = "squad";

    tab.location.hash = "#select/node=squad";
    tab.onPanelHashChange();
    expect(applied).toEqual([]);

    tab.location.hash = "#results";
    tab.onPanelHashChange();
    expect(applied).toEqual([skin]);

    tab.document.querySelector("#drawer [data-skin-editor]").hidden = true;
    tab.state.node = "squad";
    tab.location.hash = "#select/node=squad";
    tab.onPanelHashChange();
    expect(applied).toEqual([skin, skin]);
  });
});

describe("squad ready announcement", () => {
  it("announces a ready squad via toast without creating any modal banner", () => {
    const tab = squadTab();
    const toasts: unknown[] = [];
    tab.toast = (...args: unknown[]) => { toasts.push(args); };
    tab.announceSquadReady();
    expect(toasts).toEqual([["Squad ready: alpha", "ok"]]);
    expect(tab.document.getElementById("victory")).toBeNull();
  });
});
