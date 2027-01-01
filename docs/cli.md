---
title: CLI reference
description: Every `openclaw clawsquads` command, subcommand, flag and default.
order: 6
---

# CLI reference

All commands live under `openclaw clawsquads`. See [Concepts](./concepts.md) for the vocabulary, [Manifest](./manifest.md) for the file the commands read and write, and [Workflows](./workflows.md) for workflow semantics.

## Conventions

- **Selecting a squad.** Commands that act on one squad take `--squad <id>` (a squad in the squads home) or `--manifest <path>` (a manifest file). Where a table lists both, pass one. Commands marked **`--squad` required** accept no manifest path.
- **`--json`.** Almost every command accepts `--json` and prints a machine-readable document instead of log lines.
- **Refusals.** A refused command exits with code `1`. With `--json` it prints `{ "ok": false, "errors": [...] }`; otherwise it logs one line per error.
- **Repeatable flags** (`--specialist`, `--member-name`, `--only`, `--skip`) may be given several times.
- **Squads home.** The default location of manifests is `<squadsDir>/<id>/squad.json`; `<squadsDir>` comes from the plugin config (see [Manifest](./manifest.md)).

## Setup

| Command | Purpose |
| --- | --- |
| `init` | Write a squad manifest from a preset or from explicit members. |
| `adopt` | Write a manifest from an existing host team. |
| `presets` | List available presets. |
| `plan` | Show everything `apply` would create. |
| `apply` | Create directories and seed files; print or apply the agent config patch. |
| `up` | Create every member, write per-member config, then verify. |
| `setup system-agent` | Give the gateway's system agent the `squad_apply` tool and the apply-squad skill. |

### `init`

Writes a squad manifest. Use `adopt` to attach an existing host team.

| Flag | Default | Description |
| --- | --- | --- |
| `--id <squad-id>` | required | Squad id. |
| `--preset <name>` | `starter-squad` unless `--coordinator` is supplied | Preset to build the squad from. |
| `--coordinator <agent-id>` | — | Coordinator agent id. With `--preset`, an agent the host already has leads the preset's squad. |
| `--specialist <agent-id>` | — | Domain specialist agent id (repeatable). |
| `--name <name>` | — | Display name. |
| `--member-name <id=name>` | — | Display name for a preset member (repeatable). |
| `--skin <skin>` | preset's skin | Override the tab skin. |
| `--model-routing <mode>` | — | `current`, `prefer-local` or `local-only`. |
| `--local-model <key>` | — | Host-listed local model for new members and profiles. |
| `--backend <backend>` | selected preset's setting, otherwise `off` | Select `openshell`, `docker` or `off` for the host runtime. |
| `--openshell-presets <presets>` | — | Comma-separated OpenShell network presets (`github,npm,pypi`). |
| `--shared <path>` | `<squadsDir>/<id>/shared` | Shared directory. |
| `--private <path>` | `<squadsDir>/<id>/private` | Private workspaces root. |
| `--manifest <path>` | `<squadsDir>/<id>/squad.json` | Manifest path to write. |
| `--force` | off | Write even when the doctor reports errors. |
| `--up` | off | After writing, install every member (`init` + `up`). |
| `--acknowledge-template-risk` | off | Accept the host's trust warnings for template members (local Template projects are not scanned by ClawHub). |
| `--approve-backing <ids...>` | — | With `--up`, approve the exact persistent backing agent IDs reported by provisioning. |
| `--json` | off | Print JSON. |

```sh
openclaw clawsquads init --id research-desk --preset media-production --up
```

### `adopt`

Writes a manifest from a native team: the coordinator and its `subagents.allowAgents` (or `--specialist` / `--solo`), attached as host members.

| Flag | Default | Description |
| --- | --- | --- |
| `--coordinator <agent-id>` | required | The team's coordinator. |
| `--id <squad-id>` | required | Squad id. |
| `--specialist <agent-id>` | — | Explicit specialist to include (repeatable). |
| `--solo` | off | Adopt only the coordinator as a one-member squad when no specialists are configured. |
| `--name <name>` | — | Display name. |
| `--json` | off | Print JSON. |

```sh
openclaw clawsquads adopt --id ops --coordinator lead --specialist analyst
```

### `presets`

Lists available squad presets. Flag: `--json`.

```sh
openclaw clawsquads presets --json
```

### `plan`

Shows every directory, file and agent a squad `apply` would create. Flags: `--manifest <path>`, `--squad <id>`, `--json`.

```sh
openclaw clawsquads plan --squad research-desk
```

### `apply`

Creates squad directories and seed files, then prints the agent config patch, or applies it with `--write`.

| Flag | Default | Description |
| --- | --- | --- |
| `--manifest <path>` / `--squad <id>` | — | Select the squad. |
| `--write` | off | Apply the per-member config patch (tool grant, shared mount) to the host config instead of printing it. |
| `--approve-backing <ids...>` | — | Approve the reported persistent backing agent IDs before preparing the squad. |
| `--json` | off | Print JSON. |

```sh
openclaw clawsquads apply --squad research-desk --write
```

### `up`

Creates every member (`agents add`, or `templates add` for a template member), writes the per-member config back, then verifies.

Flags: `--manifest <path>`, `--squad <id>`, `--acknowledge-template-risk`, `--approve-backing <ids...>`, `--json`. Approve only the exact persistent backing agent IDs reported by provisioning.

```sh
openclaw clawsquads up --squad research-desk
```

### `setup system-agent`

Gives the configured system agent the `squad_apply` tool and the apply-squad skill. The agent can then ask you to approve a squad plan filed from chat. Without this setup, review pending plans in the ClawSquads tab. Use `--json` for the grant and skill status. Setup exits `1` on failure.

```sh
openclaw clawsquads setup system-agent
```

## Lifecycle

### `list`

Every squad in the squads home (and the configured manifest outside it), with install state. Flag: `--json`.

### `status`

Shows whether each member's workspace and the shared directory exist. JSON also includes `sharedMembers` when the squad has authorized references. Flags: `--manifest <path>`, `--squad <id>`, `--json`.

### `brief`

Prints a standing member's squad brief: teammates, workflows, profiles and routing.

| Flag | Default | Description |
| --- | --- | --- |
| `--member <id>` | the coordinator | Standing member id. |
| `--squad <id>` / `--manifest <path>` | — | Select the squad. |
| `--json` | off | Print JSON. |

```sh
openclaw clawsquads brief --squad research-desk --member analyst
```

### `assign`

Creates a Workboard card for a squad task, assigned to a standing member; Workboard runs it.

| Flag | Default | Description |
| --- | --- | --- |
| `--member <id>` | — | Standing member the card is assigned to. |
| `--task <text>` | — | What the card asks the member to do. |
| `--notes <text>` | — | Card notes. |
| `--priority <priority>` | `normal` | `low`, `normal`, `high` or `urgent`. |
| `--board <id>` | the squad id | Board id. |
| `--labels <items>` | — | Comma-separated labels. |
| `--manifest <path>` / `--squad <id>` | — | Select the squad. |
| `--json` | off | Print JSON. |

```sh
openclaw clawsquads assign --squad research-desk --member analyst --task "Summarize the Q3 report" --priority high
```

### `remove`

Removes the per-member config the plugin wrote: the tool grant and the shared mount. Flags: `--manifest <path>`, `--squad <id>`, `--json`.

### `disband`

Disbands a squad. Its agents stay with their workspaces; the manifest, history, member config and squad files are removed.

| Flag | Default | Description |
| --- | --- | --- |
| `--squad <id>` | required | Squad to disband. |
| `--yes` | off | Confirm the disband. |
| `--json` | off | Print JSON. |

```sh
openclaw clawsquads disband --squad research-desk --yes
```

### `identity set`

Writes a member's cosmetic identity to the manifest, and to the host once the member is installed.

| Flag | Description |
| --- | --- |
| `--member <id>` | Member id (standing member or ephemeral profile). |
| `--name <name>` | Display name (standing members and ephemeral profiles). |
| `--emoji <emoji>` | A single emoji. |
| `--avatar <value>` | Data URI or https URL (provisioned members); a workspace-relative path otherwise. |
| `--theme <theme>` | Host identity theme, not the tab skin (standing members only). |
| `--manifest <path>` / `--squad <id>` | Select the squad. |
| `--json` | Print JSON. |

```sh
openclaw clawsquads identity set --squad research-desk --member analyst --emoji "🔎"
```

### `dashboard seed`

Idempotently creates a squad's starter themed dashboard tab and widgets.

| Flag | Default | Description |
| --- | --- | --- |
| `--squad <id>` / `--manifest <path>` | — | Select the squad. |
| `--session <sessionKey>` | coordinator main session | Target session key. |
| `--force` | off | Re-place widgets even if the tab already has them. |
| `--json` | off | Print JSON. |

```sh
openclaw clawsquads dashboard seed --squad research-desk
```

## Workflows

`openclaw clawsquads workflow <subcommand>`. Subcommands with `--squad` required take no manifest path. See [Workflows](./workflows.md).

| Subcommand | Purpose |
| --- | --- |
| `list` | List a squad's saved workflows. |
| `remove` | Delete a saved workflow. |
| `propose` | Submit a workflow for operator approval. |
| `pending` | List proposals waiting for approval. |
| `withdraw` | Remove one pending proposal. |
| `validate` | Check that workflows compile to runnable pipelines. |
| `run` / `resume` | Run a workflow; resume or cancel a paused checkpoint. |
| `schedule` / `unschedule` | Start a workflow on a schedule through the host's Automations. |
| `grade` / `grades` / `rate` | Audit a run, list grades, add an operator score. |
| `engines` / `export` / `compare` / `import-graph` | Workflow engine adapters. |

### `workflow list`

Flags: `--squad <id>` (required), `--json`.

### `workflow remove`

The squad's history keeps the version before the removal.

| Flag | Default | Description |
| --- | --- | --- |
| `--squad <id>` | required | Squad id. |
| `--workflow <id>` | required | Workflow to delete. |
| `--yes` | off | Confirm the delete. |
| `--json` | off | Print JSON. |

### `workflow propose`

Submits a complete workflow for review in the tab. Reuse the saved workflow ID to propose a revision. A distinct ID creates a separate workflow. The manifest changes only when the operator approves the proposal.

| Flag | Default | Description |
| --- | --- | --- |
| `--squad <id>` | required | Squad id. |
| `--file <path>` | JSON on stdin | Workflow JSON file. |
| `--by <agent-id>` | — | The agent submitting the proposal. |
| `--json` | off | Print JSON. |

```sh
openclaw clawsquads workflow propose --squad research-desk --file ./weekly-digest.json
```

### `workflow pending`

Flags: `--squad <id>` (required), `--json`.

### `workflow withdraw`

Flags: `--squad <id>` (required), `--workflow <id>` (required, workflow id of the pending proposal), `--json`.

### `workflow validate`

Validates one or all workflows in a squad compile to runnable `.lobster` pipeline YAML. Exits `1` unless every workflow validates.

Flags: `--squad <id>` (required), `--workflow <id>` (only this workflow), `--json`.

```sh
openclaw clawsquads workflow validate --squad research-desk
```

### `workflow run`

Runs a workflow through a registered engine adapter. Lobster is the default when the workflow and squad leave the engine unset. Compatibility checks can select a fallback. Exits `1` when the run fails.

| Flag | Default | Description |
| --- | --- | --- |
| `--squad <id>` | required | Squad id. |
| `--workflow <id>` | required | Workflow to run. |
| `--engine <engine>` | workflow or squad engine, otherwise `lobster` | Built-in adapters are `lobster`, `direct`, `workboard`, `langgraph` and `swarm`. |
| `--gateway-url <url>` | — | Loopback gateway base URL for `/tools/invoke`. |
| `--gateway-token <token>` | — | Bearer token for `/tools/invoke`. |
| `--dry-run` | off | Validate without executing. Direct and Lobster write a pipeline; other adapters report validation and export metadata. |
| `--json` | off | Print JSON. |

```sh
openclaw clawsquads workflow run --squad research-desk --workflow weekly-digest --dry-run
```

### `workflow resume`

Resumes or cancels a paused workflow checkpoint. An interrupted Direct run can be cancelled by run ID. Review its agent sessions before starting a new run. Exits `1` on failure.

For Workboard, run `resume` with the workflow and step to see the pending prompt, card, run and approval ID. This first command leaves the card on hold. Use the displayed ID with `--approve`, `--reject` or `--cancel`. A changed card requires a fresh review. Answer active OpenClaw requests in OpenClaw. If cancellation would discard worktrees, review and confirm it in the ClawSquads tab.

```sh
openclaw clawsquads workflow resume --engine workboard --squad research-desk \
  --workflow weekly-digest --step review
openclaw clawsquads workflow resume --engine workboard --squad research-desk \
  --workflow weekly-digest --step review --approval-id <id> --approve
```

For LangGraph, `run` and `resume` print the thread and each pending prompt. Pass the displayed `--workflow`, `--thread-id` and `--step` for the selected prompt. Include its `--approval-id` when present. A decision can return another set of interrupts.

| Flag | Default | Description |
| --- | --- | --- |
| `--squad <id>` | required | Squad that owns the checkpoint. |
| `--engine <engine>` | inferred | Select the engine that started the run. |
| `--token <token>` | — | Lobster resume token. |
| `--approval-id <id>` | — | Workboard review ID, Lobster approval ID or LangGraph interrupt ID. |
| `--run-id <id>` | — | Direct run ID. |
| `--thread-id <id>` | — | Remote engine thread, such as LangGraph. |
| `--workflow <id>` | Required for Workboard, otherwise inferred from the Direct run ID or the first workflow | Workflow associated with the checkpoint. |
| `--step <id>` | — | Step awaiting approval. |
| `--approve` | off (approve is the default action) | Approve the checkpoint. |
| `--reject` | off | Reject the checkpoint. |
| `--cancel` | off | Cancel the checkpoint. |
| `--gateway-url <url>` / `--gateway-token <token>` | — | As for `run`. |
| `--json` | off | Print JSON. |

### `workflow schedule` / `unschedule`

`schedule` starts a workflow on a schedule through the host's Automations. It uses the workflow's engine, then the squad's engine, then Workboard. `unschedule` removes the automation.

| Flag | Applies to | Description |
| --- | --- | --- |
| `--squad <id>`, `--workflow <id>` | both | Required. |
| `--cron <expr>` | schedule | Cron expression, such as `"0 9 * * 1-5"`. |
| `--tz <iana>` | schedule | Timezone for `--cron` or `--at`. |
| `--every <duration>` | schedule | Interval, such as `6h`. |
| `--at <when>` | schedule | One start at an ISO time. |
| `--disabled` | schedule | Save the automation switched off (default off). |
| `--json` | both | Print JSON. |

```sh
openclaw clawsquads workflow schedule --squad research-desk --workflow weekly-digest --cron "0 9 * * 1" --tz UTC
```

### `workflow grade` / `grades` / `rate`

`grade` runs an isolated, impartial elite-model audit of a workflow run and stores the grade. `grades` lists stored grades and trends. `rate` adds an optional operator score and comment to a grade.

| Command | Flags |
| --- | --- |
| `grade` | `--squad <id>` (required), `--workflow <id>` (required), `--run <number>` (default: latest), `--auditor-model <model>` (default: best elite cross-provider model), `--json` |
| `grades` | `--squad <id>` (required), `--workflow <id>`, `--limit <n>` (default `20`), `--json` |
| `rate` | `--grade <id>` (required), `--score <0-100>`, `--comment <text>`, `--json` |

```sh
openclaw clawsquads workflow grade --squad research-desk --workflow weekly-digest
```

### Engine adapters

| Command | Flags |
| --- | --- |
| `workflow engines` | `--json`. Lists registered engine adapters and their capabilities. |
| `workflow export` | `--squad <id>` (required), `--workflow <id>` (required), `--engine <engine>` (`langgraph`, `lobster`, or `swarm`, default `langgraph`), `--format <format>` (for langgraph: `json`, `python` or `graph-v1`; for swarm: `json` or `markdown`; default `json`), `--out <path>` (default: stdout), `--json` (wrap export metadata) |
| `workflow compare` | `--squad <id>` (required), `--workflow <id>` (required), `--json`. Compares validation, host compatibility and exports across registered adapters. |
| `workflow import-graph` | `--squad <id>` (required), `--file <path>` (required, declarative Graph v1 JSON), `--runner <id>` (default: coordinator), `--project <id>`, `--by <agent-id>`, `--json`. Files a pending proposal; writes no manifest. |

```sh
openclaw clawsquads workflow export --squad research-desk --workflow weekly-digest --engine langgraph --format python --out ./digest.py
```

## Workshop

`openclaw clawsquads workshop <subcommand>`: pending workflow proposals plus workflow and squad suggestions. All subcommands require `--squad <id>`.

| Subcommand | Flags | Purpose |
| --- | --- | --- |
| `list` | `--json` | List what waits in the Workshop. |
| `show` | `--id <item>` (required), `--json` | Show a signal's evidence and draft instructions or a proposal's diff. |
| `draft` | `--id <item>` (required), `--json` | Ask the coordinator to draft from a signal and print the unsaved workflow as JSON. |
| `apply` | `--id <item>` (required), `--json` | Save a pending proposal to the squad and keep the previous manifest in history. |
| `discard` | `--id <item>` (required), `--json` | Drop an item: a suggestion stays out of the list, a pending proposal is removed. |

Item ids come from `workshop list`.

```sh
openclaw clawsquads workshop list --squad research-desk
openclaw clawsquads workshop draft --squad research-desk --id <signal>
openclaw clawsquads workshop apply --squad research-desk --id <proposal>
```

## Ledger and history

### `ledger`

`openclaw clawsquads ledger <subcommand>`: run history and version stamps. Each subcommand exits `1` when the ledger store is unavailable.

| Subcommand | Flags | Purpose |
| --- | --- | --- |
| `report` | `--member <id>`, `--squad <id>`, `--since <YYYY-MM-DD>` (UTC), `--json` | Summarize recorded run outcomes per member and in total. |
| `stamp` | `--manifest <path>`, `--squad <id>`, `--json` | Record every standing member's installed skill state. |
| `export` | `--out <file>` (required, `.jsonl`), `--json` | Export every recorded run and stamp as JSON Lines. |
| `compare` | `--member <id>` (required), `--json` | Compare a member's two latest version stamps. |
| `record` | `--card <id>`, or `--workflow <id>` with `--squad <id>` / `--manifest <path>` and optional `--run <n>` (default: newest run); `--md`, `--json`, `--html <path>` | Quality record of one card or one workflow run: outcome, review, time, tokens by member and model. `--html` writes a report page to a new file (with `--workflow`). |
| `backfill` | `--squad <id>`, `--json` | Fill in cost for runs that already have tokens, via `sessions.usage`. On demand only. |

```sh
openclaw clawsquads ledger report --squad research-desk --since 2026-01-01
```

### `history`

`openclaw clawsquads history <subcommand>`: the revisions kept for a squad's manifest and its version. Every subcommand takes `--squad <id>` or `--manifest <path>`, and `--json`.

| Subcommand | Extra flags | Purpose |
| --- | --- | --- |
| `list` | — | List the current revision and kept ones, newest first. |
| `diff` | `--from <rev>` (required), `--to <rev>` (default: current) | Show what changed between two revisions. |
| `restore` | `--rev <n>` (required) | Make a kept revision the manifest again; the replaced manifest is kept. |
| `undo` | — | Restore the revision before the current one. |
| `bump` | `--part <part>` (required: `major`, `minor` or `patch`) | Raise one part of the squad's version. |

Revision numbers are integers ≥ 1.

```sh
openclaw clawsquads history diff --squad research-desk --from 3
```

### `library`

Sets up the squad library on the Knowledge plugin. Every subcommand takes `--manifest <path>`, `--squad <id>` and `--json`.

| Subcommand | Extra flags | Purpose |
| --- | --- | --- |
| `plan` | `--mode <mode>`, `--switch-memory` | Show the config changes a setup would make; changes nothing. |
| `setup` | `--mode <mode>`, `--switch-memory`, `--no-ping` | Apply the plan, write `LIBRARY.md` and ask each member to read it. `--no-ping` skips the read-the-guide cards. |
| `status` | — | Show whether Knowledge is on and who the squad store holds. |

`--mode` is `team` (one shared library) or `own` (isolated per member). `--switch-memory` allows replacing another memory provider.

### `memory adapters`

Lists registered memory adapters and their capabilities (knowledge vault, OpenClaw canonical corpus, scoped, FTS5, writable). Flag: `--json`.

## OpenShell

See [Security](./security.md) for the isolation model.

| Command | Flags | Purpose |
| --- | --- | --- |
| `openshell-policy` | `--manifest <path>`, `--squad <id>`, `--member <id>`, `--write`, `--lint`, `--apply`, `--sandbox <name>`, `--json` | Print, write, lint or apply least-privilege OpenShell YAML policies for each member and tool-scoped ephemeral. `--write` writes per-member policies and a merged `squad-policy.yaml` under the plugin state directory; `--lint` validates with `openshell policy lint`; `--apply` writes and applies to running sandboxes (or the one named by `--sandbox`). |
| `openshell-verify` | `--squad <id>` (required), `--member <id>` (required), `--json` | Start a member's isolated check session and verify non-root execution and policy application. |
| `openshell-status` | `--manifest <path>`, `--squad <id>`, `--json` | Report OpenShell CLI/daemon readiness, baseline policy alignment and per-member sandbox drift. |

```sh
openclaw clawsquads openshell-policy --squad research-desk --lint
```

## Profiles

### `profile-mcp`

Partitions a large MCP tool list into focused ephemeral profiles.

| Flag | Default | Description |
| --- | --- | --- |
| `--file <path>` | required | JSON `tools/list`, an array of strings or objects, or newline/comma-separated tool names. |
| `--max-per-profile <n>` | `20` | Maximum tools per profile. |
| `--max-profiles <n>` | proposal ephemeral cap | Maximum total profiles. |
| `--prefix <str>` | — | Id prefix for generated profiles. |
| `--model <id>` | — | Model key applied to generated profiles. |
| `--model-why <text>` | — | Rationale for the chosen model. |
| `--squad <id>` / `--manifest <path>` | — | Target squad (used with `--write`). |
| `--write` | off | Merge generated ephemerals into the squad manifest. |
| `--json` | off | Print JSON. |

```sh
openclaw clawsquads profile-mcp --file ./tools.json --max-per-profile 15
```

### `profile`

Exports and imports vendor-neutral portable profiles (v1).

| Subcommand | Flags |
| --- | --- |
| `profile adapters` | `--json`. Lists `clawsquads`, `capability-v1`, `agent-sessions`, and `cavi-producer`. |
| `profile export` | `--manifest <path>`, `--squad <id>`, `--format <adapter>` (default `clawsquads`), `--out <path>` (bundle `.json` file or directory of per-profile files), `--json` |
| `profile import` | `--file <path>` or `--dir <path>`, `--profile-id <id>`, `--format <adapter>` (one of the listed adapters or `auto`, the default), `--manifest <path>`, `--squad <id>`, `--tier <tier>` (`ephemeral` or `specialist`, default `ephemeral`), `--owner <id>`, `--domain <id>`, `--model <key>`, `--reset-model`, `--reset-skills`, `--write`, `--json` |

`--profile-id` selects a profile from a single file. Directory imports process JSON files in filename order. `--reset-model` clears an existing profile's model override. Omit `model` from the input and leave out `--model`. `--reset-skills` clears the existing skill list. Omit `skills` or pass an empty list. Use `--write` to save the change.

```sh
openclaw clawsquads profile export --squad research-desk --out ./profiles.json
```

## Export, import and Swarm

### `export` / `import`

| Command | Flags | Purpose |
| --- | --- | --- |
| `export` | `--manifest <path>`, `--squad <id>`, `--out <dir>` (default `<manifest dir>/templates`), `--build`, `--archive <file>`, `--json` | Write a Template package per agent member next to the manifest. `--build` also builds each package into a versioned archive with `templates build`. `--archive` also writes the squad and its packages to a new `.tgz` and prints its sha256. |
| `import` | `--from <path>` (required), `--dry-run`, `--sha256 <hex>`, `--json` | File the squad an export describes as a proposal to approve in the ClawSquads tab. `--from` is a directory or archive written by `export`; `--dry-run` shows the squad and every file and files nothing; `--sha256` refuses an archive with a different digest. |

```sh
openclaw clawsquads export --squad research-desk --archive ./research-desk.tgz
openclaw clawsquads import --from ./research-desk.tgz --sha256 <hex> --dry-run
```

### `swarm`

Exports a squad workflow to a Swarm run and syncs the Swarm board back. `--squad <id>` is required for every subcommand.

| Subcommand | Flags | Purpose |
| --- | --- | --- |
| `export` | `--workflow <id>` (optional when the squad has one workflow), `--run-id <id>` (lowercase letters, digits, `-`, `_`; default workflow id plus timestamp), `--format <format>` (`json` or `markdown`), `--stdout`, `--monitor`, `--json` | Write a `swarm-plan-v1` run (plan, workers, profiles, brief) under the squad's shared swarms directory. `--format` and `--stdout` print the export instead of writing a run. `--monitor` adds a read-only monitor worker. |
| `sync` | `--run <id-or-dir>` (required), `--json` | Fold a run's board transcript back into thread, worker and step status. |
| `status` | `--run <id-or-dir>` (omit to list runs), `--json` | Show one run's status without saving, or list the squad's runs. |

```sh
openclaw clawsquads swarm export --squad research-desk --workflow weekly-digest --run-id digest-01 --monitor
openclaw clawsquads swarm sync --squad research-desk --run digest-01
```

Between these commands, give the lead the exported `brief.md` and save the
run's transcript as `events.jsonl`. See [Export to Swarm](workflows.md#export-to-swarm)
for launcher ownership, tool policies, and workflow requirements.

## Doctor

`openclaw clawsquads doctor` checks a squad against the team method: errors block provisioning, warnings inform. It checks shared-member references and warns about unbound prose skills, missing ephemeral skills, skill/tool drift, and unenforced profiles.

| Flag | Default | Description |
| --- | --- | --- |
| `--manifest <path>` / `--squad <id>` | — | Select the squad. |
| `--sync` | off | Also check the squad's Workboard board and memory tree against the host. |
| `--lint` | off | Run the method as health checks, as `openclaw doctor --lint` does; with no squad named, every squad. |
| `--all` | off | Check the install and every squad in one table: hook consent, ledger, memory, host plugins, the gateway's build, then the method. |
| `--fix` | off | With `--all`: apply repairs that only set a config key and print each change. |
| `--only <id>` | — | With `--lint` or `--all`: run only this check id (repeatable). |
| `--skip <id>` | — | With `--lint` or `--all`: skip this check id (repeatable). |
| `--severity-min <level>` | `warning` | Lowest severity that prints (`info`, `warning`, `error`); with `--lint` it also fails the run. |
| `--json` | off | Print JSON. |

**Exit codes:** with `--lint`, a non-zero exit when a finding reaches `--severity-min`; with `--all`, exit `1` when any check reports an error.

```sh
openclaw clawsquads doctor --all --fix
openclaw clawsquads doctor --lint --severity-min error --json
```

## Voice

### `voice recover`

Restores recorded TTS settings with exclusive offline state ownership.

| Flag | Description |
| --- | --- |
| `--member <id>` | Standing member id (required). |
| `--json` | Print JSON. |

```sh
openclaw clawsquads voice recover --member narrator
```

## Version

### `version`

Prints the installed plugin's version and the commit its build came from. Flag: `--json`.

```sh
openclaw clawsquads version --json
```
