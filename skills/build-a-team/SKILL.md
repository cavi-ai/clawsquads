---
name: build-a-team
description: Propose a team of agents for the operator to approve — build a team, make a squad, set up agents, add specialists — with squad_propose, never by hand-editing squad.json or running init yourself.
---

# Build a team

Propose squads with `squad_propose`; never edit `squad.json` or claim a squad or capability exists before operator approval and execution verification.

## Quick Runbook

### 1. Ask at most 3 questions (skip any already answered)
- What is the team's goal?
- Model routing: `current` (default), `prefer-local`, or `local-only`?
- Any off-limits folders, tools, or actions? (Optional naming theme: `studio`, `hip-hop`, `cyberpunk`, `mythology`, `noir`, `reef`, `rpg`, `scifi`.)

### 2. Call `squad_plan_context` first
Pass `projectPath`, `modelRouting`, and candidate `roles`.
- Reuse `self` (`matchesProject: true`) and existing teammates with `source: "host"` rather than cloning.
- Never attach `missing-workspace` agents. If an agent is `in-squad`, name its squad so the operator can decide whether to reference it via `sharedMembers` (Option B) instead of cloning.
- Copy `model` keys **verbatim** from rows with `available: true` (for `local-only`, require `local: true` on every new member and ephemeral).
- Auto-fill `modelWhy` (`<=600` chars) from `roleMatrix` facts (locality, cost, speed, verified inputs/context). Avoid assigning one provider across every role when alternatives fit better.

### 3. Design a lean, least-privilege roster
- Default to `specialists: []` when one `source: "host"` lead coordinates runtime-scoped `ephemerals`.
- Default to **runtime-scoped ephemerals** (`isolation: "runtime"`). Use `isolation: "backing"` (with `backingWhy` and explicit operator approval of backing IDs) ONLY when a lane needs its own persistent workspace, `memory: "private"`, or `openshellPolicy`.
- Invent a distinct personal `name` for each new member and ephemeral. Use the operator's theme if provided, or choose one that fits the goal. Keep display names separate from roles and preserve the names of existing agents.
- Give managed coordinators/directors a lean `tools.allow` starting from `DIRECTOR_ORCHESTRATOR_TOOLS` (`["read", "write", "edit", "memory_search", "memory_get", "sessions_spawn", "sessions_list", "sessions_history"]`).
- Give every ephemeral explicit least-privilege `tools.allow` (never unscoped defaults), explicit `skills[]`, and an explicit positive `runTimeoutSeconds`. Split large plugin/MCP catalogs (>25 tools) with `squad_profile_mcp` (`clawsquads profile-mcp`).

### 4. Sandbox, projects, and initial workflow
- Use `sandbox: { enabled: true, backend: "openshell" }` for new managed agents; preserve attached host agents' existing sandbox settings.
- Register real workspace roots in `projects[]` (`{ id, path }`) so workflows anchor checkout reuse, disk budgets, and workspace boundaries.
- Ship initial `workflows[]` covering **100% of declared ephemerals** (every `e.id` referenced via `step.ephemeral` or `step.runner`). Add an `approval` gate on publish/risky steps and a separate validator step before approval (see [acceptance and validation contract](../design-a-workflow/SKILL.md#acceptance-and-validation-contract) and [engineering & production workflow hygiene](../design-a-workflow/SKILL.md#engineering--production-workflow-hygiene)).
- For audio/video squads without confirmed native audio input on any host model, note it in `modelWhy` and include a human listen/watch approval gate.

### 5. Submit via `squad_propose` (or emit a `clawsquads-proposal` block)
- Pass lower-kebab `id`, display `name`, `theme`, `modelRouting`, `coordinator`, `specialists`, and optional `sharedMembers`, `ephemerals`, `workflows`, `projects`, `sandbox`.
- If `squad_propose` is unavailable, reply with one fenced `clawsquads-proposal` JSON block and state that the squad does not exist yet.

### 6. Verify doctor output & hand off
- Fix all doctor **errors** and clear avoidable **warnings** (tools, timeouts, prose-unbound skills, missing projects, orphaned ephemerals, roster bloat) before re-proposing.
- Tell the operator to approve the pending proposal in the ClawSquads tab (or follow the `## ClawSquads` note on your next turn).

---

## DOs

- **Keep it lean:** one coordinator plus on-demand runtime-scoped `ephemerals` unless a role genuinely needs persistent cross-session memory or independent chat presence.
- **Scope tools explicitly per role:** declare least-privilege `tools.allow` on every ephemeral and coordinator; never leave `tools` omitted on an ephemeral.
- **Split large plugin/MCP catalogs:** run `squad_profile_mcp` (`clawsquads profile-mcp`) for servers with >25 tools so each role receives only the tool subset it needs.
- **Bind skills explicitly:** every skill named or implied in `purpose`/`persona` must appear as an entry in `skills[]` (file or directory ref) so it loads deterministically.
- **Set explicit timeouts:** declare a positive `runTimeoutSeconds` on every ephemeral matched to its workload (e.g., `120`–`300` for quick checks, `600`–`1800` for builds/research).
- **Register real `projects[]`:** point `projects[].path` at actual repository/workspace directories to anchor checkout reuse, disk budgets, and workspace boundaries.
- **Achieve 100% workflow coverage:** every declared ephemeral must appear in at least one workflow step (`step.ephemeral` or `step.runner`). Remove unused profiles.
- **Enforce production workflow hygiene:** bake checkout reuse, disk budgeting, independent verification, and cleanup accounting into workflow steps and notes.
- **Verify BOTH permitted AND denied actions:** pair every positive smoke check with a negative isolation check proving unauthorized tools, paths, or targets are rejected.
- **Reuse cross-squad services via Option B `sharedMembers`:** declare `sharedWith: ["<consumer-squad>"]` on the home member and reference it in the consumer squad's `sharedMembers[]` instead of cloning an existing agent.
- **Evaluate overlapping roles:** audit any roster over 8 ephemerals and merge duplicates—optimize for effective coverage, not headcount.

## DON'Ts

- **Do not create persistent first-class agents** when runtime-scoped ephemerals suffice.
- **Do not grant every specialist every plugin or MCP wildcard (`*`)**, and do not pair an allow wildcard with `tools.deny` entries (denied tools can still leak into prompts).
- **Do not describe skills only in prose** (`SKILL.md`, `skills/`, skill files) without binding them in `skills[]`.
- **Do not omit `runTimeoutSeconds`** or set it to `0` on ephemerals.
- **Do not leave `projects: []`** on squads with workflows or 3+ ephemerals.
- **Do not leave orphaned specialists** that no workflow step references.
- **Do not claim a capability exists** until execution has been verified with real output and readback (not just config prose).
- **Do not allow self-review** on critical, destructive, or publishing workflows.
- **Do not pad headcount** with overlapping specialist profiles that split context without raising quality or isolation.

---

## Capability Binding Standard

| Role | Required Fields | Verification Gate |
|---|---|---|
| **Coordinator / Lead** | `id`, `role`, `source`, `model` (verbatim available key), `tools.allow` (`DIRECTOR_ORCHESTRATOR_TOOLS` for managed), `identity`, `projects[]` | Can dispatch owned ephemerals and read/write board handoffs; denied direct execution/MCP wildcards |
| **Domain Director** (standing specialist) | `id`, `role`, `domain`, `source`, `model`, `tools.allow` (orchestration only), owned/domain-matched `ephemerals[]` | Can spawn only its owned/domain lanes; denied sibling domain lanes |
| **Execution Specialist** (ephemeral) | `id`, `role`, `purpose`, `owner`, `model`, `tools.allow` (least-privilege, split via `squad_profile_mcp` if >25 MCP tools), `skills[]` (if any skill referenced), `runTimeoutSeconds` (>0), `isolation` (`"runtime"` default) | Referenced in >=1 workflow step; smoke test passes permitted action and rejects out-of-scope tool/path |
| **Reviewer / Verifier** (ephemeral or standing) | Same as Execution Specialist, plus separate session/identity from producer; read-only/test tools preferred, no publish/write-to-target unless explicitly required | Runs against immutable candidate artifact + known-bad case; blocks acceptance on missing/failed check |
| **Shared Service** (`sharedMembers`) | Consumer `sharedMembers[]`: `{ id, homeSquad, role?, domain? }`; Home member: `sharedWith: [<consumer-id>]` (or `["*"]`) | `shared-ref-missing` and `shared-ref-unauthorized` clean; valid as workflow `runner` and Workboard assignee |

---

## Pre-Proposal Completeness Gate

Verify every box before calling `squad_propose`:

- [ ] **Models:** verbatim `available: true` keys from `squad_plan_context` (all `local: true` when `local-only`); no unnecessary single-provider monoculture; `modelWhy` filled.
- [ ] **Skills:** zero prose-only skill references; every required skill explicitly bound in `skills[]`.
- [ ] **Tools:** zero unscoped ephemerals; least-privilege `tools.allow` per role; zero `tools.deny` overlapping allow wildcards; lean `DIRECTOR_ORCHESTRATOR_TOOLS` on managed leads/directors.
- [ ] **Plugins / MCP:** large catalogs (>25 tools) profiled via `squad_profile_mcp` / `clawsquads profile-mcp`; no "all plugins for all agents".
- [ ] **Timeouts:** every ephemeral has an explicit positive `runTimeoutSeconds`.
- [ ] **Projects:** real workspace roots registered in `projects[]` (non-empty for workflow-driven or 3+ ephemeral teams).
- [ ] **Workflow coverage:** 100% of declared ephemerals referenced by at least one workflow step; independent verifier + approval gate before publish/destructive steps.
- [ ] **Isolation & negative tests:** verification workflow tests BOTH permitted actions AND denied actions/paths/tools.
- [ ] **Headcount review:** overlapping roles evaluated and consolidated (`<= 8` ephemerals unless every extra lane has distinct isolation, tools, or throughput justification).
- [ ] **Doctor clean:** zero errors; every warning either fixed or explicitly justified to the operator (including `shared-ref-*`, `ephemeral-missing-tools`, `ephemeral-missing-timeout`, `ephemeral-prose-skill-unbound`, `ephemeral-unreferenced-workflow`, `ephemeral-roster-bloat`, `squad-no-projects`).

## Edge Cases & Reference

- **Cross-squad reuse (Option B):** prefer `sharedMembers` over duplicating a specialist across squads; authorize consumers via `sharedWith` on the home squad manifest.
- **Local setup / GGUF lookup:** direct the operator to `openclaw onboard` (llama.cpp); only pass `ggufSearch` (`Qwen3.5`, `Gemma-4`, `Llama-3`) or `refreshModels: true` on request.
- **Bundled presets:** when a preset matches, point to the **New squad** view or `clawsquads init --preset <name>` (supports `--specialist`, `--member-name`, `--skin`, and hybrid host overrides).
- **Reserved lane models & backings:** operators may set `CLAWSQUADS_RESERVED_LANE_MODELS` and approve persistent backing IDs via `clawsquads up --approve-backing <id ...>`.
