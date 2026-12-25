---
name: build-a-team
description: Propose a team of agents for the operator to approve — build a team, make a squad, set up agents, add specialists — with squad_propose, never by hand-editing squad.json or running init yourself.
---

# Build a team

Propose squads with `squad_propose`; never edit `squad.json` or claim a squad exists before the operator approves it.

## Quick Runbook

1. **Ask at most 3 questions** (skip any already answered):
   - What is the team's goal?
   - Model routing: `current` (default), `prefer-local`, or `local-only`?
   - Any off-limits folders/tools/actions? (Optional naming theme: `studio`, `hip-hop`, `cyberpunk`, `mythology`, `noir`, `reef`, `rpg`, `scifi`.)

2. **Call `squad_plan_context` first** (pass `projectPath`, `modelRouting`, and candidate `roles`).
   - Review the returned `roleMatrix`; reuse `self` (`matchesProject: true`) and existing teammates with `source: "host"` rather than cloning.
   - Never attach `missing-workspace` agents. If an agent is `in-squad`, name its squad so the operator can decide.
   - Copy `model` keys **verbatim** from rows with `available: true` (for `local-only`, require `local: true` on every new member and ephemeral).
   - Auto-fill `modelWhy` (`<=600` chars) from `roleMatrix` facts (locality, cost, speed, verified inputs/context). Avoid assigning one provider across every role when alternatives fit better.

3. **Keep the roster lean & runtime-scoped by default.**
   - Prefer `specialists: []` when one `source: "host"` lead coordinates scoped `ephemerals`.
   - Default to **runtime-scoped ephemerals** (prompt + tool policy enforced on the caller's session). Use `isolation: "backing"` (with `backingWhy` and explicit operator approval of backing IDs) ONLY when a lane needs its own persistent workspace, `memory: "private"`, or `openshellPolicy`.
   - Give every new member/ephemeral a **thematic personal `name` separate from its `role`** (e.g., `Maya` / `"marketing lead"`, never `"Lead"` or `"Backend Dev"`).
   - Set lean `tools.allow` on managed coordinators/directors with ephemerals: start from `DIRECTOR_ORCHESTRATOR_TOOLS` (`["read", "write", "edit", "memory_search", "memory_get", "sessions_spawn", "sessions_list", "sessions_history"]`). For large MCP servers (>25 tools), split with `squad_profile_mcp`.

4. **Default sandbox & initial workflow.**
   - Use `sandbox: { enabled: true, backend: "openshell" }` for new managed agents; keep attached host agents' existing sandbox settings.
   - Include an initial `workflows` DAG when the goal spans multiple handoffs, with an `approval` gate on publish/risky steps and a separate validator step before approval (see [acceptance and validation contract](../design-a-workflow/SKILL.md#acceptance-and-validation-contract)).
   - For audio/video squads without confirmed native audio input on any host model, note it in `modelWhy` and include a human listen/watch approval gate.

5. **Call `squad_propose` (or emit a `clawsquads-proposal` block).**
   - Pass lower-kebab `id`, display `name`, `theme`, `modelRouting`, `coordinator`, `specialists`, and optional `ephemerals`, `workflows`, `projects`, `sandbox`.
   - If `squad_propose` is unavailable, reply with one fenced `clawsquads-proposal` JSON block and state that the squad does not exist yet.

6. **Verify doctor output & hand off.**
   - Fix any doctor errors and re-propose until clean; report any warnings.
   - Tell the operator to approve the pending proposal in the ClawSquads tab (or follow the `## ClawSquads` note on your next turn).

## Edge Cases & Reference

- **Local setup / GGUF lookup:** direct the operator to `openclaw onboard` (llama.cpp); only pass `ggufSearch` (`Qwen3.5`, `Gemma-4`, `Llama-3`) or `refreshModels: true` on request.
- **Bundled presets:** when a preset matches, point to the **New squad** view or `clawsquads init --preset <name>` (supports `--specialist`, `--member-name`, `--skin`, and hybrid host overrides).
- **Reserved lane models & backings:** operators may set `CLAWSQUADS_RESERVED_LANE_MODELS` and approve persistent backing IDs via `clawsquads up --approve-backing <id ...>`.
