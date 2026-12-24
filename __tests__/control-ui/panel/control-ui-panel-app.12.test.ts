import { describe, expect, it, vi } from "vitest";

import { PANEL_APP_SOURCE } from "../../../src/control-ui/panel/panel-app.js";
import { loadManifestFormHelpers } from "../../helpers/manifest-form-runtime.js";
import { extractFunction, extractVarDecl, makeFn } from "../../helpers/runtime-source.js";
import { loadWorkflowHelpers, type WorkflowFixture } from "../../helpers/workflow-runtime.js";
import { workflowFixture, workflowSnapshot, baseWorkflowState, loadParseHash, fakeWorkflowDrawerDocument } from "../../helpers/panel-app-runtime.js";



// DESIGN A WORKFLOW (/add=workflow) + WORKFLOWS (BOARD view): "ask the specialist to design a workflow"
// end to end — the goal box posts workflow-propose, the reply is an editable proposal (runner is
// always a <select> of real ids, needs always a checkbox list of earlier steps only) that Approve
// posts through the existing manifest route, and the BOARD view's Workflows block renders a saved
// workflow's own SVG graph, steps, doctor findings, and a Start workflow button that renders
// created/reused/guidance honestly.


// PROJECT-SCOPED WORKFLOWS: manifest.projects + workflow.project drive the BOARD's one workflow
// <select> (grouped by project, the pick kept in state.wf and the hash), the design drawer's Project
// <select>, and the squad drawer's Projects editor.
function projectSnapshot(workflows: WorkflowFixture[], projects?: Array<{ id: string; name?: string; path: string }>): Record<string, unknown> {
  const base = workflowSnapshot(workflows) as { manifest: Record<string, unknown> };
  return { ...base, manifest: { ...base.manifest, ...(projects ? { projects } : {}) } };
}
const projectFixtures = [
  { id: "web", name: "Web app", path: "/work/web" },
  { id: "api", path: "/work/api" },
];

describe("renderWorkflowsBlock — one dropdown grouped by project, one card", () => {
  const workflows = [
    workflowFixture({ id: "squad-wide-one", name: "Squad flow" }),
    workflowFixture({ id: "web-release", name: "Web release", project: "web" }),
    workflowFixture({ id: "api-migrate", name: "API migrate", project: "api" }),
  ];

  it("renders one select with an optgroup per project that has workflows, then Squad-wide, and only the picked card", () => {
    const { renderWorkflowsBlock } = loadWorkflowHelpers(projectSnapshot(workflows, projectFixtures), baseWorkflowState({ wf: "web-release" }), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const html = renderWorkflowsBlock();
    expect(html.match(/data-workflow-pick/g)).toHaveLength(1);
    const groups = [...html.matchAll(/<optgroup label="([^"]*)">/g)].map((m) => m[1]);
    expect(groups).toEqual(["Web app — /work/web", "api — /work/api", "Squad-wide"]);
    expect(html).toContain('<option value="web-release" selected>Web release</option>');
    expect(html).toContain('<option value="api-migrate">API migrate</option>');
    expect(html.match(/data-workflow-start=/g)).toHaveLength(1);
    expect(html).toContain('data-workflow-start="web-release"');
    expect(html).not.toContain('data-workflow-start="api-migrate"');
    expect(html).toContain('data-workflow-project="web"');
    expect(html).toContain("Web app — /work/web</p>");
  });

  it("defaults to the first workflow when nothing (or an unknown id) is picked, and shows no project line for a squad-wide one", () => {
    for (const wf of [null, "no-such-workflow"]) {
      const { renderWorkflowsBlock } = loadWorkflowHelpers(projectSnapshot(workflows, projectFixtures), baseWorkflowState({ wf }), vi.fn(), vi.fn(), vi.fn(), vi.fn());
      const html = renderWorkflowsBlock();
      expect(html).toContain('data-workflow-start="squad-wide-one"');
      expect(html).not.toContain("data-workflow-project=");
    }
  });

  it("a manifest with workflows and no projects groups everything under Squad-wide", () => {
    const { renderWorkflowsBlock } = loadWorkflowHelpers(projectSnapshot([workflowFixture()]), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const html = renderWorkflowsBlock();
    expect([...html.matchAll(/<optgroup label="([^"]*)">/g)].map((m) => m[1])).toEqual(["Squad-wide"]);
  });

  it("a pick survives a poll's re-render (state.wf) and lands in the hash for a reload", () => {
    const state = baseWorkflowState({ wf: null });
    const location = { hash: "#cabinet" };
    const render = vi.fn();
    const helpers = loadWorkflowHelpers(projectSnapshot(workflows, projectFixtures), state, vi.fn(), render, vi.fn(), vi.fn(), undefined, location);
    helpers.pickWorkflow("api-migrate");
    expect(state.wf).toBe("api-migrate");
    expect(location.hash).toBe("#cabinet&wf=api-migrate");
    expect(render).toHaveBeenCalledTimes(1);
    // the poll's re-render rebuilds the select from state: still api-migrate.
    expect(helpers.renderWorkflowsBlock()).toContain('<option value="api-migrate" selected>API migrate</option>');
    // a pick on a hash that already carries a drawer segment and an earlier wf replaces only the wf.
    location.hash = "#cabinet/node=squad&wf=web-release";
    helpers.pickWorkflow("squad-wide-one");
    expect(location.hash).toBe("#cabinet/node=squad&wf=squad-wide-one");
  });
});

describe("parseHash reads &wf=<id> without disturbing the drawer segment", () => {
  it("sets state.wf and still parses the view and node", () => {
    const { parseHash, getState } = loadParseHash({ configured: true, members: [] }, "#cabinet/node=squad&wf=web-release");
    parseHash();
    const st = getState() as unknown as { view: string; node: string | null; wf: string | null };
    expect(st.wf).toBe("web-release");
    expect(st.node).toBe("squad");
    expect(st.view).toBe("#cabinet");
  });

  it("leaves state.wf alone when the hash carries none", () => {
    const { parseHash, getState } = loadParseHash({ configured: true, members: [] }, "#cabinet");
    parseHash();
    expect((getState() as unknown as { wf?: string | null }).wf).toBeUndefined();
  });
});

describe("design workflow — Project select", () => {
  it("renders Squad-wide plus every project above the goal box", () => {
    const { renderWorkflowDesign } = loadWorkflowHelpers(projectSnapshot([], projectFixtures), baseWorkflowState(), vi.fn(), vi.fn(), vi.fn(), vi.fn());
    const html = renderWorkflowDesign();
    expect(html).toContain('<select data-f="wfProject">');
    expect(html).toContain('<option value="">Squad-wide</option>');
    expect(html).toContain('<option value="web">Web app — /work/web</option>');
    expect(html.indexOf('data-f="wfProject"')).toBeLessThan(html.indexOf('data-f="goal"'));
  });

  it("sends the picked project as an arg, and the approved workflow carries it", async () => {
    const proposal = workflowFixture({ id: "web-flow" });
    const post = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, proposal: { ...proposal, project: "api" } })
      .mockResolvedValueOnce({ ok: true });
    const state = baseWorkflowState();
    const doc = fakeWorkflowDrawerDocument({ goal: "Ship the web release", project: "web" });
    const helpers = loadWorkflowHelpers(projectSnapshot([], projectFixtures), state, post, vi.fn(), vi.fn(), vi.fn(), doc);
    await helpers.askWorkflowPropose();
    expect(post.mock.calls[0][1]).toEqual({ nonce: "n1", action: "workflow-propose", args: { goal: "Ship the web release", project: "web" } });
    // the coordinator's own project value is overridden by the operator's pick.
    expect((state.workflowProposal as WorkflowFixture).project).toBe("web");
    await helpers.approveWorkflowProposal();
    const sent = post.mock.calls[1][1] as { manifest: { workflows: WorkflowFixture[] } };
    expect(sent.manifest.workflows[0].project).toBe("web");
  });

  it("Squad-wide sends no project arg and the approved workflow has no project key", async () => {
    const post = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, proposal: { ...workflowFixture(), project: "api" } })
      .mockResolvedValueOnce({ ok: true });
    const state = baseWorkflowState();
    const doc = fakeWorkflowDrawerDocument({ goal: "Ship it", project: "" });
    const helpers = loadWorkflowHelpers(projectSnapshot([], projectFixtures), state, post, vi.fn(), vi.fn(), vi.fn(), doc);
    await helpers.askWorkflowPropose();
    expect((post.mock.calls[0][1] as { args: Record<string, unknown> }).args).toEqual({ goal: "Ship it" });
    await helpers.approveWorkflowProposal();
    const sent = post.mock.calls[1][1] as { manifest: { workflows: WorkflowFixture[] } };
    expect("project" in sent.manifest.workflows[0]).toBe(false);
  });
});

describe("squad drawer Projects editor", () => {
  const squadSnapshot = (projects?: Array<{ id: string; name?: string; path: string }>, workflows?: WorkflowFixture[]) => ({
    manifest: {
      schemaVersion: 1,
      id: "s",
      coordinator: { id: "atlas" },
      specialists: [],
      ephemerals: [],
      sandbox: { enabled: true },
      ...(projects ? { projects } : {}),
      ...(workflows ? { workflows } : {}),
    },
    skin: {},
  });

  it("seeds one row per manifest project, and writes none back untouched", () => {
    const { formForSquad, buildProposedManifest } = loadManifestFormHelpers();
    const snap = squadSnapshot(projectFixtures);
    const form = formForSquad(snap as never);
    expect(form.fields).toMatchObject({ projId_r0: "web", projName_r0: "Web app", projPath_r0: "/work/web", projId_r1: "api", projName_r1: "", projPath_r1: "/work/api" });
    const built = buildProposedManifest(snap as never, form, "save") as { manifest: { projects: unknown } };
    expect(built.manifest.projects).toEqual(projectFixtures);
  });

  it("keeps a project's own-branch setting through the form", () => {
    const { formForSquad, buildProposedManifest } = loadManifestFormHelpers();
    const isolated = [{ id: "web", path: "/work/web", isolate: "worktree" }];
    const snap = squadSnapshot(isolated);
    const form = formForSquad(snap as never);
    expect(form.fields.projIsolate_r0).toBe("worktree");
    expect((buildProposedManifest(snap as never, form, "save") as { manifest: { projects: unknown } }).manifest.projects).toEqual(isolated);
    const off = buildProposedManifest(snap as never, { ...form, fields: { ...form.fields, projIsolate_r0: "" } }, "save") as { manifest: { projects: unknown } };
    expect(off.manifest.projects).toEqual([{ id: "web", path: "/work/web" }]);
  });

  it("a squad with no projects never gains the key on save", () => {
    const { formForSquad, buildProposedManifest } = loadManifestFormHelpers();
    const snap = squadSnapshot();
    const built = buildProposedManifest(snap as never, formForSquad(snap as never), "save") as { manifest: Record<string, unknown> };
    expect("projects" in built.manifest).toBe(false);
  });

  it("add row: a filled new row lands in the manifest; a blank one is dropped", () => {
    const { formForSquad, buildProposedManifest } = loadManifestFormHelpers();
    const snap = squadSnapshot(projectFixtures);
    const form = formForSquad(snap as never);
    const fields = { ...form.fields, projId_n0: "docs", projName_n0: " Docs ", projPath_n0: "/work/docs", projId_n1: "", projName_n1: "", projPath_n1: "" };
    const built = buildProposedManifest(snap as never, { ...form, fields }, "save") as { manifest: { projects: unknown } };
    expect(built.manifest.projects).toEqual([...projectFixtures, { id: "docs", name: "Docs", path: "/work/docs" }]);
  });

  it("remove row: removing the last row deletes the key; removing a row no workflow uses keeps the rest", () => {
    const { formForSquad, buildProposedManifest } = loadManifestFormHelpers();
    const snap = squadSnapshot(projectFixtures);
    const form = formForSquad(snap as never);
    const one = Object.fromEntries(Object.entries(form.fields).filter(([k]) => !k.endsWith("_r1")));
    const built = buildProposedManifest(snap as never, { ...form, fields: one }, "save") as { manifest: { projects: unknown } };
    expect(built.manifest.projects).toEqual([projectFixtures[0]]);
    const none = Object.fromEntries(Object.entries(form.fields).filter(([k]) => !/^proj(Id|Name|Path)_/.test(k)));
    const gone = buildProposedManifest(snap as never, { ...form, fields: none }, "save") as { manifest: Record<string, unknown> };
    expect("projects" in gone.manifest).toBe(false);
  });

  it("refuses a bad id, a duplicate id, a relative path, and removing a project a workflow is scoped to", () => {
    const { formForSquad, buildProposedManifest } = loadManifestFormHelpers();
    const snap = squadSnapshot(projectFixtures, [workflowFixture({ id: "web-flow", project: "web" })]);
    const form = formForSquad(snap as never);
    const errs = (fields: Record<string, string>) => (buildProposedManifest(snap as never, { ...form, fields }, "save") as { errors?: string[] }).errors;
    expect(errs({ ...form.fields, projId_r1: "Bad Id" })?.[0]).toContain("lower-kebab");
    expect(errs({ ...form.fields, projId_r1: "web" })?.[0]).toContain("more than once");
    expect(errs({ ...form.fields, projPath_r1: "work/api" })?.[0]).toContain("absolute");
    const dropped = Object.fromEntries(Object.entries(form.fields).filter(([k]) => !k.endsWith("_r0")));
    expect(errs(dropped)?.[0]).toContain('scoped to project "web"');
  });
});

describe("Projects editor rows — add/remove keep every other row's typed text", () => {
  type EditorHelpers = {
    addProjectRow: () => void;
    removeProjectRow: (uid: string) => void;
    squadFormWithProjects: (form: { kind: string; id: string; isNew: boolean; fields: Record<string, string> }) => { fields: Record<string, string> };
    projectsEditorMarkup: (form: { fields: Record<string, string> }) => string;
  };
  function loadEditor(state: Record<string, unknown>, live: () => Record<string, string>, render: () => void): EditorHelpers {
    const body =
      extractFunction(PANEL_APP_SOURCE, "esc") + "\n" +
      extractVarDecl(PANEL_APP_SOURCE, "PROJECT_FIELD") + "\n" +
      extractFunction(PANEL_APP_SOURCE, "projectRowsFromFields") + "\n" +
      extractFunction(PANEL_APP_SOURCE, "squadFormWithProjects") + "\n" +
      extractVarDecl(PANEL_APP_SOURCE, "DIR_HINTS") + "\n" +
      extractFunction(PANEL_APP_SOURCE, "dirFieldSpec") + "\n" +
      extractFunction(PANEL_APP_SOURCE, "dirBarMarkup") + "\n" +
      extractFunction(PANEL_APP_SOURCE, "projectsEditorMarkup") + "\n" +
      "function currentForm() { return { kind: 'squad', id: 'squad', isNew: false, fields: live() }; }\n" +
      extractFunction(PANEL_APP_SOURCE, "addProjectRow") + "\n" +
      extractFunction(PANEL_APP_SOURCE, "removeProjectRow") + "\n" +
      "return { addProjectRow: addProjectRow, removeProjectRow: removeProjectRow, squadFormWithProjects: squadFormWithProjects, projectsEditorMarkup: projectsEditorMarkup };";
    return makeFn("state", "live", "render", body)(state, live, render) as EditorHelpers;
  }

  it("add appends a blank row under a fresh uid and keeps typed text; remove drops only that row; the markup follows", () => {
    const state: Record<string, unknown> = { projectRows: null, projectUid: 0 };
    let fields: Record<string, string> = { name: "x", projRows: "1", projId_r0: "web", projName_r0: "", projPath_r0: "/typed/edit", projId_r1: "api", projName_r1: "", projPath_r1: "/work/api" };
    const render = vi.fn();
    const editor = loadEditor(state, () => fields, render);

    editor.addProjectRow();
    expect(render).toHaveBeenCalledTimes(1);
    const rows = state.projectRows as Array<{ uid: string; id: string; path: string }>;
    expect(rows.map((r) => r.uid)).toEqual(["r0", "r1", "n0"]);
    expect(rows[0].path).toBe("/typed/edit");
    expect(rows[2]).toMatchObject({ id: "", path: "" });

    fields = editor.squadFormWithProjects({ kind: "squad", id: "squad", isNew: false, fields }).fields;
    expect(Object.keys(fields).filter((k) => k.startsWith("projId_"))).toEqual(["projId_r0", "projId_r1", "projId_n0"]);

    editor.removeProjectRow("r0");
    expect((state.projectRows as Array<{ uid: string }>).map((r) => r.uid)).toEqual(["r1", "n0"]);
    const html = editor.projectsEditorMarkup({ fields: editor.squadFormWithProjects({ kind: "squad", id: "squad", isNew: false, fields }).fields });
    expect(html).toContain('data-f="projPath_r1" value="/work/api"');
    expect(html).not.toContain("projId_r0");
    expect(html).toContain('data-project-remove="n0"');
    expect(html).toContain('data-project-add="1"');
  });
});
