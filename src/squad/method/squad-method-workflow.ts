// The team method, part: workflows, the board and the shared memory.
import { deletedHostAgentReason } from "../../host/host-sandbox.js";
import { listFirstClassMembers, listProjects, listSharedMembers, listWorkflows } from "../../manifest/squad-manifest.js";
import { openShellHandoffIssues } from "../../workflow/artifacts.js";
import { workflowTemporaryDirIssues, workflowTemporaryNoteIssues, workflowTemporaryPathIssues } from "../../workflow/durable-paths.js";
import { resolveBoardAdapterId } from "../../workboard/adapters/index.js";
import { workflowWorkboardConfinementRunners } from "../../workboard/dispatch-confinement.js";
import {
  hostIds,
  pathsRelated,
  type MethodRule,
  type RuleFinding,
} from "./squad-method-kit.js";
import { findDanglingNeeds, findWorkflowCycle } from "../squad-workflow.js";

export const WORKFLOW_RULES: readonly MethodRule[] = [
  {
    code: "workflow-workboard-openshell",
    severity: "warn",
    summary: "workflows explicitly pinned to Workboard do not target OpenShell runners",
    check: (manifest, ctx) => {
      if (ctx.hostConfig === undefined) return [];
      return listWorkflows(manifest).flatMap((workflow, i) => {
        const explicit = (workflow.engine ?? manifest.workflowEngine)?.trim().toLowerCase();
        if (explicit !== "workboard") return [];
        if (resolveBoardAdapterId(manifest, ctx.hostConfig) === "internal") return [];
        const runners = workflowWorkboardConfinementRunners(manifest, workflow, ctx.hostConfig);
        if (!runners.length) return [];
        return [{
          path: `workflows.${i}.engine`,
          message: `workflow ${JSON.stringify(workflow.id)} pins engine "workboard", which rejects restricted cards on OpenShell runners (${runners.join(", ")}).`,
          fix: "Remove engine: \"workboard\" or switch to engine: \"direct\" / \"lobster\" to run on OpenShell.",
        }];
      });
    },
  },
  {
    code: "openshell-handoff",
    severity: "error",
    summary: "OpenShell handoffs have one direct producer, valid names and the required tools",
    check: (manifest, ctx) => listWorkflows(manifest).flatMap((workflow, i) =>
      openShellHandoffIssues(manifest, workflow, ctx.hostConfig).map(({ stepIndex, message }) => ({
        path: `workflows.${i}.steps.${stepIndex}`, message,
      })),
    ),
  },
  {
    code: "workflow-tmp-path",
    severity: "error",
    summary: "saved workflow folders, inputs, and outputs use durable paths, never tmp/.tmp",
    check: (manifest) => [
      ...workflowTemporaryDirIssues(manifest).map(({ path: p, message }) => ({
        path: p,
        message,
        fix: "Link a durable folder or clear this override to use the default organized workflows folder.",
      })),
      ...listWorkflows(manifest).flatMap((workflow, i) =>
        workflowTemporaryPathIssues(manifest, workflow).map(({ stepIndex, field, message }) => ({
          path: `workflows.${i}.steps.${stepIndex}.${field}`,
          message,
          fix: `Move durable workflow inputs and outputs into the workflow folder (<workflowsDir>/${workflow.id}/briefs/, inputs/, or runs/).`,
        })),
      ),
    ],
  },
  {
    code: "workflow-dir-private",
    severity: "error",
    summary: "custom workflow folders never overlap privateRoot",
    check: (manifest) => {
      const out: RuleFinding[] = [];
      if (manifest.workflowsDir && pathsRelated(manifest.workflowsDir, manifest.privateRoot)) {
        out.push({
          path: "workflowsDir",
          message: `workflowsDir ${manifest.workflowsDir} overlaps privateRoot ${manifest.privateRoot}`,
          fix: "Choose a folder outside privateRoot or clear workflowsDir to use <sharedDir>/workflows.",
        });
      }
      listWorkflows(manifest).forEach((workflow, i) => {
        if (workflow.dir && pathsRelated(workflow.dir, manifest.privateRoot)) {
          out.push({
            path: `workflows.${i}.dir`,
            message: `workflow ${JSON.stringify(workflow.id)} dir ${workflow.dir} overlaps privateRoot ${manifest.privateRoot}`,
            fix: "Choose a folder outside privateRoot or clear dir to use the default workflow folder.",
          });
        }
      });
      return out;
    },
  },
  {
    code: "workflow-dir-missing",
    severity: "warn",
    summary: "every linked custom workflow folder exists as a directory",
    check: (manifest, ctx) => {
      const dirs = ctx.workflowDirs;
      if (!dirs) return [];
      const out: RuleFinding[] = [];
      const check = (dir: string, p: string, label: string) => {
        if (!(dir in dirs)) return;
        const found = dirs[dir];
        if (found === true) return;
        const problem = typeof found === "object" ? `could not be read (${found.unreadable})` : "does not exist or is not a directory";
        out.push({
          path: p,
          message: `${label} ${dir} ${problem}`,
          fix: "Save the squad to create the folder, or link an existing readable directory.",
        });
      };
      if (manifest.workflowsDir) check(manifest.workflowsDir, "workflowsDir", "workflowsDir");
      listWorkflows(manifest).forEach((workflow, i) => {
        if (workflow.dir) check(workflow.dir, `workflows.${i}.dir`, `workflow ${JSON.stringify(workflow.id)}'s dir`);
      });
      return out;
    },
  },
  {
    code: "workflow-tmp-note-ref",
    severity: "warn",
    summary: "saved workflow notes and checks do not reference files under tmp/.tmp",
    check: (manifest) => listWorkflows(manifest).flatMap((workflow, i) =>
      workflowTemporaryNoteIssues(manifest, workflow).map(({ stepIndex, message }) => ({
        path: `workflows.${i}.steps.${stepIndex}.notes`,
        message,
        fix: "Move durable briefs, protocols, and scripts out of tmp/.tmp into a permanent directory (for example workflows/ or briefs/).",
      })),
    ),
  },
  {
    code: "workflow-cycle",
    severity: "error",
    summary: "no workflow has a circular dependency",
    check: (m) =>
      listWorkflows(m).flatMap((workflow, i) => {
        const cycle = findWorkflowCycle(workflow.steps);
        return cycle
          ? [{ path: `workflows.${i}`, message: `workflow ${JSON.stringify(workflow.id)} has a circular dependency: ${cycle.join(" -> ")}` }]
          : [];
      }),
  },
  {
    code: "workflow-orphan-step",
    severity: "error",
    summary: "every workflow step's needs name a step in that workflow",
    check: (m) =>
      listWorkflows(m).flatMap((workflow, i) => {
        const stepIndex = new Map(workflow.steps.map((step, j) => [step.id, j] as const));
        return findDanglingNeeds(workflow.steps).map(({ stepId, missing }) => ({
          path: `workflows.${i}.steps.${stepIndex.get(stepId)}.needs`,
          message: `step ${JSON.stringify(stepId)} needs ${missing.map((id) => JSON.stringify(id)).join(", ")}, which ${missing.length === 1 ? "is" : "are"} not a step in this workflow`,
        }));
      }),
  },
  {
    code: "workflow-unknown-runner",
    severity: "error",
    summary: "every workflow step names a real member, shared member, or ephemeral profile",
    check: (m) => {
      const memberIds = new Set(listFirstClassMembers(m).map((member) => member.id));
      const sharedIds = new Set(listSharedMembers(m).map((ref) => ref.id));
      const ephemeralIds = new Set(m.ephemerals.map((ephemeral) => ephemeral.id));
      return listWorkflows(m).flatMap((workflow, i) =>
        workflow.steps.flatMap((step, j) =>
          memberIds.has(step.runner) || sharedIds.has(step.runner) || ephemeralIds.has(step.runner)
            ? []
            : [{ path: `workflows.${i}.steps.${j}.runner`, message: `step ${JSON.stringify(step.id)} names runner ${JSON.stringify(step.runner)}, which is not a member, shared member, or ephemeral of this squad` }],
        ),
      );
    },
  },
  {
    code: "workflow-unknown-ephemeral",
    severity: "error",
    summary: "every workflow step's ephemeral profile exists in the squad",
    check: (m) => {
      const ephemeralIds = new Set(m.ephemerals.map((ephemeral) => ephemeral.id));
      return listWorkflows(m).flatMap((workflow, i) =>
        workflow.steps.flatMap((step, j) =>
          !step.ephemeral || ephemeralIds.has(step.ephemeral)
            ? []
            : [{ path: `workflows.${i}.steps.${j}.ephemeral`, message: `step ${JSON.stringify(step.id)} names ephemeral ${JSON.stringify(step.ephemeral)}, which is not declared in this squad` }],
        ),
      );
    },
  },
  {
    code: "workflow-runner-offline",
    severity: "warn",
    summary: "every member workflow runner exists on the host",
    check: (m, ctx) => {
      const ids = hostIds(ctx);
      if (!ids) return [];
      const memberIds = new Set(
        listFirstClassMembers(m)
          .filter((member) => !ctx.pendingProvisioning || member.source === "host")
          .map((member) => member.id),
      );
      return listWorkflows(m).flatMap((workflow, i) =>
        workflow.steps.flatMap((step, j) =>
          memberIds.has(step.runner) && !ids.has(step.runner)
            ? [{ path: `workflows.${i}.steps.${j}.runner`, message: `step ${JSON.stringify(step.id)}'s runner ${JSON.stringify(step.runner)} is a member with no matching host agent` }]
            : [],
        ),
      );
    },
  },
  {
    code: "workflow-project-missing",
    severity: "warn",
    summary: "every project path exists as a directory",
    check: (m, ctx) => {
      const dirs = ctx.projectDirs;
      if (!dirs) return [];
      return listProjects(m).flatMap((project, i) => {
        const found = dirs[project.path];
        if (found === true) return [];
        const problem = typeof found === "object" ? `could not be read (${found.unreadable})` : "does not exist or is not a directory";
        return [{ path: `projects.${i}.path`, message: `project ${JSON.stringify(project.id)}'s path ${project.path} ${problem}` }];
      });
    },
  },
  {
    code: "board-sync",
    severity: "warn",
    summary: "once the squad's Workboard board exists, it is named for the squad and every card assignee is still a member",
    check: (m, ctx) => {
      const board = ctx.board;
      if (!board) return [];
      // Existence and naming are two different facts: Workboard can create a board implicitly (a
      // card just names it) with no name of its own, so `exists: true` with `name` absent is not
      // "no board" — only a genuinely absent board (nothing in `workboard.boards.list`, i.e. not
      // even one card yet) gets that message, and a named-but-wrong board gets the other one.
      if (!board.exists) {
        return [{ path: "", message: `no Workboard board exists yet for squad ${JSON.stringify(m.id)}` }];
      }
      const out: RuleFinding[] = [];
      const expectedName = m.name ?? m.id;
      if (board.name !== undefined && board.name !== expectedName) {
        out.push({ path: "", message: `the board is named ${JSON.stringify(board.name)}; the squad expects ${JSON.stringify(expectedName)}` });
      }
      const memberIds = new Set([
        ...listFirstClassMembers(m).map((member) => member.id),
        ...listSharedMembers(m).map((ref) => ref.id),
      ]);
      const hostAgentIds = hostIds(ctx);
      for (const assignee of board.cardAssignees) {
        if (!memberIds.has(assignee)) {
          out.push({ path: "", message: `a card is assigned to ${JSON.stringify(assignee)}, who is no longer a member of this squad` });
          continue;
        }
        if (deletedHostAgentReason(ctx.hostConfig, assignee)) {
          out.push({ path: "", message: `a card is assigned to ${JSON.stringify(assignee)}, which is missing from OpenClaw agents config` });
        } else if (hostAgentIds && !hostAgentIds.has(assignee)) {
          out.push({ path: "", message: `a card is assigned to ${JSON.stringify(assignee)}, who has no matching host agent` });
        }
      }
      return out;
    },
  },
  {
    code: "memory-sync",
    severity: "warn",
    summary: "the squad's memory tree exists and holds no scope for a former member",
    check: (m, ctx) => {
      const tree = ctx.memoryTree;
      if (!tree) return [];
      if (tree.unreadable) {
        return [{ path: "", message: `the squad's memory tree directory could not be read (${tree.unreadable})` }];
      }
      if (!tree.dirExists) {
        return [{ path: "", message: "the squad's memory tree directory does not exist" }];
      }
      const memberIds = new Set(listFirstClassMembers(m).map((member) => member.id));
      return tree.memberIdsOnDisk
        .filter((id) => !memberIds.has(id))
        .map((id) => ({ path: "", message: `the memory tree holds a scope for ${JSON.stringify(id)}, who is no longer a member of this squad` }));
    },
  },
];
