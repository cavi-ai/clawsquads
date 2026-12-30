# Changelog

## [Unreleased]

### Changed

- Bundled squads use the host runtime by default. Their workflows verify outputs without adding approval steps. Saved workflows keep their configured decisions.
- Chat requests use the calling agent as coordinator and task-specific profiles by default. Explicit assignments take precedence.
- Short-form production renders and checks the finished cut before packaging it.
- Workflow design and Workshop suggestions use role and skill matches, direct artifact dependencies and checks against the requested result.
- Agent runs follow OpenClaw's timeout settings. OpenShell denials stay in Guard without prompting again in chat.
- Media Studio assigns continuity to its audio and video directors without provisioning separate private profiles.
- Replaced artist/setup-specific handles in the `hip-hop` naming theme with generic original studio handles and removed a host-specific prefix from skill tool-reference detection.
- Decoupled test fixtures from operator-specific agent and MCP server names.

## [1.0.2] - 2026-12-27

### Changed

- Renamed the npm/ClawHub package from `@clawsquads/openclaw-plugin` to `@cavi-ai/clawsquads` to match the `cavi-ai` publisher scope.

## [1.0.1] - 2026-12-26

### Added

- `pnpm eval` runs 9 plugin scenario evals covering roster visibility, proposal checks, card assignment, approval gates, scoped memory, and caller identity.
- `scripts/check-tab.mjs` type-checks the ES-module Control UI tab runtime inside `pnpm typecheck` and `pnpm lint`.
- `scripts/verify-package.mjs` (`prepack`) checks build provenance and required plugin entries, with `openclaw.compat` and `openclaw.build` metadata declared in `package.json`.
- Live gateway MCP server discovery and read-only stdio/`toolFilter.include` probing in **Members → Profile MCP tools**, with 4-tile token-savings KPIs, plugin toolset splitting, and collapsed manual paste fallback.
- Holographic collector trading card modal on Members with tier-coded skin-token foil, 3D hover tilt, capability badges, and Career Record flip.
- **Roster readiness & memory** strip on Members replacing the redundant raw memory dump, with 6 capability KPI bars and a direct link to Library.
- Home squads can authorize standing members to take assignments and run workflow
  steps for another squad. Set `sharedWith` on the home member and `sharedMembers`
  in the consumer squad, in their respective `squad.json` files. View shares under
  **Members → Shared Services**.
- Workflows support Lobster, Direct, Workboard, LangGraph and Swarm adapters.
  Use `workflow engines` and `workflow compare` to inspect their capabilities.
- Doctor flags ephemerals with missing model keys, tool policies, timeouts or
  skill bindings, and surfaces staffing findings under **Members → Staffing & Health**.
- Library readers can remove squad memory facts with **Forget fact**.
- [Profile resets](docs/cli.md#profile): `profile import` can now clear
  an existing profile's model override with `--reset-model`, its skill list
  with `--reset-skills`, or both. Omitting these fields alone preserves them.
- [Setup and runtime checks](docs/setup-runtime.md): `pnpm test:setup-runtime` exercises
  setup, upgrades, profile imports and dispatch with local fixtures. It does
  not verify a live Gateway or sandbox.

### Changed

- Polished **Member matrix** with semantic isolation/handoff pills, nowrap model chips, sticky member column, and direct trading-card triggers.
- Workflows groups **Workflow DAG**, **Swarm Runs** and **Workshop**. Board groups
  **Kanban**, **Dashboards** and **Journey**. Results groups **Overview** and **Run Records**.
- Workflow graphs show runners and dependency state, and Results groups run outcomes,
  timing and token use. Workshop brings workflow proposals and skill changes together.
- Library opens on the map. Select **Map** to hide it and browse the searchable list.

### Fixed

- Workflow step approval and assignment now fail closed when the run ledger is unavailable instead of treating gates as open.
- Member token budgets now enforce across every squad, including a shared member's home budget across consumer squads, and check budgets before new card assignments.
- Squad memory writes and forget require a host-identified caller, and shared sessions are scoped to the consumer squad.
- Member doc sync failures are now surfaced in the CLI and Control UI, and Direct workflow validation and approval binding stay aligned with reviewed work.
- Runtime skill resolution now searches OpenClaw host skill directories (`skills.load.extraDirs` plus standard host skill roots) with case-insensitive/frontmatter slug fallback, matching live Gateway setups across both `doctor` and runtime spawns.
- Skill tool-drift detection ignores data/config code fences and prose field identifiers (such as `selected_character`) while still catching unpermitted tool references.
- Loading the member skill before the template module no longer causes a
  startup error in Node.js.
- Setup now skips missing host workspaces instead of creating them. It respects
  inherited tool restrictions and wildcard rules, and `doctor` distinguishes
  denied worker tools from missing sandbox grants.
- OpenShell now rejects creation policies that do not explicitly start offline.
  In `non-main` mode, only the attached agent's exact main session is exempt
  from the runtime policy check.
- [Restricted card dispatch](docs/dispatch-confinement.md) now explains when a
  sandbox cannot confine work to the local workspace. Workflow resume leaves
  known incompatible cards in place instead of trying to start them.
- Workflow retries recover existing runs and cards. Approval requests stay bound
  to the run and revision the operator reviewed.
- Squad memory recall combines scoped facts with authorized OpenClaw recall where available.
