// Generic OSS Declarative Graph v1 schema and bidirectional converters between declarative DAG
// JSON specs (step / agent / worker / approval nodes with depends/after edges, inputs/outputs,
// resources, check, run) and ClawSquads `SquadWorkflow` definitions.
import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import path from "node:path";
import { z } from "zod";
import type { SquadManifest, SquadWorkflow, SquadWorkflowStep } from "../manifest/squad-manifest.js";
import { computeWaves } from "../squad/squad-workflow.js";
import { clipText } from "../values.js";

const NODE_ID_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const GRAPH_KINDS = ["step", "agent", "worker", "approval"] as const;

function isNormalizedRelativePath(value: string): boolean {
  if (!value || /[\x00-\x1f\\:]/.test(value)) return false;
  if (path.posix.isAbsolute(value)) return false;
  const parts = value.split("/");
  if (parts.some((segment) => segment === "..")) return false;
  return path.posix.normalize(value) === value;
}

const relPathSchema = z
  .string()
  .min(1)
  .max(240)
  .refine(isNormalizedRelativePath, "must be a normalized relative path with forward slashes and no '..' segments");

const nodeIdSchema = z.string().regex(NODE_ID_RE, "node id must start with a letter and use letters, digits, -, or _");

export const declarativeGraphNodeSchema = z
  .object({
    id: nodeIdSchema,
    kind: z.enum(GRAPH_KINDS),
    depends: z.array(nodeIdSchema).max(32).optional(),
    after: z.array(nodeIdSchema).max(32).optional(),
    inputs: z.array(relPathSchema).max(16).optional(),
    outputs: z.record(nodeIdSchema, relPathSchema).optional(),
    resources: z.array(nodeIdSchema).max(16).optional(),
    check: nodeIdSchema.optional(),
    run: nodeIdSchema.optional(),
    task: z.string().max(4096).optional(),
    level: nodeIdSchema.optional(),
  })
  .strict();

export const declarativeGraphV1Schema = z
  .object({
    version: z.literal(1),
    id: nodeIdSchema,
    description: z.string().max(2000).optional(),
    levels: z.array(nodeIdSchema).min(2).max(8).optional(),
    nodes: z.array(declarativeGraphNodeSchema).min(1).max(32),
  })
  .strict()
  .superRefine((graph, ctx) => {
    const seen = new Set<string>();
    const outputOwners = new Map<string, string>();
    for (let i = 0; i < graph.nodes.length; i += 1) {
      const node = graph.nodes[i]!;
      if (seen.has(node.id)) {
        ctx.addIssue({ code: "custom", path: ["nodes", i, "id"], message: `duplicate node id ${JSON.stringify(node.id)}` });
      }
      seen.add(node.id);
      if (node.kind === "step" && !node.run) {
        ctx.addIssue({ code: "custom", path: ["nodes", i, "run"], message: `step node ${JSON.stringify(node.id)} requires a run hook` });
      }
      if (node.kind !== "step" && node.run) {
        ctx.addIssue({ code: "custom", path: ["nodes", i, "run"], message: `only kind "step" may declare run` });
      }
      if (node.kind === "approval" && (node.check || (node.outputs && Object.keys(node.outputs).length > 0))) {
        ctx.addIssue({ code: "custom", path: ["nodes", i], message: `approval node ${JSON.stringify(node.id)} cannot declare outputs or check` });
      }
      if (node.level && (!graph.levels || !graph.levels.includes(node.level))) {
        ctx.addIssue({ code: "custom", path: ["nodes", i, "level"], message: `level ${JSON.stringify(node.level)} is not declared in graph.levels` });
      }
      const outPaths = Object.values(node.outputs ?? {});
      for (const outPath of outPaths) {
        const owner = outputOwners.get(outPath);
        if (owner) {
          ctx.addIssue({ code: "custom", path: ["nodes", i, "outputs"], message: `output ${JSON.stringify(outPath)} collides with node ${JSON.stringify(owner)}` });
        } else {
          outputOwners.set(outPath, node.id);
        }
        if ((node.inputs ?? []).includes(outPath)) {
          ctx.addIssue({ code: "custom", path: ["nodes", i, "inputs"], message: `path ${JSON.stringify(outPath)} cannot be both input and output` });
        }
      }
    }
    for (let i = 0; i < graph.nodes.length; i += 1) {
      const node = graph.nodes[i]!;
      for (const dep of [...(node.depends ?? []), ...(node.after ?? [])]) {
        if (!seen.has(dep) || dep === node.id) {
          ctx.addIssue({ code: "custom", path: ["nodes", i], message: `node ${JSON.stringify(node.id)} references invalid dependency ${JSON.stringify(dep)}` });
        }
      }
    }
  });

export type DeclarativeGraphV1 = z.infer<typeof declarativeGraphV1Schema>;

function graphErrors(error: z.ZodError): string[] {
  return error.issues.map((issue) => issue.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue.message);
}

function toSquadId(raw: string): string {
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  return (cleaned.slice(0, 48) || "step").replace(/-+$/g, "");
}

export type ImportDeclarativeGraphOptions = {
  defaultRunner: string;
  runnerByKind?: Partial<Record<(typeof GRAPH_KINDS)[number], string>>;
  ephemeralByNode?: Record<string, string>;
  project?: string;
};

/** Converts a declarative Graph v1 JSON object into a validated ClawSquads `SquadWorkflow`. */
export function importDeclarativeGraphToSquadWorkflow(
  rawGraph: unknown,
  options: ImportDeclarativeGraphOptions,
): { ok: true; workflow: SquadWorkflow; graph: DeclarativeGraphV1 } | { ok: false; errors: string[] } {
  const parsed = declarativeGraphV1Schema.safeParse(rawGraph);
  if (!parsed.success) {
    return { ok: false, errors: graphErrors(parsed.error) };
  }
  const graph = parsed.data;
  const idMap = new Map<string, string>();
  const usedIds = new Set<string>();
  for (const node of graph.nodes) {
    let candidate = toSquadId(node.id);
    if (usedIds.has(candidate)) {
      let n = 2;
      while (usedIds.has(`${candidate.slice(0, 44)}-${n}`)) n += 1;
      candidate = `${candidate.slice(0, 44)}-${n}`;
    }
    usedIds.add(candidate);
    idMap.set(node.id, candidate);
  }

  const steps: SquadWorkflowStep[] = graph.nodes.map((node) => {
    const id = idMap.get(node.id)!;
    const rawNeeds = [...new Set([...(node.depends ?? []), ...(node.after ?? [])])];
    const needs = rawNeeds.map((dep) => idMap.get(dep)!);
    const titleSource = node.task?.trim() || node.id;
    const title = clipText(titleSource, 120);
    const runner = options.runnerByKind?.[node.kind] ?? options.defaultRunner;
    const noteParts: string[] = [];
    if (node.task && node.task.trim().length > 120) noteParts.push(node.task.trim());
    if (node.kind !== "agent") noteParts.push(`Kind: ${node.kind}`);
    if (node.run) noteParts.push(`Run hook: ${node.run}`);
    if (node.level) noteParts.push(`Level: ${node.level}`);
    if (node.resources?.length) noteParts.push(`Resources: ${node.resources.join(", ")}`);
    const outputs = node.outputs ? Object.values(node.outputs) : [];
    const ephemeral = options.ephemeralByNode?.[node.id] ?? options.ephemeralByNode?.[id];
    const step: SquadWorkflowStep = {
      id,
      title,
      runner,
      ...(needs.length ? { needs } : {}),
      ...(ephemeral ? { ephemeral } : {}),
      ...(node.inputs?.length ? { inputs: node.inputs } : {}),
      ...(outputs.length ? { outputs } : {}),
      ...(node.check ? { check: `Hook: ${node.check}` } : {}),
      ...(noteParts.length ? { notes: clipText(noteParts.join("\n"), 2000) } : {}),
      ...(node.kind === "approval" ? { approval: { prompt: clipText(node.task?.trim() || `Approve ${node.id}?`, 300) } } : {}),
    };
    return step;
  });

  try {
    computeWaves(steps);
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)] };
  }

  const workflow: SquadWorkflow = {
    id: toSquadId(graph.id),
    name: clipText(graph.id, 120),
    ...(graph.description ? { goal: clipText(graph.description, 2000) } : {}),
    ...(options.project ? { project: options.project } : {}),
    steps,
  };
  return { ok: true, workflow, graph };
}

function toGraphNodeId(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!cleaned) return "node";
  return /^[A-Za-z]/.test(cleaned) ? cleaned.slice(0, 64) : `n_${cleaned}`.slice(0, 64);
}

/** Exports a ClawSquads `SquadWorkflow` into a declarative Graph v1 JSON specification. */
export function compileDeclarativeGraphV1(
  _manifest: SquadManifest,
  workflow: SquadWorkflow,
): { ok: true; graph: DeclarativeGraphV1 } | { ok: false; errors: string[] } {
  try {
    computeWaves(workflow.steps);
  } catch (error) {
    return { ok: false, errors: [formatErrorMessage(error)] };
  }
  const graphId = toGraphNodeId(workflow.id);
  const nodeIdMap = new Map<string, string>();
  const used = new Set<string>();
  for (const step of workflow.steps) {
    let candidate = toGraphNodeId(step.id);
    if (used.has(candidate)) {
      let n = 2;
      while (used.has(`${candidate.slice(0, 60)}_${n}`)) n += 1;
      candidate = `${candidate.slice(0, 60)}_${n}`;
    }
    used.add(candidate);
    nodeIdMap.set(step.id, candidate);
  }

  const nodes: DeclarativeGraphV1["nodes"] = workflow.steps.flatMap((step): DeclarativeGraphV1["nodes"] => {
    const id = nodeIdMap.get(step.id)!;
    const isApproval = Boolean(step.approval);
    const depends = [...new Set((step.needs ?? []).map((need) => nodeIdMap.get(need)!))];
    const outputs: Record<string, string> = {};
    (step.outputs ?? []).forEach((outPath, idx) => {
      outputs[`out_${idx + 1}`] = outPath;
    });
    const hasOutputs = Object.keys(outputs).length > 0;
    const execKind = step.ephemeral && step.ephemeralMode !== "context" ? "worker" : "agent";
    if (isApproval && hasOutputs) {
      let gateId = toGraphNodeId(`approve_${id}`);
      if (used.has(gateId)) {
        let n = 2;
        while (used.has(`${gateId.slice(0, 60)}_${n}`)) n += 1;
        gateId = `${gateId.slice(0, 60)}_${n}`;
      }
      used.add(gateId);
      return [
        {
          id: gateId,
          kind: "approval",
          ...(depends.length ? { depends } : {}),
          ...(step.approval!.prompt ? { task: clipText(step.approval!.prompt, 4096) } : {}),
        },
        {
          id,
          kind: execKind,
          depends: [gateId],
          ...(step.inputs?.length ? { inputs: step.inputs } : {}),
          outputs,
          ...(step.title ? { task: clipText(step.title, 4096) } : {}),
        },
      ];
    }
    const task = isApproval ? step.approval!.prompt : step.title;
    return [
      {
        id,
        kind: isApproval ? "approval" : execKind,
        ...(depends.length ? { depends } : {}),
        ...(step.inputs?.length ? { inputs: step.inputs } : {}),
        ...(hasOutputs ? { outputs } : {}),
        ...(task ? { task: clipText(task, 4096) } : {}),
      },
    ];
  });

  const graph: DeclarativeGraphV1 = {
    version: 1,
    id: graphId,
    ...(workflow.goal ? { description: clipText(workflow.goal, 2000) } : {}),
    nodes,
  };
  const parsed = declarativeGraphV1Schema.safeParse(graph);
  return parsed.success ? { ok: true, graph: parsed.data } : { ok: false, errors: graphErrors(parsed.error) };
}
