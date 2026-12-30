import { describe, expect, it } from "vitest";
import { instantiatePreset } from "../../src/templates/presets.js";
import { privateStudio } from "../helpers/private-studio.js";
import { parseSquadManifest } from "../../src/manifest/squad-manifest.js";
import { resolveProvisioning } from "../../src/squad/lifecycle/squad-provisioning.js";
import { buildSquadPlan } from "../../src/squad/lifecycle/squad-plan.js";
import { buildSquadRoster } from "../../src/squad/squad-roster.js";
import { buildSquadBrief, formatSquadBriefDetail } from "../../src/squad/health/squad-brief.js";
import { runSquadDoctor } from "../../src/squad/health/squad-doctor.js";
import { parseSquadProposalInput, proposalManifestObject } from "../../src/squad/proposals/squad-proposals.js";
import { memberMatrix } from "../../src/control-ui/data/views/member-matrix.js";
import type { LiveData } from "../../src/control-ui/data/live-data.js";
import { formatStepCardNotes, parseStepCardNotes } from "../../src/squad/squad-workflow.js";
import { buildWorkflowStepCardSpec, workflowRevision } from "../../src/workflow/workflow-run.js";
import { validateWorkflowProposal } from "../../src/workflow/workflow-proposals.js";
import { validateSquadPipeline } from "../../src/workflow/lobster/lobster-pipeline.js";
import { compileLangGraphSpec } from "../../src/workflow/adapters/langgraph-adapter.js";
import { compileDeclarativeGraphV1 } from "../../src/workflow/declarative-graph.js";
import { transferNames } from "../../src/workflow/artifacts.js";

const install = { squadId: "studio", sharedDir: "/srv/studio/shared", privateRoot: "/srv/studio/private" };
async function studio() {
  const parsed = parseSquadManifest(instantiatePreset(await privateStudio(), install));
  if (!parsed.ok) throw new Error(parsed.errors.join(", "));
  return parsed.manifest;
}

describe("Media Studio", () => {
  it("keeps both directors in charge on Workboard, Lobster and LangGraph", async () => {
    const manifest = await studio();
    expect(runSquadDoctor(manifest).findings.filter(f => f.severity === "error")).toEqual([]);
    expect(formatSquadBriefDetail(buildSquadBrief(manifest, "studio-audio")!)).toContain("private notes from studio-sound-notes");
    expect(manifest.workflows!.map(wf => wf.id)).toEqual(["episode-review", "episode-production"]);
    for (const workflow of manifest.workflows!) {
      expect(validateWorkflowProposal(manifest, workflow).ok).toBe(true);
      const pipeline = validateSquadPipeline(manifest, workflow);
      const graph = compileLangGraphSpec(manifest, workflow);
      const portable = compileDeclarativeGraphV1(manifest, workflow);
      if (!pipeline.ok) throw new Error(pipeline.errors.join(", "));
      if (!graph.ok) throw new Error(graph.errors.join(", "));
      if (!portable.ok) throw new Error(portable.errors.join(", "));
      expect(pipeline.approvalSteps).toEqual([]);
      expect(graph.spec.interruptBefore).toEqual([]);
      expect(graph.spec.waves).toEqual(pipeline.waves);
      if (workflow.id === "episode-production") {
        expect(pipeline.waves).toEqual([["prep"], ["audio-brief", "video-brief"], ["plan-review"]]);
        expect(workflow.steps.at(-1)?.outputs).toEqual(["production-plan.md"]);
      }
      for (const step of workflow.steps) {
        for (const input of transferNames(manifest, step.inputs)) {
          const producers = workflow.steps.filter(parent => step.needs?.includes(parent.id) && transferNames(manifest, parent.outputs).includes(input));
          expect(producers, input).toHaveLength(1);
        }
      }
      const directorSteps = workflow.steps.filter(step => step.ephemeral);
      expect(directorSteps.map(s => [s.runner, s.ephemeral])).toEqual([
        ["studio-audio", "studio-sound-notes"], ["studio-video", "studio-cut-notes"],
      ]);
      for (const step of directorSteps) {
        const built = buildWorkflowStepCardSpec({ manifest, workflow, step, run: 1, parents: step.needs! });
        if (!built.ok) throw new Error(built.errors.join("; "));
        expect(built.spec.agentId).toBe(step.runner);
        const notes = built.spec.notes!;
        expect(notes).toContain(`label exactly "eph:${step.ephemeral}"`);
        expect(notes).toContain("You own this step");
        expect(notes).toContain("without further delegation");
        expect(notes).toContain("Never send any child this card, its id, your claim token");
        expect(notes).toContain("squad_handoff");
        expect(notes).toContain("Required attachments: " + step.outputs![0]);
        expect(notes).not.toMatch(/Lane:|Lane handoff|does this step, not you/);
        const brief = parseStepCardNotes(notes);
        expect(brief).toMatchObject({ profile: step.ephemeral, ephemeralMode: "context", inputs: step.inputs, outputs: step.outputs });
        expect(brief.text).toContain(step.notes);
        expect(brief.text).not.toContain("your claim token");
        expect(pipeline.yaml).toContain(`Consult ${step.ephemeral} for private context only`);
        expect(portable.graph.nodes.find(node => node.id === step.id)?.kind).toBe("agent");
        expect(graph.spec.nodes.find(node => node.id === step.id)).toMatchObject({
          kind: "standing", ephemeralMode: "context", ephemeral: step.ephemeral,
          openclawTool: { args: { workflow: workflow.id, step: step.id, member: step.runner, notes } },
        });
      }
    }
  });

  it("requires explicit, owned private context and leaves execution profiles unchanged", async () => {
    const manifest = await studio();
    const workflow = manifest.workflows![0]!;
    const step = workflow.steps.find(s => s.ephemeral)!;
    const revision = workflowRevision(workflow);
    const localNotes = formatStepCardNotes(step, manifest, false)!;
    expect(localNotes).toContain("You own this step");
    expect(localNotes).not.toContain("squad_handoff");
    const modified = localNotes.replace("You own this step.", "Changed instruction.");
    expect(parseStepCardNotes(modified)).not.toHaveProperty("ephemeralMode");
    expect(parseStepCardNotes(modified).text).toContain("Changed instruction.");
    for (const change of [{ ephemeral: undefined }, { ephemeral: "unknown" }, { runner: "studio-video" }]) {
      const draft = { ...workflow, steps: [{ ...step, needs: [], ...change }] };
      expect(validateWorkflowProposal(manifest, draft).ok).toBe(false);
      expect(parseSquadManifest({ ...manifest, workflows: [draft] }).ok).toBe(false);
    }
    const plain = { ...manifest, ephemerals: manifest.ephemerals.map(p => ({ ...p, memory: undefined })) };
    expect(validateWorkflowProposal(plain, workflow).ok).toBe(false);
    expect(parseSquadManifest(plain).ok).toBe(false);
    delete step.ephemeralMode;
    expect(workflowRevision(workflow)).not.toBe(revision);
    expect(formatStepCardNotes(step, manifest)).toContain("Lane handoff:");
    expect(parseStepCardNotes(formatStepCardNotes(step, manifest)!)).not.toHaveProperty("ephemeralMode");
  });

  it("gives each director only its specialist and its own private profile", async () => {
    const manifest = await studio();
    const plan = buildSquadPlan(manifest);
    const charter = plan.actions.find(a => a.kind === "file" && a.target.endsWith("SQUAD.md"));
    if (charter?.kind !== "file" || !("contents" in charter)) throw new Error("Missing studio charter");
    expect(charter.contents).toContain("may spawn studio-mixer");
    expect(charter.contents).toContain("owner studio-video · private workspace memory");
    const { patch, backings } = resolveProvisioning(manifest, plan, {});
    const agents = patch.agents.entries;
    expect(backings.map(b => b.owner)).toEqual(["studio-audio", "studio-video"]);
    expect(agents["studio-audio"]?.subagents?.allowAgents).toEqual(["studio-mixer", backings[0]!.agentId]);
    expect(agents["studio-video"]?.subagents?.allowAgents).toEqual(["studio-editor", backings[1]!.agentId]);
    expect(agents["studio-mixer"]?.subagents?.allowAgents).toEqual([]);
    expect(agents["studio-editor"]?.subagents?.allowAgents).toEqual([]);
    expect(agents["studio-producer"]?.subagents?.allowAgents).toEqual(["studio-audio", "studio-editor", "studio-mixer", "studio-video"]);
    expect(buildSquadRoster(manifest, "studio-audio").ephemerals.map(p => p.id)).toEqual(["studio-sound-notes"]);
    expect(buildSquadRoster(manifest, "studio-editor").ephemerals).toEqual([]);
    const audio = buildSquadBrief(manifest, "studio-audio")!;
    expect(audio.profiles.map(p => p.id)).toEqual(["studio-sound-notes"]);
    expect(audio.self.delegates).toEqual(["studio-mixer"]);
    expect(audio.routing.find(r => r.to === "studio-mixer")?.how).toBe('sessions_spawn with agentId "studio-mixer"');
    expect(buildSquadBrief(manifest, "studio-producer")?.profiles).toEqual([]);
    const hostConfig = { agents: { defaults: { subagents: { maxSpawnDepth: 1 } } } };
    expect(runSquadDoctor(manifest, { hostConfig }).findings).toContainEqual(expect.objectContaining({ code: "delegation-depth" }));
  });

  it("refuses duplicate, cyclic, cross-owner and missing targets before provisioning", async () => {
    const manifest = await studio();
    for (const delegates of [["studio-audio"], ["studio-mixer", "studio-mixer"], ["studio-producer"], ["outside"]]) {
      const draft = structuredClone(manifest);
      draft.specialists[0]!.delegates = delegates;
      expect(parseSquadManifest(draft).ok).toBe(false);
    }
    const cycle = structuredClone(manifest);
    cycle.specialists[2]!.delegates = ["studio-audio"];
    cycle.specialists[0]!.delegates = ["studio-video"];
    expect(parseSquadManifest(cycle).ok).toBe(false);
    manifest.ephemerals[0]!.owner = "studio-video";
    expect(parseSquadManifest(manifest).ok).toBe(false);
  });

  it("carries a proposal's directions and private memory through the approval manifest", () => {
    const proposed = parseSquadProposalInput({ goal: "Weekly episodes", squad: {
      id: "studio", name: "Studio", coordinator: { id: "lead", role: "producer", name: "Producer", why: "Brief" },
      specialists: [
        { id: "audio", domain: "audio", role: "audio director", name: "Audio", delegates: ["mix"], why: "Direction" },
        { id: "mix", domain: "mix", role: "mixer", name: "Mixer", why: "Technical review" },
      ],
      ephemerals: [{ id: "notes", purpose: "Continuity", owner: "audio", memory: "private",
        tools: { allow: ["memory_search", "memory_get", "write"] } }],
    } });
    if (!proposed.ok) throw new Error(proposed.errors.join(", "));
    const result = parseSquadManifest(proposalManifestObject(proposed.squad, install));
    if (!result.ok) throw new Error(result.errors.join(", "));
    expect(result.manifest.specialists[0]!.delegates).toEqual(["mix"]);
    expect(result.manifest.ephemerals[0]).toMatchObject({ owner: "audio", memory: "private" });
  });

  it("separates configured child models, caller-dependent routes and observed use", async () => {
    const manifest = await studio();
    manifest.ephemerals.push({ id: "shared", purpose: "Check facts" });
    const cfg = { agents: { entries: { "studio-audio": { model: "local/sound" }, "studio-video": { model: "local/film" } } } };
    const live = { gateway: { ok: true, data: {} }, cards: { ok: true, data: { list: [] } }, usage: { ok: true, data: {} } } as unknown as LiveData;
    const matrix = memberMatrix(manifest, cfg, live);
    expect(matrix.routes.shared).toEqual({ source: "Varies by caller" });
    const routed = memberMatrix(manifest, { agents: { ...cfg.agents, defaults: { subagents: { model: "local/child" } } } }, live);
    expect(routed.routes["studio-sound-notes"]?.model).toEqual("local/child");
    expect(routed.rows.find(row => row[0]?.startsWith("studio-sound-notes"))?.slice(4, 6)).toEqual(["local/child · Default subagents.model", "—"]);
  });

  it("renders identity display names and only labels actionable approvals in memberMatrix", async () => {
    const manifest = await studio();
    manifest.coordinator.identity = { name: "Producer" };
    manifest.specialists[0]!.identity = { name: "Audio Lead" };
    const coordId = manifest.coordinator.id;
    const specId = manifest.specialists[0]!.id;
    const live = {
      gateway: { ok: true, data: {} },
      usage: { ok: true, data: {} },
      cards: {
        ok: true,
        data: {
          list: [
            { id: "c-real", title: "Ready gate", status: "blocked", agentId: coordId, awaitingApproval: true, updatedAt: 2 },
            { id: "c-stale", title: "Old hold", status: "todo", agentId: specId, awaitingApproval: true, updatedAt: 1 },
          ],
          pendingApprovals: [{ cardId: "c-real" }],
        },
      },
    } as unknown as LiveData;
    const matrix = memberMatrix(manifest, {}, live);
    expect(matrix.rows[0]?.[0]).toMatch(/^Producer\b/);
    expect(matrix.rows[0]?.[8]).toBe("Approval · Ready gate");
    expect(matrix.rows[1]?.[0]).toMatch(/^Audio Lead\b/);
    expect(matrix.rows[1]?.[8]).toBe("todo · Old hold");
  });
});
