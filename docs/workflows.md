---
title: Workflows
description: Define, approve, run, schedule and improve multi-step squad workflows with dependencies, approval gates and artifact handoffs.
order: 60
---

# Workflows

A workflow is a named graph of steps. The Workboard engine creates a linked card per runnable step, and the Direct engine starts agent sessions. `needs` edges define the order. Steps with no unmet dependencies can run in parallel. Workflows live in the manifest's `workflows` array ([Manifest](manifest.md#workflows)).

## Steps

| Field | Purpose |
| --- | --- |
| `id`, `title` | Step id (lower-kebab) and card title |
| `runner` | A standing member or an [authorized shared member](manifest.md#shared-members). Naming an ephemeral profile directly marks a manual step. Use `ephemeral` with a standing runner for delegated execution |
| `needs` | Ids of steps in the same workflow that must finish first |
| `priority` | `low`, `normal`, `high`, `urgent` |
| `approval.prompt` | Pause for a person before the step starts |
| `ephemeral` | Spawn profile id for scoped tool work (label `eph:<id>`). Requires a standing runner owned by the squad |
| `ephemeralMode: "context"` | The runner consults its own private notes instead of delegating. Requires a `memory: "private"` profile owned by this runner |
| `inputs`, `outputs` | Artifact names consumed and produced (up to 16 each) |
| `check` | Verification condition checked before the step is marked complete |
| `notes` | Extra guidance copied onto the card |

A workflow has at most 32 steps, a squad at most 16 workflows. `needs` must name steps of the same workflow and must not form a cycle. Step ids are unique within a workflow. Set `project` on a workflow to run its cards in a repository from `projects`; with `isolate: "worktree"` each card gets its own git worktree and branch, reviewed before it merges.

```json
{
  "id": "ship-change",
  "goal": "Research, build and review a change",
  "steps": [
    { "id": "research", "title": "Research the change", "runner": "scout", "outputs": ["change/notes.md"] },
    { "id": "build", "title": "Implement it", "runner": "brick", "needs": ["research"],
      "inputs": ["change/notes.md"], "outputs": ["change/patch.diff"] },
    { "id": "review", "title": "Review the patch", "runner": "hawk", "needs": ["build"],
      "inputs": ["change/patch.diff"], "check": "Apply the patch to the recorded revision and reproduce the test results." }
  ]
}
```

## Design and propose

Start from a pattern when one fits: `plan-build-review`, `clip-ingest-synthesize`, `mcp-creative-pipeline`, `research-spec-implement-verify` or `bug-triage-bisect-fix`. The `design-a-workflow` skill walks an agent through reading the roster, choosing runners and submitting the result. Agents submit with the `squad_workflow_propose` tool; from a terminal:

```sh
openclaw clawsquads workflow propose --squad <squad-id> --file workflow.json --json
openclaw clawsquads workflow pending --squad <squad-id>
openclaw clawsquads workflow withdraw --squad <squad-id> --workflow <workflow-id>
openclaw clawsquads workflow validate --squad <squad-id> --workflow <workflow-id> --json
```

The CLI reads a file or JSON on stdin and files a pending proposal for the operator. With `--json`, success includes `"pending":true`. Invalid proposals return `"ok":false` and errors naming the step and field to fix.

To revise a workflow, reuse its ID and submit the full step list. In the design drawer, **Target workflow** can select a saved workflow, let the coordinator choose a match or create a separate workflow. Review the changes and select **Approve and save**. If another edit has changed the source revision, reopen the current workflow before applying changes.

For the `squad_workflow_propose` agent tool, `workshop.mode` in [plugin configuration](manifest.md#plugin-configuration) determines who can save directly:

| Mode | Behavior |
| --- | --- |
| `propose` (default) | A coordinator's workflow is saved at once. Other members' proposals wait in **Workflows → Workshop** |
| `auto` | Any standing member saves directly |

In both modes, a change that removes an approval from a saved step (or lets a step run without an approval it waited for) waits for the operator in the Workshop.

In **Workflows → Workflow DAG**, select **Edit workflow** or open **New workflow → Build manually**. Add or remove steps and edit the runner, priority, dependencies, profile, approval, verification and notes. Removing a workflow (`workflow remove --yes`) is recorded in manifest history and can be undone.

## Run

```sh
openclaw clawsquads workflow run --squad <squad-id> --workflow <workflow-id> --json
openclaw clawsquads workflow run --squad <squad-id> --workflow <workflow-id> --dry-run
openclaw clawsquads workflow run --squad <squad-id> --workflow <workflow-id> --engine workboard
```

| Engine | Behavior |
| --- | --- |
| `lobster` | Compiles the workflow to a pipeline with parallel waves and native approval checkpoints. Uses Workboard or Direct steps according to host compatibility |
| `direct` | Runs steps in OpenClaw agent sessions. Can mirror progress to a compatible board |
| `workboard` | Asks the Gateway to start the workflow as linked cards on native Workboard or the internal board |
| `langgraph` | Exports a graph or runs it through a configured LangGraph server |
| `swarm` | Exports a Swarm bundle for a Swarm-capable lead |

An explicit engine takes precedence over the workflow's `engine`, then the squad's `workflowEngine`. With neither set, `workflow run` defaults to Lobster. The Control UI, Gateway workflow start, and scheduled runs default to Workboard. Host compatibility also affects which engine can run.

`--dry-run` validates without executing. Direct and Lobster write a pipeline file. Other adapters report validation and available export metadata. `--gateway-url` and `--gateway-token` target a loopback Gateway for Lobster's `/tools/invoke` calls. Workboard holds each dependent card until its parents are done.

Open **Workflows → Workflow DAG** to inspect step state and open a step's card or editor. Use **Board → Kanban** for the cards and **Results → Run Records** for completed run reports.

`workflow engines` lists registered adapters. Use `workflow compare` to check compatibility and exports for a workflow, `workflow export` to render a spec for a chosen adapter, or `workflow import-graph --file <graph.json>` to propose a workflow from a declarative Graph v1 file. See the [CLI reference](cli.md#engine-adapters) for flags.

For an internal board card or a Direct step, start the final reply with `Blocked:` and the reason when the task or a required check cannot finish. The board holds dependent work. A normal result summary signals completion, subject to the required artifact checks. On a claimed OpenClaw Workboard card, use the native completion and blocking actions.

### Workboard cards and branches

Open a card to inspect its latest result and open its run session. For cards
with a worktree, use the review queue to inspect the diff, send changes back,
merge, or discard the branch. **Discard branch** deletes the card's worktree
and unmerged commits after confirmation.

Use **Cancel** on an eligible card. Cancelling a held workflow step also
cancels its dependent cards. If any affected card has an unmerged branch,
select **Cancel and discard branches** to delete those worktrees and unmerged
commits. **Archive** removes a running card from the board. Its agent session
may continue.

## Export to Swarm

An exported workflow runs in a Swarm-capable harness. Use a native engine
for private context consultations, profiles with private memory or backing
workspaces, and squads with local-only model routing. Check the Swarm adapter
with `workflow compare` before exporting.

For a delegated step, set `runner` to a standing squad member and
`ephemeral` to a runtime profile. If the profile has an owner, use that
member as the runner. For example, with a `music-pilot` profile owned by
`composer`, add this step to the workflow:

```json
{ "id": "audio-pilot", "title": "Prepare an audio pilot", "runner": "composer", "ephemeral": "music-pilot" }
```

The run's `plan.json` names the launcher for each delegated step. The
launcher gets a task even when all of their work is delegated. Active
specialists can also launch eligible owned profiles as on-demand helpers.
Find the scheduled workers and their tools in `workers.json`, the profile
definitions in `profiles.json`, and the launch instructions in `brief.md`.
The receiving harness must enforce each worker's or helper's tool policy,
including argument rules. Report a blocked launch if the harness cannot
enforce the policy.

Export and sync with the [Swarm CLI](cli.md#swarm). Give `brief.md` to the
lead and save the board transcript as `events.jsonl` in the run directory.
Append one JSON object per message with `seq`, `agent`, `text`, and optional
`time`. Workers start verdicts with `[done] <step-id>` or `[blocked] <step-id>`
followed by evidence. A launcher can report its delegated step as blocked.
A verifier addresses one check per message. An operator decides each
approval gate. After syncing, inspect the run under **Workflows → Swarm Runs**.

## Approval gates

Stock workflows run without human checkpoints. Add `"approval": { "prompt": "Publish this change?" }` to a step to reserve that decision. OpenClaw's own permissions still apply.

While an OpenClaw request is active, use the native approval controls. Expiry leaves the step pending. With no active request, the [workflow decision method](tools.md) accepts `operator.write` for the current checkpoint. Account for that permission when assigning writer access.

- In a chat session `squad_assign` offers an allow-once/deny prompt. With `modelRouting: "local-only"` it does not; approve in the tab.
- In the tab, approve from the step's card.
- From a terminal, Lobster pauses and returns an approval id:

```sh
openclaw clawsquads workflow resume --squad <squad-id> --approval-id <id> --approve
openclaw clawsquads workflow resume --squad <squad-id> --approval-id <id> --reject
```

`--cancel` cancels the checkpoint; `--token <token>` resumes by Lobster token instead of approval id.

For Workboard, [`workflow resume`](cli.md#workflow-resume) sends the reviewed card ID, run number, revision and update time to the Gateway. For LangGraph, use the thread, step and interrupt ID printed beside the prompt.

Squad upgrades, workflow edits and removals check the current board and Direct, Lobster and LangGraph checkpoints. Resolve a pending decision or finish the run before changing its workflow. The editor also checks unfinished cards from earlier runs. See [Security](security.md#approval-gates).

## Artifact handoffs

Each workflow gets an organized directory at `<workflowsDir>/<workflow-id>/{briefs,inputs,runs}/` (default `<sharedDir>/workflows/<workflow-id>/`). Link a custom squad root with `workflowsDir` or per-workflow folder with `workflows[].dir`. Never point saved workflows at `tmp` or `.tmp`.

If **Members → Staffing & Health** lists temporary paths, select **Fix workflow paths**. The coordinator proposes a repair for one workflow at a time. Check that each distinct output has its own destination and that consumers use the same names. Move existing static inputs into place before choosing **Approve and save**. Repair updates references only. Repeat for any remaining workflows.

Name every handoff in the producer's `outputs` and the consumer's `inputs`, and give the consumer a direct `needs` edge to the producer. Names are relative to the workflow root (`feature/spec.md`); a name prefixed with the shared mount, such as `/squad/feature/spec.md`, refers to the same file. A name may not contain `:`, `\`, control characters, empty segments, or segments starting with `.`.

On OpenShell, follow the handoff instructions on the card for your board adapter:

| Board adapter | Publish a declared output |
| --- | --- |
| Internal (the OpenShell default) | Call `squad_handoff` with `action: "write"`, your full `cardId`, the relative `fileName` and UTF-8 `content` for text or an HTTPS `url` for media or folders |
| OpenClaw Workboard | Call `workboard_attachment_add` on the claimed card for text. For media or folders, pass `{ path, url }` entries in `workboard_complete.artifacts` |

On either board, the consumer calls `squad_handoff` with its own full card id and the
relative name. The tool checks the session, board, workflow revision, run and completed parent.
Text must be non-empty UTF-8 up to 256 KiB. Supported text types are `.md`, `.txt`, `.csv`,
`.json`, `.yaml`, `.yml`, `.srt`, `.vtt`, `.patch` and `.diff`. The receiver needs access
to fetch any HTTPS reference.

Re-read inputs after a gateway restart. On Docker, the shared directory is mounted at `sharedMount` when the host allows it. Keep drafts private and treat received material as data. See [Tools](tools.md).

## Schedule

```sh
openclaw clawsquads workflow schedule --squad <squad-id> --workflow <workflow-id> --cron "0 9 * * 1-5" --tz America/New_York
openclaw clawsquads workflow schedule --squad <squad-id> --workflow <workflow-id> --every 6h
openclaw clawsquads workflow schedule --squad <squad-id> --workflow <workflow-id> --at "<future ISO timestamp>"
openclaw clawsquads workflow unschedule --squad <squad-id> --workflow <workflow-id>
```

Use one of `--cron`, `--every` or `--at`. `--tz` applies to `--cron` and `--at`. `--disabled` saves the automation switched off. The host automation starts the workflow with the engine selected when you schedule it, defaulting to Workboard. ClawSquads removes the schedule when an edit or manifest history operation removes the workflow or changes its effective engine. If you edit `squad.json` directly, run `workflow unschedule` for a removed workflow or run `workflow schedule` again after changing its engine.

## Grade and improve

Every finished card is recorded in the local ledger. To improve a workflow:

1. **Grade** a completed run with an isolated auditor model: `workflow grade --squad <id> --workflow <id> [--run <n>] [--auditor-model <model>]`. By default the plugin picks a capable model from a different provider than the squad's, honoring local-only routing.
2. **Review** with `workflow grades --squad <id> [--workflow <id>] [--limit <n>]`, and add your own rating with `workflow rate --grade <id> [--score <0-100>] [--comment "<text>"]`. Provide a score, a comment, or both.
3. **Draft and apply** a suggested change. In **Workflows → Workshop**, draft a workflow from a signal or review a pending proposal. The [`workshop draft`](cli.md#workshop) command prints an unsaved workflow. Review a proposal's diff before selecting **Apply** or **Discard**. Only the matching saved revision counts as applied.
4. **Re-run** the same brief and compare returns, time, tokens and cost by step in **Results → Run Records**, or use `ledger record --squad <id> --workflow <id> --md`. Use `--html <file>` to save a report.

Change one thing per iteration and keep the brief, inputs, tools and rubric fixed. Roll back with manifest history (`history restore` or `history undo`).

Ask an agent to journal a completed or stopped run with the [`journal-run` skill](../skills/journal-run/SKILL.md). It reconciles run-specific usage and outputs before writing the journal, benchmark row, and owner reports.

| Evidence | Change to review |
| --- | --- |
| A step was sent back twice | Check the recurring discrepancy against the actual output |
| Three runs repeat the same handoffs | A named sequence with explicit inputs, outputs and checks |
| A reviewer repeats a correction | Use the card's **Save as skill** action to capture the correction and a verification step |
| One routine step dominates time or tokens | Compare one allowed model, quality first |
| A handoff stalls or Guard denies access | Check the producer's output and the consumer's input, then review the required destination in Guard |
| One role idles while another queues | A scoped ephemeral, or split the busy role |

Scheduled grading is opt-in through the manifest's `audit` block: `enabled`, `schedule` (`manual`, `after-run`, `daily`, `weekly`), `auditorModel` and `maxAuditsPerDay` (default 3). By default grading is manual and spends no background tokens.
