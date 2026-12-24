import { describe, expect, it, vi } from "vitest";

import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { extractFunction } from "../../helpers/runtime-source.js";

type Api = {
  post: (path: string, body: Record<string, unknown>, at?: string, stale?: () => boolean) => Promise<unknown>;
  errorsMarkup: (at: string) => string;
  findingSentence: (finding: Record<string, string>, manifest: Record<string, unknown>) => string;
  state: { errors: string[] | null; errorsAt: string };
};

function load(reply: Record<string, unknown>, snapshot: Record<string, unknown> = {}): Api {
  const names = ["esc", "setErrors", "clearErrors", "errorsMarkup", "capitalize", "findingSentence", "openshellFindingParts", "refusalLines", "displayNameOf", "humanizeId"];
  const body =
    names.map((n) => extractFunction(PANEL_APP_SOURCE, n)).join("\n") +
    "\nasync " + extractFunction(PANEL_APP_SOURCE, "post") +
    "\nreturn { post, errorsMarkup, findingSentence, state };";
  const state = { errors: null, errorsAt: "", live: null };
  const fetchStub = async () => ({ status: 422, json: async () => reply });
  return new Function("state", "SNAPSHOT", "fetch", "render", "applySkin", body)(
    state, { configured: true, squad: { id: "s" }, ...snapshot }, fetchStub, vi.fn(), vi.fn(),
  ) as Api;
}

const SURFACES = ["work", "skills", "proposals", "drawer", "create", "welcome", "discover"];
const manifest = {
  coordinator: { id: "orion-lead" },
  specialists: [{ id: "a-one" }],
  ephemerals: [{ id: "frontend-lead" }],
};

describe("errors show once, where the user acted", () => {
  it("an error set from a drawer save renders exactly once and only in the drawer", async () => {
    const api = load({ ok: false, errors: ["nope"] });
    await api.post("/p/manifest", { nonce: "n" }, "drawer");
    expect(api.errorsMarkup("drawer").match(/<li>/g)).toHaveLength(1);
    for (const other of SURFACES.filter((s) => s !== "drawer")) expect(api.errorsMarkup(other)).toBe("");
  });

  it("an error from the command bar renders only under the command bar", async () => {
    const api = load({ ok: false, errors: ["nope"] });
    await api.post("/p/action", { nonce: "n" }, "work");
    expect(api.errorsMarkup("work")).toContain("nope");
    for (const other of SURFACES.filter((s) => s !== "work")) expect(api.errorsMarkup(other)).toBe("");
  });

  it("a refused save shows 'Not saved.' and one plain sentence per error finding", async () => {
    const api = load({
      ok: false,
      errors: ["error model-unknown ephemerals.0.model: raw"],
      findings: [
        { code: "model-unknown", severity: "error", path: "ephemerals.0.model", message: 'model "x/y" is not in the host catalog' },
        { code: "sandbox-off", severity: "warn", path: "sandbox.enabled", message: "sandbox is off" },
      ],
    });
    await api.post("/p/manifest", { nonce: "n", manifest }, "drawer");
    expect(api.state.errors).toEqual(["Not saved.", 'Frontend Lead: Model "x/y" is not in this gateway\'s model list.']);
  });
});

describe("removing a member or an ephemeral from its drawer", () => {
  it("a refused removal names who stays and each step that still uses them", async () => {
    const steps = [{ id: "brief", runner: "lead" }, { id: "music", title: "Music", runner: "lead", ephemeral: "pac" }];
    const before = { coordinator: { id: "lead" }, specialists: [], ephemerals: [{ id: "pac" }, { id: "chris" }], workflows: [{ id: "short-form", name: "Short form", steps }] };
    const api = load({
      ok: false,
      errors: ["raw"],
      findings: [{ code: "workflow-unknown-ephemeral", severity: "error", path: "workflows.0.steps.1.ephemeral", message: 'step "music" names ephemeral "pac", which is not declared in this squad' }],
    }, { manifest: before });
    await api.post("/p/manifest", { nonce: "n", manifest: { ...before, ephemerals: [{ id: "chris" }] } }, "drawer");
    expect(api.state.errors).toEqual(["Pac was not removed.", 'Step "Music" in Short form still uses Pac.', "Give that step to someone else first."]);
  });

  it("Remove asks in the danger dialog and sends the removal only on its red button, for the drawer still open", async () => {
    const removeAsk = new Function("displayNameOf", extractFunction(PANEL_APP_SOURCE, "removeAsk") + "\nreturn removeAsk;")((id: string) => id.toUpperCase()) as (id: string) => unknown;
    expect(removeAsk("pac")).toEqual({ title: "Remove PAC from the squad?", message: "PAC leaves this squad. Agents on the gateway are not deleted.", confirmLabel: "Remove PAC" });
    const state = { node: "pac" };
    const save = vi.fn();
    const answers: boolean[] = [];
    const asked: unknown[] = [];
    let settle: () => void = () => {};
    const confirmDanger = (opts: unknown) => { asked.push(opts); return new Promise<boolean>((resolve) => { settle = () => resolve(answers.shift()!); }); };
    const removeClick = new Function("state", "save", "removeAsk", "confirmDanger", extractFunction(PANEL_APP_SOURCE, "removeClick") + "\nreturn removeClick;")(state, save, removeAsk, confirmDanger) as (target: unknown) => boolean;
    const click = (attr: string) => removeClick({ closest: (selector: string) => (selector === "[" + attr + "]" ? {} : null) });
    const answer = async (value: boolean) => { answers.push(value); settle(); await new Promise((resolve) => setTimeout(resolve, 0)); };
    expect(click("data-remove")).toBe(true);
    expect(asked).toEqual([removeAsk("pac")]);
    await answer(false);
    expect(save).not.toHaveBeenCalled();
    click("data-remove");
    state.node = "other";
    await answer(true);
    expect(save).not.toHaveBeenCalled();
    state.node = "pac";
    click("data-remove");
    await answer(true);
    expect(save.mock.calls).toEqual([["remove"]]);
    expect(click("data-save")).toBe(false);
  });
});

describe("findingSentence", () => {
  const api = load({});
  it("starts with the ephemeral's display name and rewords the catalog message", () => {
    const finding = { code: "model-unknown", severity: "error", path: "ephemerals.0.model", message: 'model "openai/gpt-5.6-terra" is not in the host catalog' };
    expect(api.findingSentence(finding, manifest)).toBe('Frontend Lead: Model "openai/gpt-5.6-terra" is not in this gateway\'s model list.');
  });
  it("names the coordinator and the specialist by index", () => {
    const base = { code: "x", severity: "error", message: "needs a domain" };
    expect(api.findingSentence({ ...base, path: "coordinator.id" }, manifest)).toBe("Orion Lead: Needs a domain");
    expect(api.findingSentence({ ...base, path: "specialists.0.domain" }, manifest)).toBe("A One: Needs a domain");
  });
  it("keeps an unknown path's message with a capital first letter and no name", () => {
    expect(api.findingSentence({ code: "x", severity: "error", path: "sandbox.enabled", message: "the sandbox is off" }, manifest)).toBe("The sandbox is off");
  });
});

describe("a manifest save names the manifest it was made from", () => {
  function loadPost(status: number, reply: unknown, snapshot: Record<string, unknown>) {
    const names = ["esc", "setErrors", "clearErrors", "errorsMarkup", "capitalize", "findingSentence", "openshellFindingParts", "refusalLines", "displayNameOf", "humanizeId"];
    const body =
      names.map((n) => extractFunction(PANEL_APP_SOURCE, n)).join("\n") +
      "\nasync " + extractFunction(PANEL_APP_SOURCE, "post") +
      "\nreturn { post };";
    const state = { errors: null as string[] | null, errorsAt: "", live: null };
    const sent: Array<Record<string, unknown>> = [];
    const fetchStub = async (_path: string, init: { body: string }) => {
      sent.push(JSON.parse(init.body) as Record<string, unknown>);
      return { status, json: async () => reply };
    };
    const render = vi.fn();
    const api = new Function("state", "SNAPSHOT", "fetch", "render", "applySkin", body)(state, snapshot, fetchStub, render, vi.fn()) as Pick<Api, "post">;
    return { api, sent, state, render };
  }

  it.each([
    [200, null], [200, "bad"], [200, []], [200, {}],
    [200, { ok: "false" }], [500, { ok: true }], [202, { ok: true, jobId: 4 }],
    [200, { ok: true, snapshot: "broken" }], [422, { ok: false, errors: "bad" }],
    [202, { ok: true, jobId: "unfinished" }], [503, { ok: false }], [422, { ok: false, errors: [] }],
    [409, { ok: false, errors: ["  "] }],
  ] as const)("reports an invalid action response (HTTP %i, %j) without throwing or accepting it", async (status, reply) => {
    const { api, state } = loadPost(status, reply, { squad: { id: "s" } });
    const response = await api.post("/plugins/clawsquads/panel/action", { action: "library-setup" }, "work");
    expect(response).toMatchObject({ ok: false });
    expect(state.errorsAt).toBe("work");
    expect(state.errors?.[0]).toContain("HTTP " + status);
  });

  it("preserves a nested gateway refusal in the setup form and the response", async () => {
    const { api, state } = loadPost(503, { ok: false, errors: [], error: { message: "Knowledge is unavailable" } }, { squad: { id: "s" } });
    const reply = await api.post("/plugins/clawsquads/panel/action", { action: "library-setup" }, "libsetup");
    expect(reply).toMatchObject({ ok: false, errors: ["Knowledge is unavailable"] });
    expect(state.errors).toEqual(["Knowledge is unavailable"]);
  });

  it("sends the page's manifest digest with a manifest save and not with an action", async () => {
    const snapshot = { configured: true, squad: { id: "s" }, manifest: { id: "s" }, manifestDigest: "d1", nonce: "n1" };
    const { api, sent } = loadPost(200, { ok: true }, snapshot);
    await api.post("/plugins/clawsquads/panel/manifest", { nonce: "n1", manifest: { id: "s" } }, "drawer");
    await api.post("/plugins/clawsquads/panel/action", { nonce: "n1", action: "assign", args: {} }, "work");
    await api.post("/plugins/clawsquads/panel/manifest", { nonce: "n1", manifest: { id: "s" }, baseDigest: "shown" }, "workflow-delete");
    expect(sent[0]).toMatchObject({ squad: "s", baseDigest: "d1" });
    expect(sent[1]).not.toHaveProperty("baseDigest");
    expect(sent[2]).toMatchObject({ squad: "s", baseDigest: "shown" });
  });

  it("does not show an abandoned refinement's failure on another draft", async () => {
    const snapshot = { squad: { id: "s" }, nonce: "used" };
    const { api, state, render } = loadPost(422, { ok: false, errors: ["old refusal"], nonce: "fresh" }, snapshot);
    let abandoned = false;
    const pending = api.post("/plugins/clawsquads/panel/action", { nonce: "used", action: "workflow-refine" }, "drawer", () => abandoned);
    abandoned = true;
    expect(await pending).toBeNull();
    expect(snapshot.nonce).toBe("fresh");
    expect(state.errors).toBeNull();
    expect(render).not.toHaveBeenCalled();
  });

  it("keeps unsaved workflow fields when a conflict refreshes the snapshot", async () => {
    const snapshot = { squad: { id: "s" }, manifestDigest: "before" };
    const { api, state, render } = loadPost(409, {
      ok: false, code: "conflict", errors: ["changed"], snapshot: { manifestDigest: "after" },
    }, snapshot);
    Object.assign(state, { add: "workflow", workflowProposal: { id: "plan" } });
    await api.post("/plugins/clawsquads/panel/manifest", { nonce: "n", manifest: { id: "s" } }, "drawer");
    expect(snapshot.manifestDigest).toBe("after");
    expect(render).toHaveBeenLastCalledWith(false);
  });

  it("shows the squad as it is now after a save refused as out of date, so the next save starts from it", async () => {
    const snapshot = { configured: true, squad: { id: "s" }, manifest: { id: "s", name: "Old" }, manifestDigest: "d1", nonce: "n1" };
    const reply = {
      ok: false,
      code: "conflict",
      errors: ["Not saved: this squad changed after this page read it."],
      nonce: "n2",
      snapshot: { configured: true, squad: { id: "s" }, manifest: { id: "s", name: "New" }, manifestDigest: "d2", nonce: "n2" },
    };
    const { api, sent, state, render } = loadPost(409, reply, snapshot);
    await api.post("/plugins/clawsquads/panel/manifest", { nonce: "n1", manifest: { id: "s", name: "Mine" } }, "drawer");
    expect(state.errors).toEqual(["Not saved: this squad changed after this page read it."]);
    expect(snapshot).toMatchObject({ manifest: { id: "s", name: "New" }, manifestDigest: "d2", nonce: "n2" });
    expect(render).toHaveBeenLastCalledWith(true);
    await api.post("/plugins/clawsquads/panel/manifest", { nonce: "n2", manifest: { id: "s", name: "Mine" } }, "drawer");
    expect(sent[1]).toMatchObject({ baseDigest: "d2" });
  });
});
