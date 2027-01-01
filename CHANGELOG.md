# Changelog

## [1.0.3] - 2027-01-01

### Added

- Revise a saved workflow in the design drawer or draft one from a Workshop signal. Review temporary path repairs before saving.
- Use [`workflow resume`](docs/cli.md#workflow-resume) for the exact Workboard card under review. LangGraph prints each prompt with its thread, step and interrupt ID.
- [Swarm exports](docs/workflows.md#export-to-swarm) support specialist-owned runtime profiles. Each delegated step identifies its launcher, and the bundle carries tool policies for scheduled and on-demand profiles.
- Native OpenClaw Swarm collectors can run scoped ephemeral profiles with one-shot results and configured model, skill, and tool policies.
- The squad coordinator can list, start, and advance saved workflows from chat. Workboard cards and workflow run records link to their OpenClaw sessions.
- Workboard cards have a cancel action. Cancelling a held workflow step asks for confirmation before discarding affected worktrees and unmerged commits.
- **Members → Staffing & Health** groups findings and offers fixes for temporary workflow paths and profile setup issues. **Library → Connections** shows which storage and knowledge adapters are connected.
- The [`journal-run` skill](skills/journal-run/SKILL.md) records run outputs, usage, and recurring friction for workflow improvement.
- Ephemeral profiles can declare exact per-spawn model choices with `allowedModels`. Portable profile imports and exports preserve the profile owner.

### Changed

- Bundled squads use the host runtime by default. Their workflows verify outputs without adding approval steps. Saved workflows keep their configured decisions.
- Chat requests use the calling agent as coordinator and task-specific profiles by default. Explicit assignments take precedence.
- Short-form production renders and checks the finished cut before packaging it.
- Workflow design and Workshop suggestions use role and skill matches, direct artifact dependencies and checks against the requested result.
- Agent runs follow OpenClaw's timeout settings. OpenShell denials stay in Guard without prompting again in chat.
- Media Studio assigns continuity to its audio and video directors without provisioning separate private profiles.
- The `hip-hop` naming theme uses generic studio handles.
- Squad guidance loads through the plugin's member skill and session context. Skill edits and reversions use OpenClaw Skill Workshop.
- Control UI shows structured squad notices for results that need attention and handles routine updates without adding chat messages.

### Fixed

- Preserve saved approval receipts and pending workflow decisions when upgrading.
- Allow squad upgrades to change idle workflows and remove stale schedules. Keep unresolved LangGraph decisions reachable during edits.
- Prevent path repairs from merging distinct workflow outputs or dropping handoffs.
- Show whether proposed profiles use a runtime lane or a dedicated agent.
- Verify the running Gateway build after a live local install.
- Keep approvals bound to the run and revision under review, preserve resumable checkpoints when an approval fails, and block conflicting edits while a workflow is active.
- Enforce squad and member budgets before Direct workflow starts and approvals. Stop assignments to deleted agents and allow eligible cards to be reassigned.
- Preserve existing model choices and fallbacks when reapplying a squad. Authorized shared members link to model settings in their home squad.
- Verify handoffs against the consumer's board, workflow revision, run, and completed parent. Keep archived cards from advancing dependent work.
- Deduplicate completed card samples and keep run reports scoped to the recorded workflow and its linked cards.
- Render briefs and notes with Markdown headings, tables, and lists while preserving literal text inside code spans.
- Include the Control UI assets and the workflow principles reference in the packaged plugin.

### Security

- Enforce lane tool policies on proxied calls and keep model routing and sandbox restrictions in effect during delegation.
- Reject unsafe links in captured pages and update the lockfile to `minimatch` 11.0.31 and `ws` 8.23.4.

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
