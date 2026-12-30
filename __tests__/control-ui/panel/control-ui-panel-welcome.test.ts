import { describe, expect, it, vi } from "vitest";

import { PANEL_STYLE } from "../../../src/control-ui/panel/panel-style.js";
import { tabFn } from "../../helpers/tab-script.js";

const STOCK = [
  { ref: "stock:coordinator", id: "coordinator", name: "Atlas", emoji: "🧭", role: "coordinator", description: "", tools: ["read", "write"] },
  { ref: "stock:builder", id: "builder", name: "Brick", emoji: "🧱", role: "builder", description: "", tools: ["read", "write", "exec"] },
  { ref: "stock:reviewer", id: "reviewer", name: "Hawk", emoji: "🦅", role: "reviewer", description: "", tools: ["read"] },
  { ref: "stock:researcher", id: "researcher", name: "Scout", emoji: "🔭", role: "researcher", description: "", tools: ["read", "web"] },
];

function loadView(state: Record<string, unknown>, snapshot: Record<string, unknown>, extra = "") {
  const body = extra + "\nreturn { createViewMarkup, startStepMarkup, proposalCardMarkup, proposalEditorMarkup, proposalExtrasMarkup, upCanStart, welcomeMarkup, presetSandboxMode };";
  const withCatalog = { presets: [{ name: "starter-squad" }], ...snapshot };
  return tabFn("state", "SNAPSHOT", "renderCreate", "errorsMarkup", body)(state, withCatalog, () => "<form>CREATE FORM</form>", () => "") as {
    createViewMarkup: () => string;
    startStepMarkup: (up: unknown, command: string) => string;
    proposalCardMarkup: (p: unknown, busy: boolean, rejecting: boolean) => string;
    proposalEditorMarkup: (p: unknown, draft: unknown, busy: boolean) => string;
    proposalExtrasMarkup: (squad: unknown, policyOnly?: boolean) => string;
    upCanStart: (up: unknown) => boolean;
    presetSandboxMode: (preset: unknown) => string;
  };
}

describe("welcome", () => {
  it("renders with no squad and lists the catalog's stock Templates with their tool counts", () => {
    const view = loadView({ stock: STOCK, catalog: {}, proposals: [] }, { configured: false });
    const html = view.createViewMarkup();
    expect(html).toContain("Build your squad");
    for (const name of ["Atlas", "Brick", "Hawk", "Scout"]) expect(html).toContain(name);
    expect(html).toContain("3 tools");
    expect(html).toContain("1 tool<");
    expect(html).toContain("Create starter squad");
    expect(html).toContain('value="my-squad"');
    expect(html).toContain("Set up a ClawSquad to &lt;your goal&gt;");
    expect(html).toContain("you approve the plan here.");
    expect(html).toContain('data-w-custom="1"');
  });

  const askView = (proposer: Record<string, unknown>, askTheme?: string) => {
    const agents = { ok: true, data: [{ id: "aide", name: "Aide" }, { id: "main", name: "Molty", isDefault: true, proposer }] };
    return loadView({ stock: STOCK, catalog: { agents }, proposals: [], askTheme }, { configured: false }).createViewMarkup();
  };

  it("leads with the ask path and offers access to a default agent that lacks the tools", () => {
    const html = askView({ ready: false, missing: ["squad_propose"] });
    expect(html.indexOf("Give your agent a squad")).toBeLessThan(html.indexOf("Starter squad</h4>"));
    expect(html.indexOf("Starter squad</h4>")).toBeLessThan(html.indexOf("Custom</h4>"));
    expect(html).toContain('<div class="w-fields"><label>Your agent<select data-ask-agent="1">');
    expect(html).toContain('<option value="main" selected>Molty</option>');
    expect(html).toContain("Molty cannot use the squad planning tools yet.");
    expect(html).toContain('data-ask-grant="main"');
    expect(html).toContain('data-chat-member="main">Chat with Molty');
  });

  it("shows a ready agent as ready, with no grant button", () => {
    const html = askView({ ready: true, missing: [] });
    expect(html).toContain("Ready to plan");
    expect(html).not.toContain("data-ask-grant");
    expect(html).toContain("Invent a distinct personal name for each new agent and on-demand helper using a theme that fits the goal.");
    expect(askView({ ready: true }, "hip-hop")).toContain(
      "Invent a distinct personal name for each new agent and on-demand helper using a hip-hop theme.",
    );
  });

  it("names a deny rule instead of offering access, over the global line", () => {
    const html = askView({ ready: false, missing: ["squad_propose"], blockedByDeny: true, blockedByGlobal: true });
    expect(html).toContain("A deny rule blocks the squad planning tools for Molty.");
    expect(html).not.toContain("global tool list");
    expect(html).not.toContain("data-ask-grant");
  });

  it("opens the existing CREATE form for Custom, and for any configured squad", () => {
    expect(loadView({ stock: STOCK, welcomeMode: "custom" }, { configured: false }).createViewMarkup()).toContain("CREATE FORM");
    const configured = loadView({ stock: STOCK }, { squad: { id: "s" } }).createViewMarkup();
    expect(configured).toBe("<form>CREATE FORM</form>");
  });

  it("renders a preset switcher when multiple presets are available and previews the chosen preset", () => {
    const presets = [
      { name: "marketing-growth", displayName: "Marketing Growth", description: "Campaign squad.", coordinator: { id: "lead", role: "marketing lead", emoji: "📣" }, specialists: [{ id: "copywriter", role: "campaign copywriter", domain: "copy" }], ephemerals: [{ id: "trend-scout", purpose: "Trends" }] },
      { name: "starter-squad", displayName: "Starter Squad", description: "Four starter members.", coordinator: { id: "atlas", role: "coordinator" }, specialists: [], ephemerals: [] },
      { name: "knowledge-lab", displayName: "Knowledge Lab", description: "Research and librarian squad.", coordinator: { id: "lead", role: "planner" }, specialists: [{ id: "librarian", role: "librarian", emoji: "📚" }], ephemerals: [] },
    ];
    const htmlStarter = loadView({ stock: STOCK, catalog: {}, proposals: [], welcome: { id: "my-squad", name: "My Squad", preset: "starter-squad" } }, { configured: false, presets }).createViewMarkup();
    expect(htmlStarter).toContain('data-w="preset"');
    expect(htmlStarter.indexOf('value="starter-squad"')).toBeLessThan(htmlStarter.indexOf('value="marketing-growth"'));
    expect(htmlStarter).toContain("Create starter squad");

    const htmlPreset = loadView({ stock: STOCK, catalog: {}, proposals: [], welcome: { id: "growth", name: "Growth", preset: "marketing-growth" } }, { configured: false, presets }).createViewMarkup();
    expect(htmlPreset).toContain("<h4 id=\"w-c2\">Marketing Growth</h4>");
    expect(htmlPreset).toContain("Campaign squad.");
    expect(htmlPreset).toContain("marketing lead");
    expect(htmlPreset).toContain("copywriter");
    expect(htmlPreset).toContain("copy");
    expect(htmlPreset).toContain("+ 1 on-demand specialist");
    expect(htmlPreset).toContain("Create Marketing Growth");
    expect(htmlPreset).toContain('value="marketing-growth" selected');

    const htmlFallback = loadView({ stock: STOCK, catalog: {}, proposals: [], welcome: { id: "my-squad", name: "My Squad", preset: "does-not-exist" } }, { configured: false, presets }).createViewMarkup();
    expect(htmlFallback).toContain("Create starter squad");
  });

  it("only offers presets that the Gateway actually supplied", () => {
    const state = { stock: STOCK, catalog: {}, welcome: { id: "lab", name: "Lab", preset: "research-pod", lead: "old-lead" } };
    const single = [{ name: "knowledge-lab", displayName: "Knowledge Lab", coordinator: { id: "lead" }, specialists: [], ephemerals: [] }];
    const html = loadView(state, { configured: false, presets: single }).createViewMarkup();
    expect(html).toContain("Create Knowledge Lab");
    expect(html).not.toContain("starter-squad");
    expect(state.welcome.lead).toBeUndefined();
    const empty = loadView({ stock: STOCK }, { configured: false, presets: [] }).createViewMarkup();
    expect(empty).toContain("No squad preset is available.");
    expect(empty).toContain('data-w-create="1" disabled');
  });

  it("defaults the sandbox selector to each preset's sandbox in Welcome and New squad", () => {
    const presets = [
      { name: "starter-squad", displayName: "Starter Squad", sandbox: { enabled: false }, coordinator: { id: "atlas", role: "coordinator" }, specialists: [], ephemerals: [] },
      { name: "guarded-crew", displayName: "Guarded Delivery", sandbox: { enabled: true, backend: "openshell" }, coordinator: { id: "planner", role: "planner" }, specialists: [], ephemerals: [] },
    ];
    const starterView = loadView({ stock: STOCK, catalog: {}, proposals: [], welcome: { id: "my-squad", name: "My Squad", preset: "starter-squad" } }, { configured: false, presets });
    expect(starterView.presetSandboxMode(presets[0])).toBe("off");
    expect(starterView.presetSandboxMode(presets[1])).toBe("openshell");
    expect(starterView.createViewMarkup()).toContain('<option value="off" selected>Host runtime (default)</option>');

    const guardedView = loadView({ stock: STOCK, catalog: {}, proposals: [], welcome: { id: "guarded", name: "Guarded", preset: "guarded-crew" } }, { configured: false, presets });
    expect(guardedView.createViewMarkup()).toContain('<option value="openshell" selected>OpenShell</option>');

    const createHtml = tabFn("state", "SNAPSHOT", "return renderCreate();")(
      { create: { preset: "guarded-crew", name: "Guarded", id: "guarded", members: [], coordinator: "", memberNames: {} }, catalog: { agents: { ok: true, data: [] } } },
      { configured: true, squadsDir: "/tmp/squads", presets, squads: [], manifest: { id: "s" } },
    ) as string;
    expect(createHtml).toContain('<option value="openshell" selected>OpenShell</option>');
  });
});

describe("start step", () => {
  const plan = {
    members: [{ id: "atlas", tier: "coordinator", source: "template", how: "from stock:coordinator", state: "missing" }],
    templateRisk: { warnings: ["Template stock:builder runs shell commands"] },
  };

  it("shows the escaped readiness comparison before Start and removes the stale preview during provisioning", () => {
    const view = loadView({}, { configured: false });
    const readiness = { columns: ["Role", "Tool policy"], rows: [
      { id: "atlas", state: "Review", cells: [{ planned: "1 allowed", details: ["read", "<img>"], issue: "Missing <read>" }] },
    ] };
    const up = { phase: "plan", plan: { ...plan, readiness } };
    const html = view.startStepMarkup(up, "");
    expect(html).toContain("1 to review");
    expect(html).toContain("Missing &lt;read&gt;");
    expect(html).toContain("&lt;img&gt;");
    expect(html.indexOf("Readiness matrix")).toBeLessThan(html.indexOf("data-up-start"));
    expect(view.startStepMarkup({ ...up, phase: "running" }, "")).not.toContain("Readiness matrix");
  });

  it("shows each member with how it is created and blocks START until the Templates are reviewed", () => {
    const view = loadView({}, { configured: false });
    const up = { phase: "plan", plan, ack: false };
    const html = view.startStepMarkup(up, "");
    expect(html).toContain("atlas");
    expect(html).toContain("from stock:coordinator");
    expect(html).toContain("Template stock:builder runs shell commands");
    expect(html).toContain("I reviewed these Templates");
    expect(html).toMatch(/data-up-start="1" disabled/);
    expect(view.upCanStart(up)).toBe(false);
    const reviewed = { ...up, ack: true };
    expect(view.startStepMarkup(reviewed, "")).not.toMatch(/data-up-start="1" disabled/);
    expect(view.upCanStart(reviewed)).toBe(true);
  });

  it("starts at once when no Template warning exists, and keeps the terminal command as secondary text", () => {
    const view = loadView({}, { configured: false });
    const up = { phase: "plan", plan: { members: plan.members }, ack: false };
    const html = view.startStepMarkup(up, "openclaw clawsquads up --squad s");
    expect(html).not.toContain("I reviewed these Templates");
    expect(html).not.toMatch(/data-up-start="1" disabled/);
    expect(html).toContain("openclaw clawsquads up --squad s");
    expect(html).not.toContain("New OpenShell sandboxes");
    const defaults = { ...up, plan: { ...up.plan, creationImage: "image", creationPolicy: "policy" } };
    expect(view.startStepMarkup(defaults, "")).toContain("New OpenShell sandboxes on this Gateway will use the pinned NVIDIA OpenClaw image and start with network access blocked.");
  });

  it("names the member that failed with the host's message", () => {
    const view = loadView({}, { configured: false });
    const html = view.startStepMarkup({ phase: "failed", plan, ack: true, failedId: "atlas", error: "host agent add refused" }, "");
    expect(html).toContain("Could not start atlas: host agent add refused");
    expect(html).toContain("TRY AGAIN");
  });

  it("startUp posts squad-up confirm true as an async job, with the acknowledgement, then lands on the ready squad", async () => {
    const posts: Array<Record<string, unknown>> = [];
    const landed: string[] = [];
    const body =
      "return startUp;";
    const state = { up: { proposalId: "", squadId: "", phase: "plan", plan, ack: true, error: "", failedId: "", step: 0, of: 0 }, errors: null as unknown };
    const startUp = tabFn("state", "SNAPSHOT", "post", "waitJob", "render", "landOnReady", "location", body)(
      state,
      { configured: true, squad: { id: "my-squad" }, nonce: "n1" },
      async (_path: string, b: Record<string, unknown>) => { posts.push(b); return { ok: true, jobId: "j1" }; },
      async (_id: string, _slot: string, onJob: (j: unknown) => void) => { onJob({ step: 1, of: 2 }); return { state: "done", result: { installed: ["atlas"] } }; },
      () => {},
      async (id: string) => { landed.push(id); },
      { pathname: "/panel" },
    ) as () => Promise<void>;
    await startUp();
    expect(posts).toEqual([{ nonce: "n1", action: "squad-up", args: { confirm: true, acknowledgeTemplateRisk: true }, async: true }]);
    expect(landed).toEqual(["my-squad"]);
    expect(state.up.step).toBe(1);
  });

  it("startUp does nothing while the Template warning is unacknowledged", async () => {
    const post = vi.fn();
    const body = "return startUp;";
    const state = { up: { phase: "plan", plan, ack: false } };
    const startUp = tabFn("state", "SNAPSHOT", "post", "waitJob", "render", "landOnReady", "location", body)(state, { nonce: "n" }, post, vi.fn(), vi.fn(), vi.fn(), { pathname: "/p" }) as () => Promise<void>;
    await startUp();
    expect(post).not.toHaveBeenCalled();
  });
});

describe("proposed squads", () => {
  const proposal = (errors: Array<{ code: string; message: string }>) => ({
    id: "p1",
    createdAt: "2026-12-18T10:00:00.000Z",
    proposedBy: "main",
    goal: "Ship the docs site",
    squad: {
      id: "docs",
      name: "Docs Crew",
      theme: "library",
      coordinator: { id: "lead", name: "Lead", emoji: "📚", role: "coordinator", why: "keeps the plan" },
      specialists: [
        { id: "writer", name: "Quill", role: "writer", domain: "writing", template: "stock:builder", why: "drafts the pages" },
        { id: "check", role: "reviewer", model: "gpt-x", tools: { allow: ["read", "grep"] }, why: "checks facts" },
      ],
    },
    doctor: { errors, warnings: [{ code: "no-model", message: "uses the host default" }] },
    status: "pending",
  });

  it("renders the goal, every member with its why line, model, template and loadout, and doctor findings", () => {
    const view = loadView({ stock: STOCK }, { configured: false });
    const html = view.proposalCardMarkup(proposal([]), false, false);
    expect(html).toContain("Ship the docs site");
    expect(html).toContain("Docs Crew");
    expect(html).toContain("library");
    expect(html).toContain("drafts the pages");
    expect(html).toContain("host default");
    expect(html).toContain("gpt-x");
    expect(html).toContain("stock:builder");
    expect(html).toContain("Loadout: 3 tools");
    expect(html).toContain("Loadout: 2 tools");
    expect(html).toContain("Loadout: open");
    expect(html).toContain("Sandbox off");
    expect(html).not.toContain("OpenShell sandbox");
    expect(html).toContain("no-model: uses the host default");
    expect(html).not.toMatch(/data-prop-approve="p1" disabled/);

    const omittedProp = proposal([]);
    const editorHtml = view.proposalEditorMarkup(omittedProp, omittedProp.squad, false);
    expect(editorHtml).toContain('<option value="off" selected>Host runtime (default)</option>');
    expect(view.proposalExtrasMarkup({ ...omittedProp.squad, coordinator: { ...omittedProp.squad.coordinator, openshellPolicy: { presets: ["npm"] } } }, true)).not.toContain("OpenShell grants");

    const defaultProp = { ...omittedProp, squad: { ...omittedProp.squad, sandbox: { enabled: true } } };
    expect(view.proposalCardMarkup(defaultProp, false, false)).toContain("Gateway default sandbox");
    expect(view.proposalEditorMarkup(defaultProp, defaultProp.squad, false)).toContain('<option value="gateway" selected>Gateway default</option>');

    const openShellProp = { ...omittedProp, squad: { ...omittedProp.squad, sandbox: { enabled: true, backend: "openshell" } } };
    expect(view.proposalCardMarkup(openShellProp, false, false)).toContain("OpenShell sandbox");
    expect(view.proposalEditorMarkup(openShellProp, openShellProp.squad, false)).toContain('<option value="openshell" selected>OpenShell</option>');
  });

  it("flips a plan's roster in the first time it shows, and counts what the plan holds", () => {
    const fresh = loadView({ stock: STOCK }, { configured: false }).proposalCardMarkup(proposal([]), false, false);
    expect(fresh).toContain('<ul class="ptiles reveal" data-plan="p1" role="list">');
    expect(fresh).toMatch(/<p class="plan-sum"><span class="chip">\d+ members<\/span>/);
    const seen = loadView({ stock: STOCK, planSeen: { p1: 1 } }, { configured: false }).proposalCardMarkup(proposal([]), false, false);
    expect(seen).toContain('<ul class="ptiles" role="list">');
  });

  it("disables Approve while a doctor error exists", () => {
    const view = loadView({ stock: STOCK }, { configured: false });
    const html = view.proposalCardMarkup(proposal([{ code: "domain-taken", message: "two members share a domain" }]), false, false);
    expect(html).toMatch(/data-prop-approve="p1" disabled/);
    expect(html).toContain("domain-taken: two members share a domain");
  });

  it("shows Reject as a red button with no inline confirm", () => {
    const view = loadView({ stock: STOCK }, { configured: false });
    const html = view.proposalCardMarkup(proposal([]), false);
    expect(html).toContain('<button type="button" class="btn danger" data-prop-reject="p1">REJECT</button>');
    expect(html).not.toContain("data-prop-reject-yes");
  });

  it("asks in the danger dialog before Reject, and rejects only on its red button", async () => {
    for (const answer of [false, true]) {
      const asked: unknown[] = [];
      const rejected: string[] = [];
      const body = "return askRejectProposal;";
      const ask = tabFn("state", "SNAPSHOT", "confirmDanger", "rejectProposal", body)(
        { proposals: [{ id: "p1", squad: { id: "crew", name: "Night crew" } }] },
        { configured: true },
        async (opts: unknown) => { asked.push(opts); return answer; },
        async (id: string) => { rejected.push(id); },
      ) as (id: string) => Promise<void>;
      await ask("p1");
      await ask("gone");
      expect(asked).toEqual([{ title: "Reject this plan?", message: "The proposed squad Night crew is dropped from the proposals.", confirmLabel: "Reject plan" }]);
      expect(rejected).toEqual(answer ? ["p1"] : []);
    }
  });

  it("Reject posts squad-proposal-reject and drops the card", async () => {
    const posts: Array<Record<string, unknown>> = [];
    const state = { proposals: [{ id: "p1" }, { id: "p2" }], proposalOpen: true };
    const body = "return rejectProposal;";
    const rejectProposal = tabFn("state", "SNAPSHOT", "post", "toast", "render", "location", body)(
      state,
      { nonce: "n2" },
      async (_p: string, b: Record<string, unknown>) => { posts.push(b); return { ok: true }; },
      () => {},
      () => {},
      { pathname: "/panel" },
    ) as (id: string) => Promise<void>;
    await rejectProposal("p1");
    expect(posts).toEqual([{ nonce: "n2", action: "squad-proposal-reject", args: { id: "p1" } }]);
    expect(state.proposals).toEqual([{ id: "p2" }]);
  });

  it("the marquee chip counts the proposals and hides at zero", () => {
    const chip = { hidden: true, textContent: "" };
    const body = "return renderProposalChip;";
    const run = (proposals: unknown[]) => {
      tabFn("state", "SNAPSHOT", "document", body)({ proposals }, { configured: true }, { getElementById: () => chip })();
      return { ...chip };
    };
    expect(run([{ id: "a" }])).toEqual({ hidden: false, textContent: "1 proposed squad" });
    expect(run([{ id: "a" }, { id: "b" }]).textContent).toBe("2 proposed squads");
    expect(run([]).hidden).toBe(true);
  });
});

describe("loadouts", () => {
  it("renders allow as removable tokens with the stock role's tools as suggestions", () => {
    const html = tabFn("state", 'return loadoutFieldMarkup("toolsAllow", "read", "builder");')({ stock: STOCK }) as string;
    expect(html).toContain('data-f="toolsAllow" value="read"');
    expect(html).toContain('data-tok-remove="toolsAllow" data-tok="read"');
    expect(html).toContain('data-tok-add="toolsAllow" data-tok="exec"');
    expect(html).not.toContain('data-tok-add="toolsAllow" data-tok="read"');
    expect(html).toContain("Use builder loadout");
    expect(html).toContain("Loadout: 1 tool");
    expect(html).toContain('list="tok-known-toolsAllow"');
    expect(html).toContain('<datalist id="tok-known-toolsAllow">');
    expect(html).toContain('<option value="exec"></option>');
    expect(html).not.toContain('<option value="read"></option>');
  });

  it("groups tools by family under a short name, keeps the whole id on the remove button, and counts the tools the squad adds", () => {
    const member = { id: "vale", loadout: { mode: "narrow", count: 5, allow: ["read", "workboard_claim", "workboard_done"] } };
    const html = tabFn("state", "findMember", 'return loadoutFieldMarkup("toolsAllow", "read, workboard_claim, workboard_done", "builder");')({ stock: STOCK, node: "vale" }, () => member) as string;
    expect(html).toContain('<span class="tokg-n">general</span><div class="tokg-t"><span class="tok"><span class="tok-n" title="read">read</span>');
    expect(html).toContain('<span class="tokg-n">workboard</span><div class="tokg-t"><span class="tok"><span class="tok-n" title="workboard_claim">claim</span>');
    expect(html).toContain('data-tok-remove="toolsAllow" data-tok="workboard_done" aria-label="Remove workboard_done"');
    expect(html).toContain("Loadout: 5 tools");
    expect(html).toContain("3 you allow, 2 the squad adds for its own work.");
  });

  it("groups tool families named like object properties", () => {
    const groups = tabFn('return toolGroups(["constructor_read", "constructor_write"]);')();
    expect(groups).toEqual([{ family: "constructor", tools: [{ id: "constructor_read", short: "read" }, { id: "constructor_write", short: "write" }] }]);
  });

  it("edits the comma list the save reads: add, remove, backspace", () => {
    const { csvAdd, csvRemove, csvPop } = tabFn("return { csvAdd, csvRemove, csvPop };")() as Record<string, (...a: string[]) => string>;
    expect(csvAdd!("read", "write")).toBe("read, write");
    expect(csvAdd!("read, write", "read")).toBe("read, write");
    expect(csvRemove!("read, write", "read")).toBe("write");
    expect(csvPop!("read, write")).toBe("read");
    expect(csvPop!("")).toBe("");
  });

  it("round-trips allow and deny from the member form into the saved manifest", () => {
    const body =
      "return { formForMember, buildProposedManifest, csvAdd, csvRemove };";
    const h = tabFn(body)() as {
      formForMember: (s: unknown, id: string) => { fields: Record<string, string> } & Record<string, unknown>;
      buildProposedManifest: (s: unknown, f: unknown) => { manifest?: { specialists: Array<{ id: string; tools?: { allow?: string[]; deny?: string[] } }> }; errors?: string[] };
      csvAdd: (a: string, b: string) => string;
      csvRemove: (a: string, b: string) => string;
    };
    const snapshot = {
      manifest: {
        coordinator: { id: "atlas", role: "coordinator" },
        specialists: [{ id: "brick", role: "builder", domain: "delivery", tools: { allow: ["read", "write"], deny: ["exec"] } }],
        ephemerals: [],
      },
    };
    const form = h.formForMember(snapshot, "brick");
    expect(form.fields.toolsAllow).toBe("read, write");
    expect(form.fields.toolsDeny).toBe("exec");
    form.fields.toolsAllow = h.csvAdd(h.csvRemove(form.fields.toolsAllow!, "write"), "grep");
    form.fields.toolsDeny = "";
    const built = h.buildProposedManifest(snapshot, form);
    expect(built.errors).toBeUndefined();
    expect(built.manifest!.specialists[0]!.tools).toEqual({ allow: ["read", "grep"] });
  });

  it("Use <role> loadout fills allow from the stock Template", () => {
    const hidden = { value: "" };
    const input = { value: "stale", focus: vi.fn() };
    const render = vi.fn();
    const doc = {
      querySelector: (sel: string) => (sel.includes('input[data-f="toolsAllow"]') ? hidden : sel.includes('[data-f="role"]') ? { value: "reviewer" } : sel.includes("data-tok-input") ? input : null),
    };
    const body = "return loadoutFill;";
    tabFn("state", "document", "render", body)({ stock: STOCK }, doc, render)();
    expect(hidden.value).toBe("read");
    expect(render).toHaveBeenCalledTimes(1);
    expect(input.focus).toHaveBeenCalled();
    expect(input.value).toBe("");
  });
});

describe("stock Templates in the ADD wizard", () => {
  it("picking a tile fills the ref, an unused id suggestion, the role and its domain", () => {
    const nodes: Record<string, { value: string }> = {
      '#drawer [data-f="template"]': { value: "role:researcher" },
      '#drawer [data-f="id"]': { value: "" },
    };
    const choiceSelects: Record<string, { value: string; options: unknown[] }> = {
      '#drawer select[data-f="role"]': { value: "", options: [] },
      '#drawer select[data-f="domain"]': { value: "", options: [] },
    };
    const customs: Record<string, { hidden: boolean; value: string }> = {
      '#drawer [data-f-custom="role"]': { hidden: true, value: "" },
      '#drawer [data-f-custom="domain"]': { hidden: true, value: "" },
    };
    const pressed: Record<string, string> = {};
    const tiles = ["coordinator", "builder"].map((id) => ({ getAttribute: () => id, setAttribute: (_: string, v: string) => { pressed[id] = v; } }));
    const doc = {
      querySelector: (sel: string) => nodes[sel] ?? choiceSelects[sel] ?? customs[sel] ?? null,
      querySelectorAll: () => tiles,
    };
    const body =
      "return pickStockTemplate;";
    const pick = tabFn("state", "document", "findMember", "findEphemeral", body)(
      { stock: STOCK }, doc, (id: string) => (id === "brick" ? {} : null), () => null,
    ) as (id: string) => void;
    pick("builder");
    expect(nodes['#drawer [data-f="template"]']!.value).toBe("stock:builder");
    expect(nodes['#drawer [data-f="id"]']!.value).toBe("brick-2");
    expect(customs['#drawer [data-f-custom="role"]']!.value).toBe("builder");
    expect(customs['#drawer [data-f-custom="domain"]']!.value).toBe("delivery");
    expect(pressed).toEqual({ coordinator: "false", builder: "true" });
  });

  it("lists the stock tiles first in the template form", () => {
    const html = tabFn("state", 'return stockPickerMarkup("stock:builder");')({ stock: STOCK }) as string;
    expect(html).toContain('data-stock-pick="builder" aria-pressed="true"');
    expect(html).toContain('data-stock-pick="reviewer" aria-pressed="false"');
    expect(html).toContain("Or type any other Template below.");
  });
});

describe("first squad from the empty-install shell", () => {
  const createStarterSource =
    "var ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;\nreturn createStarter;";
  const created = { ok: true, snapshot: { configured: true, squad: { id: "my-squad" } } };
  const loadCreateStarter = (snapshot: Record<string, unknown>, location: Record<string, unknown>) => {
    const calls = { replaced: 0, entered: 0, opened: 0 };
    const state = { welcome: { id: "my-squad", name: "My Squad" } as Record<string, unknown>, createBusy: false };
    const run = tabFn("state", "SNAPSHOT", "post", "render", "replaceSnapshot", "enterSquad", "openStartStep", "location", "URL", createStarterSource)(
      state, { ...snapshot, presets: [{ name: "starter-squad" }] }, async () => created, () => {}, () => { calls.replaced += 1; }, () => { calls.entered += 1; }, () => { calls.opened += 1; }, location, URL,
    ) as () => Promise<void>;
    return { run, calls };
  };

  it("reopens the frame on the created squad with the start step flagged, instead of rendering into the CREATE-only shell", async () => {
    const replaced: string[] = [];
    const { run, calls } = loadCreateStarter({ configured: false, nonce: "n" }, {
      href: "http://127.0.0.1/plugins/clawsquads/panel",
      pathname: "/plugins/clawsquads/panel",
      replace: (url: string) => replaced.push(url),
    });
    await run();
    expect(replaced).toEqual(["http://127.0.0.1/plugins/clawsquads/panel?squad=my-squad#fight&up=1"]);
    expect(calls).toEqual({ replaced: 0, entered: 0, opened: 0 });
  });

  it("swaps the snapshot in place on a page that already has the full shell", async () => {
    const replaced: string[] = [];
    const { run, calls } = loadCreateStarter({ configured: true, squad: { id: "other" }, nonce: "n" }, {
      href: "http://127.0.0.1/plugins/clawsquads/panel",
      pathname: "/plugins/clawsquads/panel",
      replace: (url: string) => replaced.push(url),
    });
    await run();
    expect(replaced).toEqual([]);
    expect(calls).toEqual({ replaced: 1, entered: 1, opened: 1 });
  });

  it("createStarter forwards the selected preset in the create-squad action args", async () => {
    const posts: Array<Record<string, unknown>> = [];
    const state = { welcome: { id: "studio-1", name: "Studio One", preset: "media-production" }, createBusy: false, errors: null };
    const created = { ok: true, snapshot: { configured: true, squad: { id: "studio-1" } } };
    const run = tabFn("state", "SNAPSHOT", "post", "render", "replaceSnapshot", "enterSquad", "openStartStep", "location", "URL", createStarterSource)(
      state,
      { configured: true, squad: { id: "other" }, nonce: "n1", presets: [{ name: "media-production" }] },
      async (_path: string, payload: Record<string, unknown>) => { posts.push(payload); return created; },
      () => {},
      () => {},
      () => {},
      () => {},
      { href: "http://127.0.0.1/plugins/clawsquads/panel", pathname: "/plugins/clawsquads/panel", replace: () => {} },
      URL,
    ) as () => Promise<void>;
    await run();
    expect(posts).toEqual([
      { nonce: "n1", action: "create-squad", args: { preset: "media-production", id: "studio-1", name: "Studio One" } },
    ]);
  });

  const MEDIA_PRESETS = [
    { name: "starter-squad", displayName: "Starter Squad", coordinator: { id: "atlas", role: "coordinator" }, specialists: [], ephemerals: [] },
    { name: "media-production", displayName: "Media Production", description: "Media lead with lanes.", coordinator: { id: "lead", role: "media lead", emoji: "🎬" }, specialists: [], ephemerals: [{ id: "music", purpose: "Music" }] },
  ];
  const HOST_AGENTS = { ok: true, data: [{ id: "vale", name: "Vale" }, { id: "nova", name: "Nova", inSquad: "ops" }] };
  const leadSelect = (html: string) => {
    const start = html.indexOf('data-w="lead"');
    return start < 0 ? "" : html.slice(start, html.indexOf("</select>", start));
  };

  it("offers the host's agents that are in no squad as the lead of a preset", () => {
    const view = (welcome: Record<string, unknown>) =>
      loadView({ stock: STOCK, catalog: { agents: HOST_AGENTS }, proposals: [], welcome }, { configured: false, presets: MEDIA_PRESETS }).createViewMarkup();
    const fresh = leadSelect(view({ id: "media", name: "Media", preset: "media-production" }));
    expect(fresh).toContain('<option value="">A new media lead</option>');
    expect(fresh).toContain('<option value="vale">Vale</option>');
    expect(fresh).not.toContain("nova");
    expect(leadSelect(view({ id: "media", name: "Media", preset: "media-production", lead: "vale" }))).toContain('<option value="vale" selected>Vale</option>');
    expect(leadSelect(view({ id: "my-squad", name: "My Squad", preset: "starter-squad", lead: "vale" }))).toBe("");
  });

  it("createStarter sends the picked lead as the preset's coordinator, and never for the starter squad", async () => {
    const send = async (welcome: Record<string, unknown>) => {
      const posts: Array<Record<string, unknown>> = [];
      const run = tabFn("state", "SNAPSHOT", "post", "render", "replaceSnapshot", "enterSquad", "openStartStep", "location", "URL", createStarterSource)(
        { welcome, catalog: { agents: HOST_AGENTS }, createBusy: false, errors: null },
        { configured: true, squad: { id: "other" }, nonce: "n1", presets: MEDIA_PRESETS },
        async (_path: string, payload: Record<string, unknown>) => { posts.push(payload); return { ok: true, snapshot: { configured: true, squad: { id: welcome.id } } }; },
        () => {},
        () => {},
        () => {},
        () => {},
        { href: "http://127.0.0.1/plugins/clawsquads/panel", pathname: "/plugins/clawsquads/panel", replace: () => {} },
        URL,
      ) as () => Promise<void>;
      await run();
      return posts[0]!.args;
    };
    expect(await send({ id: "media", name: "Media", preset: "media-production", lead: "vale" })).toEqual({ preset: "media-production", id: "media", name: "Media", coordinator: "vale" });
    expect(await send({ id: "media", name: "Media", preset: "media-production", lead: "" })).toEqual({ preset: "media-production", id: "media", name: "Media" });
    expect(await send({ id: "my-squad", name: "My Squad", preset: "starter-squad", lead: "vale" })).toEqual({ preset: "starter-squad", id: "my-squad", name: "My Squad" });
  });

  it("drops a picked lead that has since joined a squad, in the select and in what createStarter sends", async () => {
    const welcome = { id: "media", name: "Media", preset: "media-production", lead: "nova" } as Record<string, unknown>;
    const html = loadView({ stock: STOCK, catalog: { agents: HOST_AGENTS }, proposals: [], welcome }, { configured: false, presets: MEDIA_PRESETS }).createViewMarkup();
    expect(leadSelect(html)).not.toContain("selected");
    expect(welcome.lead).toBe("");
  });

  it("parseHash turns &up=1 into a pending start step and strips it from the view", () => {
    const body = "return parseHash;";
    const state = { jobRef: "", view: "", node: null, add: null, move: null, live: null } as Record<string, unknown>;
    const parse = tabFn("state", "SNAPSHOT", "location", "VIEWS", "isStrandedSquad", body)(
      state, { configured: true, members: [] }, { hash: "#fight&up=1" }, ["#fight", "#cabinet"], () => false,
    ) as () => void;
    parse();
    expect(state.view).toBe("#fight");
    expect(state.openStartOnLoad).toBe(true);
  });
});

describe("welcome styles", () => {
  const added = PANEL_STYLE.slice(PANEL_STYLE.indexOf("/* welcome, start step"));
  it("uses skin tokens only", () => {
    expect(added).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(added).not.toMatch(/rgba?\(/);
  });
  it("gives every new control a visible focus ring and lets grids shrink", () => {
    expect(added).toMatch(/\.w-choice button:focus-visible[^{]*\{ outline: 3px solid var\(--cyan\)/);
    expect(added).toContain("minmax(min(100%, 260px), 1fr)");
  });
});
