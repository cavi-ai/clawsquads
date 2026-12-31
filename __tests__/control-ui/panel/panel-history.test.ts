import { parseHTML } from "linkedom";
import { describe, expect, it, vi } from "vitest";
import { renderPanelHtml } from "../../../src/control-ui/panel/panel-html.js";
import { esc, load } from "../../helpers/panel-function.js";
import { loadTab } from "../../helpers/tab-script.js";

function historyTab(snap: Record<string, unknown>, overrides: Record<string, unknown>) {
  const full = {
    configured: true,
    team: { name: "Squad S" },
    squads: [{ id: "s", name: "Squad S" }],
    members: [],
    ephemerals: [],
    doctor: [],
    scopes: [],
    manifest: { id: "s", coordinator: { id: "lead" }, specialists: [], ephemerals: [] },
    ...snap,
  };
  const tab = loadTab({ SNAPSHOT: full, fetch: () => new Promise(() => {}), ...overrides });
  const parsed = parseHTML(renderPanelHtml(full as never, { version: "test", commit: "test", builtAt: "test" } as never));
  tab.document.body.innerHTML = parsed.document.body.innerHTML;
  return tab;
}

describe("the changes block in Squad settings", () => {
  const SNAPSHOT = { nonce: "n1", manifestDigest: "d1", squad: { id: "s" } };
  const rows = [
    { rev: 3, actor: "tab", at: "2026-12-23T10:00:00.000Z", summary: "saved <b>" },
    { rev: 2, actor: "cli", at: "2026-12-22T10:00:00.000Z", summary: "" },
  ];

  it("offers to load the changes until they are read for this squad", () => {
    const markup = load("historyMarkup", { esc, SNAPSHOT, ago: () => "6 min" });
    expect(markup(null)).toContain('data-history-load="1"');
    expect(markup({ squad: "other", rows })).toContain('data-history-load="1"');
  });

  it("lists each change with who made it, shows the open one's lines, and offers Undo", () => {
    const markup = load("historyMarkup", { esc, SNAPSHOT, ago: () => "6 min" });
    const html = markup({ squad: "s", rows, diffRev: 3, diff: ["-old <x>", "+new"] }) as string;
    expect(html).toContain("#3 · tab · 6 min ago");
    expect(html).toContain("saved &lt;b&gt;");
    expect(html).toContain('data-history-diff="2"');
    expect(html).toContain('<div class="hist-diff" role="region" aria-label="Revision changes"><div class="hist-line hist-del">-old &lt;x&gt;</div><div class="hist-line hist-add">+new</div></div>');
    expect(html.split("data-history-undo=")).toHaveLength(2);
    expect(html).toContain('<button type="button" class="btn danger" data-history-undo="1">Undo the last change</button>');
    expect(html).toContain('<button type="button" class="btn danger sm" data-history-restore="2">Restore</button>');
    expect(markup({ squad: "s", rows: rows.slice(0, 1) })).not.toContain("data-history-undo");
  });

  it("asks in the danger dialog before Undo or Restore, and writes only on its red button", async () => {
    const ask = load("historyAsk", {});
    expect(ask("undo", 2)).toEqual({
      title: "Undo the last change?",
      message: "The squad's settings go back to revision #2. The undo is kept as a change of its own, so Restore can bring the undone settings back.",
      confirmLabel: "Undo change",
    });
    expect(ask("restore", 2)).toEqual({
      title: "Restore revision #2?",
      message: "The squad's settings become what they were at revision #2. Undo the last change takes it back.",
      confirmLabel: "Restore #2",
    });
    for (const answer of [false, true]) {
      const asked: unknown[] = [];
      const ran: unknown[] = [];
      const ctx = {
        SNAPSHOT: { ...SNAPSHOT, manifestDigest: "changed" },
        state: { history: { squad: "s", rows: [{ ...rows[0], digest: "shown" }, rows[1]] } },
        historyAsk: ask,
        confirmDanger: async (opts: unknown) => { asked.push(opts); return answer; },
        runHistoryUndo: async (digest: string) => { ran.push(["undo", digest]); },
        runHistoryRestore: async (rev: number, digest: string) => { ran.push(["restore", rev, digest]); },
      };
      await load("askHistoryUndo", ctx)();
      await load("askHistoryRestore", ctx)(2);
      expect(asked).toEqual([ask("undo", 2), ask("restore", 2)]);
      expect(ran).toEqual(answer ? [["undo", "shown"], ["restore", 2, "shown"]] : []);
    }
    const busy: unknown[] = [];
    const idle = { state: { historyBusy: true, history: { squad: "s", rows } }, historyAsk: ask, confirmDanger: async (opts: unknown) => { busy.push(opts); return true; }, runHistoryUndo: async () => {}, runHistoryRestore: async () => {} };
    await load("askHistoryUndo", idle)();
    await load("askHistoryRestore", idle)(2);
    expect(busy).toEqual([]);
  });

  it("wires load, diff, and undo controls via real document click delegation", async () => {
    const fetchCalls: string[] = [];
    const asked: unknown[] = [];
    const tab = historyTab({ ...SNAPSHOT, readToken: "tok" }, {
      fetch: vi.fn(async (url: string) => {
        fetchCalls.push(String(url));
        return { ok: true, status: 200, json: async () => ({ ok: true, revisions: rows, diff: ["-a", "+b"] }) };
      }),
      confirmDanger: vi.fn(async (opts: unknown) => { asked.push(opts); return false; }),
    });
    const drawer = tab.document.getElementById("drawer");
    drawer.innerHTML = tab.historyMarkup(null);
    drawer.querySelector("[data-history-load]").click();
    await Promise.resolve();
    await Promise.resolve();
    expect(fetchCalls.some((u) => u.includes("history=1"))).toBe(true);

    tab.state.history = { squad: "s", rows };
    drawer.innerHTML = tab.historyMarkup(tab.state.history);
    drawer.querySelector("[data-history-diff]").click();
    await Promise.resolve();
    await Promise.resolve();
    expect(fetchCalls.some((u) => u.includes("history=1&rev="))).toBe(true);

    drawer.querySelector("[data-history-undo]").click();
    await Promise.resolve();
    expect(asked).toHaveLength(1);
    expect((asked[0] as { confirmLabel: string }).confirmLabel).toBe("Undo change");
  });

  it("undoes with the digest of the manifest the page holds, then reads the changes again", async () => {
    const posts: Array<[string, Record<string, unknown>]> = [];
    const state: { history: unknown } = { history: { squad: "s", rows } };
    let reloaded = 0;
    const run = load("runHistoryUndo", {
      SNAPSHOT,
      state,
      render: () => {},
      toast: () => {},
      loadHistory: () => { reloaded += 1; },
      post: async (path: string, body: Record<string, unknown>) => {
        posts.push([path, body]);
        return { ok: true };
      },
    }, "async ");
    await run();
    expect(posts).toEqual([["/plugins/clawsquads/panel/action", { nonce: "n1", action: "manifest-undo", args: { baseDigest: "d1" } }]]);
    expect(reloaded).toBe(1);
  });

  it("shows the squad's version with the versions it can be raised to, and Restore on each kept change", () => {
    const markup = load("historyMarkup", { esc, SNAPSHOT: { ...SNAPSHOT, manifest: { version: "1.9.3" } }, ago: () => "6 min" });
    const closed = markup(null) as string;
    expect(closed).toContain("Version 1.9.3");
    expect(closed).toContain('data-history-bump="patch">1.9.4<');
    expect(closed).toContain('data-history-bump="minor">1.10.0<');
    expect(closed).toContain('data-history-bump="major">2.0.0<');

    const open = markup({ squad: "s", rows }) as string;
    expect(open).toContain('data-history-restore="2"');
    expect(open).not.toContain('data-history-restore="3"');
    expect(open).not.toContain(" disabled");
    expect((markup({ squad: "s", rows }, true) as string).split(" disabled")).toHaveLength(6);

    for (const version of [undefined, "1.2", "1.2.x", "v1.2.3", "1.2.3.4", "1..2", "01.2.3"]) {
      const plain = load("historyMarkup", { esc, SNAPSHOT: { ...SNAPSHOT, manifest: { version } }, ago: () => "6 min" });
      expect(plain(null)).not.toContain("data-history-bump");
    }
  });

  it("wires Restore and the version buttons via real document click delegation", async () => {
    const asked: unknown[] = [];
    const posts: unknown[] = [];
    const tab = historyTab({ ...SNAPSHOT, manifest: { id: "s", version: "1.9.3", coordinator: { id: "lead" }, specialists: [], ephemerals: [] } }, {
      confirmDanger: vi.fn(async (opts: unknown) => { asked.push(opts); return false; }),
      post: vi.fn(async (url: string, body: unknown) => {
        posts.push([url, body]);
        return { ok: true, to: "1.9.4" };
      }),
    });
    tab.state.history = { squad: "s", rows };
    const drawer = tab.document.getElementById("drawer");
    drawer.innerHTML = tab.historyMarkup(tab.state.history);

    drawer.querySelector('[data-history-restore="2"]').click();
    await Promise.resolve();
    expect(asked).toHaveLength(1);
    expect((asked[0] as { confirmLabel: string }).confirmLabel).toBe("Restore #2");

    drawer.querySelector('[data-history-bump="patch"]').click();
    await Promise.resolve();
    expect(posts).toEqual([["/plugins/clawsquads/panel/action", { nonce: "n1", action: "manifest-bump", args: { part: "patch", baseDigest: "d1" } }]]);
  });

  it("raises with the part and restores with the revision, each with the digest of the manifest the page holds", async () => {
    const posts: Array<[string, Record<string, unknown>]> = [];
    const toasts: string[] = [];
    const state: { history: unknown; historyBusy?: boolean } = { history: null };
    let reloaded = 0;
    const ctx = {
      SNAPSHOT,
      state,
      render: () => {},
      toast: (text: string) => { toasts.push(text); },
      loadHistory: () => { reloaded += 1; },
      post: async (path: string, body: Record<string, unknown>) => {
        posts.push([path, body]);
        return { ok: true, to: "0.2.0" };
      },
    };
    const raise = load("runHistoryBump", ctx);
    const first = raise("minor");
    await raise("major");
    await first;
    expect(posts).toEqual([["/plugins/clawsquads/panel/action", { nonce: "n1", action: "manifest-bump", args: { part: "minor", baseDigest: "d1" } }]]);
    expect(toasts).toEqual(["The squad is now version 0.2.0."]);
    expect(reloaded).toBe(0);

    state.history = { squad: "s", rows };
    await load("runHistoryRestore", ctx)(2);
    expect(posts[1]).toEqual(["/plugins/clawsquads/panel/action", { nonce: "n1", action: "manifest-restore", args: { rev: 2, baseDigest: "d1" } }]);
    expect(reloaded).toBe(1);
    expect(state.historyBusy).toBe(false);
  });

  it("shows no toast for a refused change and takes the next one", async () => {
    const toasts: string[] = [];
    let posted = 0;
    const restore = load("runHistoryRestore", {
      SNAPSHOT,
      state: { history: { squad: "s", rows } },
      render: () => {},
      toast: (text: string) => { toasts.push(text); },
      loadHistory: () => {},
      post: async () => {
        posted += 1;
        return { ok: false };
      },
    });
    await restore(2);
    await restore(2);
    expect(posted).toBe(2);
    expect(toasts).toEqual([]);
  });
});
