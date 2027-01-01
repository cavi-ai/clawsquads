// The agent tool behind "ask your agent for a squad". It validates the proposal exactly as approval
// will (manifest parse plus the doctor rule table) and stores it pending; it creates no agent, writes
// no manifest and changes no config. The operator approves in the ClawSquads tab.
import { Type } from "typebox";
import {
  MODEL_ROUTING,
  OPENSHELL_BINARY_PATH_RE,
  OPENSHELL_LANDLOCK_MODES,
  OPENSHELL_NETWORK_PRESETS,
  PROFILE_EFFORT_LEVELS,
  PROFILE_PERSONA_MAX,
  PROFILE_THINKING_LEVELS,
  VOICE_AUTO_MODES,
} from "../../manifest/squad-manifest.js";
import type { OpenClawPluginApi } from "../../../api.js";
import type { ClawCommandRunner } from "../../runners/claws-add-runner.js";
import type { SquadApply } from "../lifecycle/squad-apply-tool.js";
import { evaluateProposal, parseChatSquadProposal, type SquadProposalStore } from "./squad-proposals.js";
import type { SquadRegistry } from "../squad-registry.js";
import { SquadToolError } from "../../workboard/squad-tool-context.js";

export type SquadProposalToolDeps = {
  registry: SquadRegistry;
  store: SquadProposalStore;
  handOff?: SquadApply["handOff"];
  /** Optional host CLI runner enabling live host doctor checks (id-collision, model-unknown, model-unavailable). */
  run?: ClawCommandRunner;
  /** Optional live host config reader for OpenShell and sandbox checks. */
  readHostConfig?: () => unknown;
};

const effortSchema = Type.Union(PROFILE_EFFORT_LEVELS.map((value) => Type.Literal(value)));
const personaSchema = Type.String({ maxLength: PROFILE_PERSONA_MAX, description: "Operating persona and guardrails in Markdown." });
const openshellPolicyParam = Type.Optional(
  Type.Object({
    presets: Type.Optional(Type.Array(Type.Union(OPENSHELL_NETWORK_PRESETS.map((value) => Type.Literal(value))))),
    allowEndpoints: Type.Optional(
      Type.Array(
        Type.Object({
          host: Type.String({ maxLength: 253 }),
          binaries: Type.Array(Type.String({ pattern: OPENSHELL_BINARY_PATH_RE.source, maxLength: 4096 }), {
            minItems: 1, maxItems: 16, description: "Absolute executable paths inside the sandbox allowed to reach this endpoint.",
          }),
          port: Type.Optional(Type.Integer({ minimum: 1, maximum: 65535 })),
          protocol: Type.Optional(Type.Union([Type.Literal("rest"), Type.Literal("websocket")])),
          access: Type.Optional(Type.Union([Type.Literal("read-only"), Type.Literal("read-write")])),
        }),
      ),
    ),
    landlock: Type.Optional(Type.Union(OPENSHELL_LANDLOCK_MODES.map((value) => Type.Literal(value)))),
  }),
);

const member = (specialist: boolean) =>
  Type.Object({
    id: Type.String({ description: "Lower-kebab agent id; unused on the host unless source is \"host\"." }),
    name: Type.Optional(Type.String({ description: "Display name (required for new standing members)." })),
    emoji: Type.Optional(Type.String({ description: "One emoji." })),
    role: Type.String({ description: 'Short role title (<=120 chars), e.g. "builder". Put detailed guidance in persona or why.' }),
    ...(specialist ? {
      domain: Type.Optional(Type.String({ description: "Lower-kebab domain this specialist owns." })),
      delegates: Type.Optional(Type.Array(Type.String(), { description: "Other specialist ids this managed specialist may spawn. Avoid cycles." })),
    } : {}),
    source: Type.Optional(
      Type.Union([Type.Literal("agent"), Type.Literal("template"), Type.Literal("host")], {
        description: '"host" attaches an agent selected by the operator. "template" installs a role template. "agent" creates a standing member.',
      }),
    ),
    model: Type.Optional(Type.String({ description: "Exact host model key copied verbatim from squad_plan_context; omit for host default." })),
    modelWhy: Type.Optional(Type.String({ description: "Required whenever model is set: why this model fits this role (<=600 chars)." })),
    effort: Type.Optional(effortSchema),
    persona: Type.Optional(personaSchema),
    template: Type.Optional(Type.String({ description: 'A stock Template ref such as "stock:builder", or another Template source.' })),
    tools: Type.Optional(
      Type.Object({
        allow: Type.Optional(Type.Array(Type.String(), { description: "Use for a configured tool restriction. Omit to inherit OpenClaw tools." })),
        deny: Type.Optional(Type.Array(Type.String())),
        rules: Type.Optional(Type.Array(Type.Object({
          tool: Type.String(),
          params: Type.Optional(Type.Record(Type.String(), Type.Object({
            required: Type.Optional(Type.Boolean()),
            in: Type.Optional(Type.Array(Type.Union([Type.String(), Type.Number(), Type.Boolean()]))),
            notIn: Type.Optional(Type.Array(Type.Union([Type.String(), Type.Number(), Type.Boolean()]))),
            prefix: Type.Optional(Type.Array(Type.String())),
            denySubstring: Type.Optional(Type.Array(Type.String())),
          }))),
          denyParams: Type.Optional(Type.Array(Type.String())),
        }), { description: "Optional fail-closed argument-level policy rules enforced at runtime." })),
      }),
    ),
    skills: Type.Optional(Type.Array(Type.String(), { description: "Optional SKILL.md paths or directories materialized into the member workspace on up." })),
    voice: Type.Optional(
      Type.Object({
        voiceId: Type.String({ maxLength: 160, description: "Provider-specific custom voice ID." }),
        provider: Type.Optional(Type.String({ maxLength: 64, description: "OpenClaw speech provider id (e.g. openai, elevenlabs, google, edge, tts-local-cli)." })),
        label: Type.Optional(Type.String({ maxLength: 80, description: "Optional display label shown on member cards." })),
        modelId: Type.Optional(Type.String({ maxLength: 120, description: "Optional speech model id." })),
        auto: Type.Optional(Type.Union(VOICE_AUTO_MODES.map((value) => Type.Literal(value)))),
      }),
    ),
    openshellPolicy: openshellPolicyParam,
    why: Type.String({ description: "Which deliverable this member owns and what qualifies it to produce and verify it." }),
  });

const ephemeral = Type.Object({
  id: Type.String({ description: "Lower-kebab ephemeral profile id." }),
  name: Type.Optional(Type.String({ minLength: 1, maxLength: 80, description: "Personal display name or handle." })),
  emoji: Type.Optional(Type.String({ minLength: 1, maxLength: 16, description: "One emoji or short glyph." })),
  role: Type.Optional(Type.String({ minLength: 1, maxLength: 120, description: "Short job title." })),
  purpose: Type.String({ description: "What this spawn-only profile handles." }),
  owner: Type.Optional(Type.String({ description: "Only this standing member may spawn the profile." })),
  memory: Type.Optional(Type.Literal("private", { description: "Private workspace memory across tasks. Requires an owner, sandbox and explicit memory tools." })),
  isolation: Type.Optional(Type.Union([Type.Literal("runtime"), Type.Literal("backing")], { description: "Lane isolation: 'runtime' (default, caller-session hook) or 'backing' (dedicated OpenClaw backing agent)." })),
  model: Type.Optional(Type.String({ description: "Optional exact provider/model key copied verbatim from the host catalog; omit to inherit the host default." })),
  allowedModels: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), {
    minItems: 1,
    maxItems: 16,
    description: "Optional allowlist of exact provider/model keys callers may pick per spawn via params.model.",
  })),
  modelWhy: Type.Optional(Type.String({ description: "Required with model or allowedModels: why it fits this lane (<=600 chars)." })),
  thinking: Type.Optional(Type.Union(PROFILE_THINKING_LEVELS.map((value) => Type.Literal(value)))),
  effort: Type.Optional(effortSchema),
  persona: Type.Optional(personaSchema),
  tools: Type.Optional(
    Type.Object({
      allow: Type.Optional(Type.Array(Type.String(), { description: "Tool names or MCP globs for this profile." })),
      deny: Type.Optional(Type.Array(Type.String())),
      rules: Type.Optional(Type.Array(Type.Object({
        tool: Type.String(),
        params: Type.Optional(Type.Record(Type.String(), Type.Object({
          required: Type.Optional(Type.Boolean()),
          in: Type.Optional(Type.Array(Type.Union([Type.String(), Type.Number(), Type.Boolean()]))),
          notIn: Type.Optional(Type.Array(Type.Union([Type.String(), Type.Number(), Type.Boolean()]))),
          prefix: Type.Optional(Type.Array(Type.String())),
          denySubstring: Type.Optional(Type.Array(Type.String())),
        }))),
        denyParams: Type.Optional(Type.Array(Type.String())),
      }), { description: "Optional fail-closed argument-level policy rules enforced at runtime." })),
    }),
  ),
  skills: Type.Optional(Type.Array(Type.String())),
  runTimeoutSeconds: Type.Optional(Type.Integer({ minimum: 1, maximum: 86_400, description: "Optional max runtime in seconds for native subagent runs." })),
  openshellPolicy: openshellPolicyParam,
  why: Type.Optional(Type.String({ description: "One line explaining why this profile exists." })),
  backingWhy: Type.Optional(Type.String({ description: "Required only when requesting isolation: \"backing\", memory: \"private\", or per-profile openshellPolicy. Runtime-scoped tools.allow/deny/rules create zero backing agents." })),
});

const workflowStep = Type.Object({
  id: Type.String({ description: "Lower-kebab step id." }),
  title: Type.String({ description: "Card title (<=120 chars)." }),
  runner: Type.String({ description: "Standing member id." }),
  needs: Type.Optional(Type.Array(Type.String())),
  notes: Type.Optional(Type.String()),
  priority: Type.Optional(Type.Union([Type.Literal("low"), Type.Literal("normal"), Type.Literal("high"), Type.Literal("urgent")])),
  approval: Type.Optional(Type.Object({ prompt: Type.String({ description: "Only for a decision explicitly reserved by the operator." }) })),
  ephemeral: Type.Optional(Type.String({ description: "Lane for this step: the id of one of this proposal's ephemerals, bare (\"scout\", not \"eph:scout\"). The runner's card then tells it to start that lane with sessions_spawn." })),
  ephemeralMode: Type.Optional(Type.Literal("context", { description: "Consult the runner's own private notes only. Omit when the profile does the work." })),
  inputs: Type.Optional(Type.Array(Type.String(), { description: "Artifact paths consumed by this step." })),
  outputs: Type.Optional(Type.Array(Type.String(), { description: "Artifact paths produced by this step." })),
  check: Type.Optional(Type.String({ description: "Verification condition checked before completing this step (<=1000 chars)." })),
});

const workflow = Type.Object({
  id: Type.String({ description: "Lower-kebab workflow id." }),
  name: Type.Optional(Type.String()),
  goal: Type.Optional(Type.String()),
  project: Type.Optional(Type.String({ description: "Optional declared project id for this workflow." })),
  dir: Type.Optional(Type.String({ description: "Custom absolute workflow folder when specified." })),
  engine: Type.Optional(Type.String({ description: "Requested engine id. Omit to use the squad default." })),
  steps: Type.Array(workflowStep),
});

export function registerSquadProposalTool(api: OpenClawPluginApi, deps: SquadProposalToolDeps): void {
  const { registry, store, run, readHostConfig } = deps;

  api.registerTool(
    (ctx) => ({
      name: "squad_propose",
      label: "Squad propose",
      description:
        "Propose a new squad for setup in the ClawSquads tab. You coordinate it by default. Use ephemeral profiles for delegated tasks. Add standing members only for their own cards, direct chat or delegation. Keep the user's explicit assignments. Proposing creates no agents.",
      parameters: Type.Object({
        goal: Type.String({ description: "What the squad is for." }),
        squad: Type.Object({
          id: Type.String({ description: "Lower-kebab squad id, at most 48 characters." }),
          name: Type.String({ description: "Display name." }),
          modelRouting: Type.Optional(Type.Union(MODEL_ROUTING.map((mode) => Type.Literal(mode)), {
            description: "The operator's routing choice. For local-only, give every managed member and backed profile a verified local model. Never change an attached agent's model.",
          })),
          theme: Type.Optional(Type.String({ description: "Naming and visual theme (e.g. studio, hip-hop, cyberpunk, mythology, noir, reef, rpg, scifi) used for personal agent names separate from their roles." })),
          coordinator: Type.Optional(member(false)),
          specialists: Type.Optional(Type.Array(member(true), { description: "Standing domain owners. Defaults to an empty roster." })),
          ephemerals: Type.Optional(Type.Array(ephemeral, { description: "Task-specific profiles run by the coordinator or their assigned owner." })),
          workflows: Type.Optional(Type.Array(workflow, { description: "Plan delegated work as visible steps. Verify the deliverable in a review or delivery step." })),
          projects: Type.Optional(
            Type.Array(
              Type.Object({
                id: Type.String({ description: "Lower-kebab project id." }),
                name: Type.Optional(Type.String({ description: "Display name." })),
                path: Type.String({ description: "Absolute host path to the project directory." }),
              }),
              { description: "Optional project directories workflows can scope to." },
            ),
          ),
          sandbox: Type.Optional(
            Type.Object({
              enabled: Type.Optional(Type.Boolean()),
              backend: Type.Optional(Type.Union([Type.Literal("docker"), Type.Literal("openshell")])),
              openshellPolicy: openshellPolicyParam,
            }),
          ),
        }),
      }),
      async execute(_toolCallId, params) {
        const input = parseChatSquadProposal(params, ctx.agentId);
        if (!input.ok) {
          throw new SquadToolError(`Squad not proposed:\n- ${input.errors.join("\n- ")}`);
        }
        const { errors, warnings, mode, upgradeDiff } = await evaluateProposal(input.squad, {
          registry,
          draft: true,
          ...(run ? { run } : {}),
          agentId: ctx.agentId,
          ...(readHostConfig ? { hostConfig: readHostConfig() } : {}),
        });
        const stored = await store.put({ goal: input.goal, squad: input.squad }, ctx.agentId ?? "unknown");
        const doctor = { errors, warnings };
        const ok = errors.length === 0;
        const handedTo = ok && ctx.agentId && !warnings.some((issue) => ["proposal-policy", "reserved-lane-model"].includes(issue.code))
          ? await deps.handOff?.({
              proposalId: stored.id, squadId: input.squad.id, proposedBy: ctx.agentId,
              sessionKey: ctx.sessionKey, sessionId: ctx.sessionId,
            }).catch(() => undefined)
          : undefined;
        const next = handedTo
          ? `The system agent (${handedTo}) is handling the approval request. The proposal is also available in ClawSquads.`
          : "Open the ClawSquads tab to approve.";
        const headline = mode === "upgrade"
          ? ok
            ? `Upgrade proposal ${stored.id} stored for existing squad ${input.squad.name} (${input.squad.id}). ${next}`
            : `Upgrade proposal ${stored.id} stored for existing squad ${input.squad.name} (${input.squad.id}), but cannot be approved until these errors are fixed; propose again with the fixes:`
          : ok
            ? `Proposal ${stored.id} for squad ${input.squad.id} is pending. ${next}`
            : `Proposal ${stored.id} for squad ${input.squad.id} is stored but cannot be approved until these errors are fixed; propose again with the fixes:`;
        const lines = [
          headline,
          ...errors.map((issue) => `- error ${issue.code}: ${issue.message}`),
          ...warnings.map((issue) => `- warning ${issue.code}: ${issue.message}`),
        ];
        return {
          content: [{ type: "text", text: lines.join("\n") }],
          details: {
            ok,
            mode,
            proposalId: stored.id,
            ...(upgradeDiff ? { upgradeDiff } : {}),
            doctor,
            next: ok ? next : "Fix the errors and call squad_propose again.",
          },
        };
      },
    }),
    { name: "squad_propose" },
  );
}
