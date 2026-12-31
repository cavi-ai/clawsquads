import { setImmediate } from "node:timers/promises";
import { parseHTML } from "linkedom";
import { describe, expect, it, vi } from "vitest";

import { parseSquadManifest, type SquadManifest } from "../../../src/manifest/squad-manifest.js";
import { runSquadDoctor } from "../../../src/squad/health/squad-doctor.js";
import { loadTab } from "../../helpers/tab-script.js";

function makeManifest(overrides: Record<string, unknown> = {}): SquadManifest {
  const res = parseSquadManifest({
    schemaVersion: 1,
    id: "alpha-squad",
    name: "Alpha Squad",
    sharedDir: "/tmp/alpha-squad/shared",
    privateRoot: "/tmp/alpha-squad/private",
    coordinator: { id: "lead", role: "coordinator" },
    specialists: [],
    ephemerals: [
      {
        id: "sourcer",
        role: "sourcer",
        purpose: "Follow ./skills/sourcer/SKILL.md and skills/shared/triage.skill when sourcing.",
        model: "google/gemini-4-hydrogen",
        skills: ["skills/shared/triage.skill"],
      },
      {
        id: "writer",
        role: "writer",
        purpose: "Follow skills/writer/SKILL.md when drafting notes.",
        model: "google/gemini-4-hydrogen",
        runTimeoutSeconds: 600,
      },
      {
        id: "marco",
        role: "reviewer",
        purpose: "Check output quality.",
        model: "google/gemini-4-hydrogen",
        tools: { allow: ["read"] },
        runTimeoutSeconds: 180,
      },
    ],
    workflows: [
      {
        id: "pipeline",
        name: "Pipeline",
        steps: [
          { id: "source", title: "Source", runner: "lead", ephemeral: "sourcer" },
          { id: "draft", title: "Draft", runner: "lead", ephemeral: "writer", needs: ["source"] },
        ],
      },
    ],
    ...overrides,
  });
  if (!res.ok) throw new Error(res.errors.join("; "));
  return res.manifest;
}

type HealthTab = ReturnType<typeof loadTab> & {
  extractUnboundProseSkills: (eph: Record<string, unknown>) => string[];
  buildHealthFixManifest: (
    manifest: SquadManifest,
    fixKind: string,
    targetId: string,
  ) => { manifest?: SquadManifest; summary?: string; changed?: number; error?: string };
  groupDoctorFindings: (findings: unknown[], manifest: SquadManifest) => Array<{
    code: string;
    severity: string;
    title: string;
    items: Array<{ target: { kind: string; id: string; label: string } | null; unboundSkills: string[]; message: string }>;
  }>;
  renderStaffingHealthView: () => string;
  renderTeamCheck: () => string;
  errorsMarkup: (at: string, lines?: string[]) => string;
};

function loadHealthTab(manifest: SquadManifest, doctor?: unknown[]): HealthTab {
  const findings = doctor ?? runSquadDoctor(manifest).findings;
  return loadTab({
    SNAPSHOT: {
      nonce: "n1",
      configured: true,
      squad: { id: manifest.id, name: manifest.name },
      manifest,
      members: [{ id: manifest.coordinator.id, tier: "coordinator", identity: { name: "Lead" } }],
      ephemerals: manifest.ephemerals.map((e) => ({ id: e.id })),
      doctor: findings,
    },
    state: {
      reconcileBusy: false,
      reconcileResult: null,
      healthFixBusy: false,
      live: { idleMembers: [] },
    },
  }) as unknown as HealthTab;
}

describe("Staffing & Health quick fixes", () => {
  it("extracts unbound prose skill refs without duplicating bound skills", () => {
    const manifest = makeManifest();
    const tab = loadHealthTab(manifest);
    expect(tab.extractUnboundProseSkills(manifest.ephemerals[0]!)).toEqual(["skills/sourcer/SKILL.md"]);
    expect(tab.extractUnboundProseSkills({ purpose: "Follow skills/scout/SKILL.md.", skills: ["scout"] })).toEqual([]);
    const swarmGroups = tab.groupDoctorFindings(
      [{ code: "swarm-spawn-depth", severity: "warn", path: "", message: "OpenClaw maxSpawnDepth is 3" }],
      manifest,
    );
    expect(swarmGroups[0]?.items[0]?.target).toBeNull();
    expect(tab.extractUnboundProseSkills(manifest.ephemerals[1]!)).toEqual(["skills/writer/SKILL.md"]);
    expect(tab.extractUnboundProseSkills(manifest.ephemerals[2]!)).toEqual([]);
  });

  it("keeps findings attached to the manifest that produced their positional paths", async () => {
    const before = makeManifest();
    const after = makeManifest({ ephemerals: before.ephemerals.slice(1), workflows: [] });
    const oldFindings = runSquadDoctor(before).findings;
    const currentFindings = runSquadDoctor(after).findings;
    const oldResponse = Promise.withResolvers<Response>();
    const currentResponse = Promise.withResolvers<Response>();
    const unalignedResponse = Promise.withResolvers<Response>();
    const replies = [oldResponse, currentResponse, unalignedResponse];
    const tab = loadHealthTab(before, oldFindings);
    tab.render = () => {};
    tab.fetch = () => replies.shift()!.promise;
    Object.assign(tab.SNAPSHOT, { manifestDigest: "before", syncPending: true });
    tab.ensureFullDoctor();

    Object.assign(tab.SNAPSHOT, { manifest: after, manifestDigest: "after", doctor: currentFindings, syncPending: true });
    tab.ensureFullDoctor();
    oldResponse.resolve(Response.json({ manifestDigest: "before", doctor: oldFindings }));
    await setImmediate();
    expect(tab.SNAPSHOT.doctor).toBe(currentFindings);
    expect(tab.SNAPSHOT.syncPending).toBe(true);

    const syncedFindings = [...currentFindings, { code: "board-sync", message: "Board needs sync." }];
    currentResponse.resolve(Response.json({ manifestDigest: "after", doctor: syncedFindings }));
    await setImmediate();
    expect(tab.SNAPSHOT.doctor).toEqual(syncedFindings);
    expect(tab.SNAPSHOT.syncPending).toBe(false);

    tab.SNAPSHOT.syncPending = true;
    tab.ensureFullDoctor();
    unalignedResponse.resolve(Response.json({ manifestDigest: "before", doctor: oldFindings }));
    await setImmediate();
    expect(tab.SNAPSHOT.doctor).toEqual(syncedFindings);
  });

  it("clears ephemeral-prose-skill-unbound findings via single and batch bind-skills fixes", () => {
    const manifest = makeManifest();
    const before = runSquadDoctor(manifest).findings.filter((f) => f.code === "ephemeral-prose-skill-unbound");
    expect(before).toHaveLength(2);

    const tab = loadHealthTab(manifest);
    const single = tab.buildHealthFixManifest(manifest, "bind-skills", "sourcer");
    expect(single.changed).toBe(1);
    expect(single.manifest!.ephemerals[0]!.skills).toEqual(["skills/shared/triage.skill", "skills/sourcer/SKILL.md"]);
    const afterSingle = runSquadDoctor(single.manifest!).findings.filter((f) => f.code === "ephemeral-prose-skill-unbound");
    expect(afterSingle.map((f) => f.path)).toEqual(["ephemerals.1.skills"]);

    const batch = tab.buildHealthFixManifest(manifest, "bind-skills", "*");
    expect(batch.changed).toBe(2);
    expect(runSquadDoctor(batch.manifest!).findings.filter((f) => f.code === "ephemeral-prose-skill-unbound")).toEqual([]);
    expect(manifest.ephemerals[0]!.skills).toEqual(["skills/shared/triage.skill"]);
    expect(tab.buildHealthFixManifest(batch.manifest!, "bind-skills", "*")).toEqual({ error: "No unbound skill paths were found in prose." });
  });

  it("binds an explicit skill path even when the profile already declares its slug", () => {
    const ref = "/srv/review/scout/SKILL.md";
    const manifest = makeManifest({
      ephemerals: [{ id: "scout", purpose: "Follow " + ref, skills: ["scout"] }],
      workflows: [],
    });
    const unbound = (candidate: SquadManifest) => runSquadDoctor(candidate).findings
      .filter((f) => f.code === "ephemeral-prose-skill-unbound");
    expect(unbound(manifest)).toEqual([expect.objectContaining({ message: expect.stringContaining(ref) })]);
    const fixed = loadHealthTab(manifest).buildHealthFixManifest(manifest, "bind-skills", "scout");
    expect(fixed.manifest?.ephemerals[0]?.skills).toEqual(["scout", ref]);
    expect(unbound(fixed.manifest!)).toEqual([]);
  });

  it("posts a 1-click bind-skills fix as one manifest write, then confirms and re-reads", async () => {
    const manifest = makeManifest();
    const tab = loadHealthTab(manifest);
    const posts: Array<{ url: string; body: { nonce: string; manifest: SquadManifest }; slot: string }> = [];
    const toasts: Array<[string, string]> = [];
    let polls = 0;
    let busyDuringPost: boolean | undefined;
    Object.assign(tab, {
      render: () => {},
      poll: async () => { polls++; },
      toast: (text: string, tone: string) => { toasts.push([text, tone]); },
      post: async (url: string, body: { nonce: string; manifest: SquadManifest }, slot: string) => {
        busyDuringPost = tab.state.healthFixBusy;
        posts.push({ url, body, slot });
        return { ok: true };
      },
    });

    await tab.runHealthFix("bind-skills:writer");
    expect(busyDuringPost).toBe(true);
    expect(tab.state.healthFixBusy).toBe(false);
    expect(posts).toHaveLength(1);
    expect(posts[0]!.url).toBe("/plugins/clawsquads/panel/manifest");
    expect(posts[0]!.slot).toBe("staffing");
    expect(posts[0]!.body.nonce).toBe("n1");
    expect(posts[0]!.body.manifest.ephemerals[1]!.skills).toEqual(["skills/writer/SKILL.md"]);
    expect(posts[0]!.body.manifest.ephemerals[0]!.skills).toEqual(["skills/shared/triage.skill"]);
    expect(toasts).toEqual([["Bound 1 skill on Writer.", "ok"]]);
    expect(polls).toBe(1);

    await tab.runHealthFix("set-timeout:sourcer");
    expect(posts).toHaveLength(1);
    expect(toasts.at(-1)).toEqual(["Unknown health fix: set-timeout", "err"]);
  });

  it("groups real doctor findings into actionable cards without raw warn-code prefixes", () => {
    const manifest = makeManifest();
    const findings = [
      ...runSquadDoctor(manifest).findings,
      { code: "model-unknown", path: "ephemerals.0.model", message: "Model is not in the OpenClaw catalog.", severity: "warn" },
    ];
    const tab = loadHealthTab(manifest, findings);
    const html = tab.renderStaffingHealthView();
    const { document } = parseHTML(html);

    expect(html).not.toMatch(/warn ephemeral-prose-skill-unbound ephemerals\.0\.skills:/);
    expect(document.querySelectorAll(".health-group[data-health-code='ephemeral-prose-skill-unbound']")).toHaveLength(1);
    expect(document.querySelectorAll(".health-group[data-health-code='model-unknown']")).toHaveLength(1);

    const fixes = [...document.querySelectorAll("[data-health-fix]")].map((b) => b.getAttribute("data-health-fix"));
    expect(fixes).toEqual(["bind-skills:*", "bind-skills:sourcer", "bind-skills:writer"]);
    expect(document.querySelector('[data-health-fix="bind-skills:*"]')?.textContent).toBe("Bind all skills (2)");
    expect(document.querySelector('[data-health-fix="bind-skills:sourcer"]')?.textContent).toBe("Bind skills");
    expect(document.querySelector('[data-health-suggest-models="1"]')?.textContent).toBe("Suggest models");

    const teamCheckHtml = tab.renderTeamCheck();
    expect(teamCheckHtml).toContain('data-open-staffing="1"');
    expect(teamCheckHtml).toContain("Open Staffing &amp; Health");
  });

  it("opens the affected workflow and shows the worker-tool remedy for each finding", () => {
    const manifest = makeManifest();
    const tab = loadHealthTab(manifest, [
      { code: "workflow-runner", path: "workflows.0.steps.0.runner", message: "Runner is missing.", severity: "error" },
      { code: "project-path", path: "projects.0.path", message: "Project path is missing.", severity: "warn" },
      { code: "sandbox-worker-tools", path: "members.lead", message: "Worker tools are missing.", fix: "Review the host deny rules.", severity: "warn" },
      { code: "sandbox-worker-tools", path: "members.writer", message: "Worker tools are missing.", fix: "clawsquads up", severity: "warn" },
    ]);
    const { document } = parseHTML(tab.renderStaffingHealthView());
    expect(document.querySelector('[data-wf-edit="pipeline"]')?.textContent).toBe("Edit workflow");
    const project = document.querySelector('[data-health-code="project-path"]')!;
    expect(project.querySelector(".health-target")?.textContent).toBe("Projects");
    expect(project.querySelector('[data-goto="/node=squad"]')?.textContent).toBe("Add project");
    const sandbox = document.querySelector('[data-health-code="sandbox-worker-tools"]')!;
    expect(sandbox.querySelector('[data-move="guard"]')).toBeNull();
    expect(sandbox.querySelectorAll(".health-item")[0]?.textContent).toContain("Review the host deny rules.");
    expect(sandbox.querySelectorAll(".health-item")[1]?.textContent).toContain("clawsquads up");
  });

  it("rewrites temporary workflow paths into durable folders and surfaces the 1-click button", () => {
    const manifest = makeManifest({
      workflowsDir: "/tmp/wf-root",
      workflows: [
        {
          id: "batch-flow",
          name: "Batch flow",
          dir: "/tmp/batch-flow",
          steps: [
            {
              id: "source",
              title: "Source",
              runner: "lead",
              inputs: [".tmp/pipeline/runner.md", ".tmp/batch/seed.csv"],
              outputs: [".tmp/batch/roles.md"],
              notes: "Follow .tmp/pipeline/runner.md and write .tmp/batch/roles.md.",
            },
            {
              id: "answers",
              title: "Answers",
              runner: "lead",
              needs: ["source"],
              inputs: [".tmp/batch/roles.md"],
              outputs: [".tmp/batch/answers.md"],
              check: "Verify .tmp/batch/answers.md exists.",
            },
          ],
        },
        {
          id: "other-wf",
          name: "Other workflow",
          steps: [{ id: "run", title: "Run", runner: "lead", outputs: [".tmp/other/out.md"] }],
        },
      ],
    });
    const findings = runSquadDoctor(manifest).findings;
    expect(findings.some((f) => f.code === "workflow-tmp-path")).toBe(true);
    expect(findings.some((f) => f.code === "workflow-tmp-note-ref")).toBe(true);

    const tab = loadHealthTab(manifest, findings);
    const single = tab.buildHealthFixManifest(manifest, "fix-workflow-tmp", "batch-flow");
    expect(single.manifest?.workflowsDir).toBe("/tmp/wf-root");
    expect(single.manifest?.workflows?.[0]?.dir).toBeUndefined();
    expect(single.manifest?.workflows?.[0]?.steps[0]?.inputs).toEqual(["briefs/pipeline/runner.md", "inputs/batch/seed.csv"]);
    expect(single.manifest?.workflows?.[0]?.steps[0]?.outputs).toEqual(["runs/batch/roles.md"]);
    expect(single.manifest?.workflows?.[0]?.steps[0]?.notes).toBe("Follow briefs/pipeline/runner.md and write runs/batch/roles.md.");
    expect(single.manifest?.workflows?.[0]?.steps[1]?.inputs).toEqual(["runs/batch/roles.md"]);
    expect(single.manifest?.workflows?.[0]?.steps[1]?.outputs).toEqual(["runs/batch/answers.md"]);
    expect(single.manifest?.workflows?.[0]?.steps[1]?.check).toBe("Verify runs/batch/answers.md exists.");
    expect(single.manifest?.workflows?.[1]?.steps[0]?.outputs).toEqual([".tmp/other/out.md"]);

    const batch = tab.buildHealthFixManifest(manifest, "fix-workflow-tmp", "*");
    expect(batch.manifest?.workflowsDir).toBeUndefined();
    expect(batch.manifest?.workflows?.[1]?.steps[0]?.outputs).toEqual(["runs/other/out.md"]);
    const remaining = runSquadDoctor(batch.manifest!).findings;
    expect(remaining.filter((f) => f.code === "workflow-tmp-path" || f.code === "workflow-tmp-note-ref")).toEqual([]);
    expect(manifest.workflowsDir).toBe("/tmp/wf-root");

    const healthHtml = tab.renderStaffingHealthView();
    expect(healthHtml).toContain('data-health-fix="fix-workflow-tmp:*"');
    expect(healthHtml).toContain('data-health-fix="fix-workflow-tmp:batch-flow"');
    expect(tab.renderTeamCheck()).toContain('data-health-fix="fix-workflow-tmp:*"');
    expect(tab.errorsMarkup("drawer", ['error workflow-tmp-path workflows.0.steps.0.outputs: step "source" outputs uses temporary path ".tmp/batch/roles.md"'])).toContain('data-health-fix="fix-workflow-tmp:*"');
  });

  it("keeps mounted and relative artifact names linked and rewrites only local prose tokens", () => {
    const manifest = makeManifest({
      sharedMount: "/squad",
      sandbox: { enabled: true },
      workflows: [{
        id: "report",
        steps: [
          { id: "write", title: "Write", runner: "lead", outputs: ["/squad/tmp/report.md"] },
          {
            id: "read", title: "Read", runner: "lead", needs: ["write"], inputs: ["tmp/report.md"],
            notes: "Read tmp/report.md, then compare https://example.com/tmp/report.md.",
          },
        ],
      }],
    });
    const fixed = loadHealthTab(manifest).buildHealthFixManifest(manifest, "fix-workflow-tmp", "report");
    expect(fixed.manifest?.workflows?.[0]?.steps).toMatchObject([
      { outputs: ["runs/report.md"] },
      { inputs: ["runs/report.md"], notes: "Read runs/report.md, then compare https://example.com/tmp/report.md." },
    ]);
  });

  it("resubmits the rejected workflow draft with its live edits and targets only that workflow", async () => {
    const manifest = makeManifest();
    const tab = loadHealthTab(manifest);
    Object.assign(tab.state, {
      add: "workflow",
      workflowProposal: { id: "draft", steps: [{ id: "run", runner: "lead", title: "Run" }] },
    });
    tab.render = vi.fn();
    tab.post = vi.fn().mockResolvedValue({ ok: false });
    const drawer = tab.document.getElementById("drawer");
    drawer.innerHTML = '<input data-f="wfDir" value="/tmp/draft"><input data-f="wfTitle0" value="Edited title">' +
      tab.errorsMarkup("drawer", ['workflow "draft" dir uses temporary path "/tmp/draft"']);
    tab.onPanelClick({ target: drawer.querySelector('[data-health-fix="fix-workflow-tmp:*"]') });
    await setImmediate();

    expect(tab.post).toHaveBeenCalledWith("/plugins/clawsquads/panel/manifest", expect.objectContaining({
      repairWorkflowPaths: "draft",
      manifest: expect.objectContaining({
        workflows: [...manifest.workflows!, {
          id: "draft", dir: "/tmp/draft", steps: [{ id: "run", runner: "lead", title: "Edited title" }],
        }],
      }),
    }), "drawer");
  });
});
