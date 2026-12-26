// The tab's script as the browser runs it: every module joined into one classic script
// (PANEL_APP_SOURCE, LIBRARY_APP_SOURCE, INFERENCE_APP_SOURCE) and run on the served page. Its
// top-level names live on the returned scope: a test calls the script's own functions there and
// replaces any top-level name (state, SNAPSHOT, post, render, document, fetch) with a stand-in,
// which every function of the script then reads.
import vm from "node:vm";

import { parseHTML } from "linkedom";

import { INFERENCE_APP_SOURCE } from "../../src/control-ui/inference/inference-app.js";
import { LIBRARY_APP_SOURCE } from "../../src/control-ui/library/library-app.js";
import { PANEL_APP_SOURCE } from "../../src/control-ui/panel/panel-app.js";
import { renderPanelHtml } from "../../src/control-ui/panel/panel-html.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type TabScope = Record<string, any>;

const SCRIPT = new vm.Script(PANEL_APP_SOURCE + LIBRARY_APP_SOURCE + INFERENCE_APP_SOURCE, { filename: "clawsquads-tab.js" });
const PAGE_SNAPSHOT = { configured: false, squads: [], errors: [], nonce: "nonce", readToken: "token" };
const BUILD = { version: "test", commit: "test", builtAt: "test" };

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: unknown) => void items.set(key, String(value)),
    removeItem: (key: string) => void items.delete(key),
    clear: () => items.clear(),
    key: (index: number) => [...items.keys()][index] ?? null,
    get length() {
      return items.size;
    },
  };
}

/**
 * Runs the tab's script on the page the server sends for an unconfigured gateway, with timers that
 * never fire and a fetch that never answers, then applies `overrides` to its scope. The page boots
 * hidden, so no first read is left in flight to resume against a test's stand-ins. `plainJobs`
 * makes postJob the plain action POST it wraps, so a test sees that POST and no job poll.
 */
export function loadTab(overrides: Record<string, unknown> = {}, opts: { plainJobs?: boolean } = {}): TabScope {
  const page = parseHTML(renderPanelHtml(PAGE_SNAPSHOT as never, BUILD as never));
  const scope: TabScope = {
    document: page.document,
    HTMLElement: page.HTMLElement,
    Element: page.Element,
    Node: page.Node,
    Event: page.Event,
    CustomEvent: page.CustomEvent,
    console,
    Date,
    Math,
    URL,
    URLSearchParams,
    Blob,
    TextEncoder,
    TextDecoder,
    AbortController,
    structuredClone,
    atob,
    btoa,
    queueMicrotask,
    performance,
    crypto,
    location: {
      pathname: "/plugins/clawsquads/panel",
      search: "",
      hash: "",
      href: "http://gateway.test/plugins/clawsquads/panel",
      origin: "http://gateway.test",
      reload() {},
      assign() {},
      replace() {},
    },
    history: { replaceState() {}, pushState() {}, back() {} },
    navigator: { userAgent: "node", clipboard: { writeText: async () => {} } },
    fetch: () => new Promise(() => {}),
    setTimeout: () => 0,
    clearTimeout() {},
    setInterval: () => 0,
    clearInterval() {},
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    localStorage: memoryStorage(),
    sessionStorage: memoryStorage(),
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => true,
    scrollTo() {},
    alert() {},
    confirm: () => false,
    prompt: () => null,
    open: () => null,
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 800,
    name: "",
  };
  scope.window = scope;
  scope.self = scope;
  scope.parent = scope;
  scope.top = scope;
  vm.createContext(scope);
  Object.defineProperty(page.document, "hidden", { value: true, configurable: true });
  SCRIPT.runInContext(scope);
  Object.defineProperty(page.document, "hidden", { value: false, configurable: true });
  if (opts.plainJobs) {
    scope.postJob = (action: string, args: unknown) => scope.post("/plugins/clawsquads/panel/action", { nonce: scope.SNAPSHOT.nonce, action, args });
  }
  return Object.assign(scope, overrides);
}

/** `body` split at its last top-level `return`: the statements before it and the returned expression. */
function splitReturn(body: string): [string, string] {
  let depth = 0;
  let quote = "";
  let last = -1;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (quote) {
      if (c === "\\") i++;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'" || c === "`") quote = c;
    else if ("{([".includes(c)) depth++;
    else if ("})]".includes(c)) depth--;
    else if (depth === 0 && body.startsWith("return", i) && !/[\w$]/.test(body[i - 1] ?? "") && !/[\w$]/.test(body[i + 6] ?? "")) last = i;
  }
  if (last < 0) return [body, "undefined"];
  return [body.slice(0, last), body.slice(last + 6).replace(/;?\s*$/, "")];
}

let shared: TabScope | undefined;

/** The source text of the tab script's function `name`, as the page runs it. */
export function tabSource(name: string): string {
  shared ??= loadTab();
  const fn = shared[name];
  if (typeof fn !== "function") throw new Error("the tab script has no function " + name);
  return String(fn);
}

function bind(params: string[], plainJobs: boolean) {
  const [statements, result] = splitReturn(params.pop() as string);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (...args: unknown[]): any => {
    const scope = loadTab(Object.fromEntries(params.map((name, i) => [name, args[i]])), { plainJobs });
    vm.runInContext(statements, scope);
    return vm.runInContext("(" + result + "\n)", scope);
  };
}

/** `new Function(...params, body)` against the tab script: each call loads the script, replaces every
 * param name with its argument, then runs `body` as a script there, so its declarations replace the
 * script's names of the same name and a name it does not declare is the script's own. */
export function tabFn(...params: string[]) {
  return bind(params, false);
}

/** tabFn with postJob as the plain action POST it wraps. */
export function tabFnPlainJobs(...params: string[]) {
  return bind(params, true);
}
