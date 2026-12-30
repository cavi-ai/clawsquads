---
name: build-a-team
description: Propose a team of agents for the operator to approve — build a team, make a squad, set up agents, add specialists — with squad_propose, never by hand-editing squad.json or running init yourself.
---

# Build a team

Propose squads with `squad_propose`; never edit `squad.json` or claim a squad or capability exists before operator approval and execution verification. Follow [Canonical principles](../../docs/principles.md).

## Quick Runbook

### 1. Ask at most 3 questions (skip any already answered)
- What is the team's goal?
- Model routing: `current` (default), `prefer-local`, or `local-only`?
- Any off-limits folders, tools, or actions, plus any decisions the operator explicitly reserves for human approval? (Optional naming theme: `studio`, `hip-hop`, `cyberpunk`, `mythology`, `noir`, `reef`, `rpg`, `scifi`.)

### 2. Call `squad_plan_context` first
Pass `projectPath`, `modelRouting`, and candidate `roles`.
- Reuse `self` (`matchesProject: true`) and existing teammates with `source: "host"` rather than cloning.
- Never attach `missing-workspace` agents. If an agent is `in-squad`, name its squad so the operator can decide whether to reference it via `sharedMembers` (Option B) instead of cloning.
- Copy `model` keys **verbatim** from rows with `available: true` (for `local-only`, require `local: true` on every new member and ephemeral).
- Auto-fill `modelWhy` (`<=600` chars) from `roleMatrix` facts (locality, cost, speed, verified inputs/context) when pinning models.

### 3. Design a lean roster
- Default to `specialists: []` when one `source: "host"` lead coordinates runtime-scoped `ephemerals`.
- Default to **runtime-scoped ephemerals** (`isolation: "runtime"`). Use `isolation: "backing"` (with `backingWhy` and explicit operator approval of backing IDs) ONLY when a lane needs its own persistent workspace, `memory: "private"`, or `openshellPolicy`.
- Invent a distinct personal `name` for each new member and ephemeral. Use the operator's theme if provided, or choose one that fits the goal. Keep display names separate from roles and preserve the names of existing agents.
- Leave standing members' `tools` omitted by default so they keep OpenClaw's full native toolset plus squad `alsoAllow` grants; add `tools.allow` or `tools.deny` only when the operator explicitly wants a narrower role boundary.
- `model` and `tools.allow` on ephemerals are optional: omit `model` to inherit the caller/host default model, and set `tools.allow` when scoping least-privilege tools for a lane. Bind explicit `skills[]` whenever a lane relies on skills. `runTimeoutSeconds` is optional: set it only when the operator asks for a run limit or a lane has a known bounded workload. Split large plugin/MCP catalogs (>25 tools) with `squad_profile_mcp` (`clawsquads profile-mcp`).

### 4. Sandbox, projects, and initial workflow
- Default to host runtime: `sandbox: { enabled: false }`. Opt into `sandbox: { enabled: true, backend: "docker" }` or `sandbox: { enabled: true, backend: "openshell" }` only when container/sandbox isolation is explicitly wanted; preserve attached host agents' existing sandbox settings.
- Register real workspace roots in `projects[]` (`{ id, path }`) when the squad works in existing repositories or directories.
- Ship initial `workflows[]` for the lanes the operator asked for, following [Canonical principles](../../docs/principles.md). Use automated proof everywhere (an independent validator step with positive and negative checks); add a human `approval` gate ONLY for decisions the operator explicitly reserves (see [acceptance and validation contract](../design-a-workflow/SKILL.md#acceptance-and-validation-contract) and [engineering & production workflow hygiene](../design-a-workflow/SKILL.md#engineering--production-workflow-hygiene)).
- For audio/video squads without confirmed native audio input on any host model, note it in `modelWhy` and ask whether the operator wants to reserve a human listen/watch `approval` gate.

### 5. Submit via `squad_propose` (or emit a `clawsquads-proposal` block)
- Pass lower-kebab `id`, display `name`, `theme`, `modelRouting`, `coordinator`, `specialists`, and optional `ephemerals`, `workflows`, `projects`, `sandbox`. Add `sharedMembers` post-approval in `squad.json` (or Members > Shared Services).
- If `squad_propose` is unavailable, reply with one fenced `clawsquads-proposal` JSON block and state that the squad does not exist yet.

### 6. Verify doctor output & hand off
- Fix all doctor **errors** and clear avoidable **warnings** (prose-unbound skills, broken references, unsafe wildcards) before re-proposing.
- Tell the operator to approve the pending proposal in the ClawSquads tab (or follow the `## ClawSquads` note on your next turn).

---

## DOs

- **Keep it lean:** one coordinator plus on-demand runtime-scoped `ephemerals` unless a role genuinely needs persistent cross-session memory or independent chat presence.
- **Default to host runtime (`sandbox: { enabled: false }`):** only opt into `docker` or `openshell` when the operator explicitly asks for sandbox isolation.
- **Use optional `model` and `tools.allow` purposefully on ephemerals:** omit `model` to inherit the host default, or pin a verbatim `available: true` model key when a lane needs a specific tier; set `tools.allow` when scoping least-privilege tools for a lane.
- **Split large plugin/MCP catalogs:** run `squad_profile_mcp` (`clawsquads profile-mcp`) for servers with >25 tools so each role receives only the tool subset it needs.
- **Bind skills explicitly:** every skill named or implied in `purpose`/`persona` must appear as an entry in `skills[]` (file or directory ref) so it loads deterministically.
- **Treat `runTimeoutSeconds` as optional:** leave it unset unless the operator wants a run limit; never invent one.
- **Register real `projects[]`** when the squad works in existing repositories: point `projects[].path` at actual directories.
- **Enforce production workflow hygiene:** bake independent verification into workflow steps and notes.
- **Verify BOTH permitted AND denied actions:** when a role or lane declares explicit restrictions, pair every positive smoke check with a negative isolation check proving unauthorized tools, paths, or targets are rejected.
- **Reuse cross-squad services via Option B `sharedMembers`:** declare `sharedWith: ["<consumer-squad>"]` on the home member and reference it in the consumer squad's `sharedMembers[]` instead of cloning an existing agent.
- **Avoid overlapping roles:** consolidate duplicate profiles—optimize for effective coverage, not headcount.

## DON'Ts

- **Do not create persistent first-class agents** when runtime-scoped ephemerals suffice.
- **Do not pair an allow wildcard with `tools.deny` entries** (denied tools can still leak into prompts), and do not grant every ephemeral every plugin or MCP wildcard (`*`).
- **Do not describe skills only in prose** (`SKILL.md`, `skills/`, skill files) without binding them in `skills[]`.
- **Do not inject default token budgets or `runTimeoutSeconds`** the operator did not ask for.
- **Do not claim a capability exists** until execution has been verified with real output and readback (not just config prose).
- **Do not allow self-review** on critical, destructive, or publishing workflows.
- **Do not pad headcount** with overlapping specialist profiles that split context without raising quality or isolation.

---

## Capability Binding Standard

| Role | Fields | Verification Gate |
|---|---|---|
| **Coordinator / Lead** | `id`, `role`, `source`, `identity`, `projects[]`; optional `model` (verbatim available key) and `tools` (omit to keep OpenClaw's native tools + squad grants) | Can dispatch owned ephemerals and read/write board handoffs |
| **Domain Specialist** (standing specialist) | `id`, `role`, `domain`, `source`, `identity`; optional `model`, `tools`, and owned/domain-matched `ephemerals[]` | Can run its domain work and spawn its owned/domain lanes |
| **Execution Specialist** (ephemeral) | `id`, `role`, `purpose`, `owner`, `isolation` (`"runtime"` default); optional `model` (inherits host default when omitted), `tools.allow` (when scoping least-privilege tools; split via `squad_profile_mcp` if >25 MCP tools), `skills[]` (if any skill referenced), `runTimeoutSeconds` | Smoke test passes permitted action and (when scoped) rejects out-of-scope tool/path |
| **Reviewer / Verifier** (ephemeral or standing) | Same as Execution Specialist, plus separate session/identity from producer; read-only/test tools preferred when scoped, no publish/write-to-target unless explicitly required | Runs against immutable candidate artifact + known-bad case; blocks acceptance on missing/failed check |
| **Shared Service** (`sharedMembers`) | Consumer `sharedMembers[]`: `{ id, homeSquad, role?, domain? }`; Home member: `sharedWith: [<consumer-id>]` (or `["*"]`) | `shared-ref-missing` and `shared-ref-unauthorized` clean; valid as workflow `runner` and Workboard assignee |

---

## Pre-Proposal Completeness Gate

Verify every box before calling `squad_propose`:

- [ ] **Sandbox:** `sandbox: { enabled: false }` by default unless container/OpenShell isolation is explicitly requested.
- [ ] **Models:** any pinned `model` uses verbatim `available: true` keys from `squad_plan_context` (all `local: true` when `local-only`); omit `model` on ephemerals that should inherit the host default; fill `modelWhy` when pinning models.
- [ ] **Skills:** zero prose-only skill references; every required skill explicitly bound in `skills[]`.
- [ ] **Tools:** standing members keep native tools by default unless explicitly narrowed; optional least-privilege `tools.allow` on scoped ephemerals; zero `tools.deny` overlapping allow wildcards.
- [ ] **Plugins / MCP:** large catalogs (>25 tools) profiled via `squad_profile_mcp` / `clawsquads profile-mcp`; no "all plugins for all agents".
- [ ] **Workflow gates:** automated proof everywhere (independent verifier with positive/negative checks); human `approval` gate ONLY for decisions the operator explicitly reserves (see [Canonical principles](../../docs/principles.md)); organized durable workflow folders (`<workflowsDir>/<workflow-id>/{briefs,inputs,runs}/`, default `<sharedDir>/workflows/<workflow-id>/`, or custom linked `workflowsDir`/`dir`; never `tmp`, `.tmp`, or `/tmp`).
- [ ] **Isolation & negative tests:** verification workflow tests permitted actions and any declared denied actions/paths/tools.
- [ ] **Doctor clean:** zero errors; every remaining warning either fixed or explicitly justified to the operator (including `shared-ref-*` and `ephemeral-prose-skill-unbound`).

## Edge Cases & Reference

- **Cross-squad reuse (Option B):** prefer `sharedMembers` over duplicating a specialist across squads; authorize consumers via `sharedWith` on the home squad manifest.
- **Local setup / GGUF lookup:** direct the operator to `openclaw onboard` (llama.cpp); only pass `ggufSearch` (`Qwen3.5`, `Gemma-4`, `Llama-3`) or `refreshModels: true` on request.
- **Bundled presets:** when a preset matches, point to the **New squad** view or `clawsquads init --preset <name>` (supports `--specialist`, `--member-name`, `--skin`, and hybrid host overrides).
- **Reserved lane models & backings:** operators may set `CLAWSQUADS_RESERVED_LANE_MODELS` and approve persistent backing IDs via `clawsquads up --approve-backing <id ...>`.
