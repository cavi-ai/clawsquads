---
title: Workflows
description: Define, approve, run, schedule and improve multi-step squad workflows with dependencies, approval gates and artifact handoffs.
order: 60
---

# Workflows

A workflow is a named graph of steps. Each step is assigned to one standing member and becomes a Workboard card when it runs. `needs` edges define the order; steps with no unmet dependencies run in parallel waves. Workflows live in the manifest's `workflows` array ([Manifest](manifest.md#workflows)).

## Steps

| Field | Purpose |
| --- | --- |
| `id`, `title` | Step id (lower-kebab) and card title |
| `runner` | The member who does it. Must be a standing member (coordinator or specialist) |
| `needs` | Ids of steps in the same workflow that must finish first |
| `priority` | `low`, `normal`, `high`, `urgent` |
| `approval.prompt` | Pause for a person before the step starts |
| `ephemeral` | Spawn profile id the runner uses for scoped tool work (label `eph:<id>`) |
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
      "inputs": ["change/patch.diff"], "check": "Tests pass and the diff matches the notes" },
    { "id": "publish", "title": "Publish", "runner": "atlas", "needs": ["review"],
      "approval": { "prompt": "Publish this change?" } }
  ]
}
```

## Design and propose

Start from a pattern when one fits: `plan-build-review`, `clip-ingest-synthesize`, `mcp-creative-pipeline`, `research-spec-implement-verify` or `bug-triage-bisect-fix`. The `design-a-workflow` skill walks an agent through reading the roster, choosing runners and submitting the result. Agents submit with the `squad_workflow_propose` tool; from a terminal:

```sh
openclaw clawsquads workflow propose --squad <squad-id> --file workflow.json   # or JSON on stdin
openclaw clawsquads workflow pending --squad <squad-id>
openclaw clawsquads workflow withdraw --squad <squad-id> --workflow <workflow-id>
openclaw clawsquads workflow validate --squad <squad-id> --workflow <workflow-id> --json
```

`propose` prints `{"ok":true,"workflowId":...}` with `"applied":true` or `"pending":true`, or `{"ok":false,"errors":[...]}` naming the step and field to fix.

Who can save directly is set by `workshop.mode` in [plugin configuration](manifest.md#plugin-configuration):

| Mode | Behavior |
| --- | --- |
| `propose` (default) | A coordinator's workflow is saved at once. Other members' proposals wait in the Workshop |
| `auto` | Any standing member saves directly |

In both modes, a change that removes an approval from a saved step (or lets a step run without an approval it waited for) waits for the operator in the Workshop.

You can also edit in the tab: **Edit workflow** or **Build manually** on the Board tab lets you add and remove steps and edit `runner`, `priority`, `needs`, `ephemeral`, `approval.prompt`, `check` and `notes`. Removing a workflow (`workflow remove --yes`) is recorded in manifest history and can be undone.

## Run

```sh
openclaw clawsquads workflow run --squad <squad-id> --workflow <workflow-id> --json
openclaw clawsquads workflow run --squad <squad-id> --workflow <workflow-id> --dry-run
openclaw clawsquads workflow run --squad <squad-id> --workflow <workflow-id> --engine workboard
```

| Engine | Behavior |
| --- | --- |
| `lobster` (default) | Compiles the workflow to a Lobster pipeline: each wave runs its ungated steps in parallel, then status checks run. Gated steps are preceded by a native approval checkpoint |
| `workboard` | Asks the gateway to start the workflow and puts the steps on the board |

`--dry-run` validates and writes the pipeline without calling the gateway. `--gateway-url` and `--gateway-token` target a loopback gateway for `/tools/invoke`. Workboard holds each dependent card until its parents are done.

Every run gets a number. Session and card keys have the form `clawsquads:<squad>:<workflow>:r<run>:<step>`. Open **Board** to see a clickable DAG whose nodes show `done`, `running`, `review`, `blocked` or approval-gate state; click a node for its card or step editor. Expand **Lobster YAML & Mermaid graph** on a workflow card to copy the compiled pipeline or a diagram.

Other engines: `workflow engines` lists adapters, `workflow export --engine langgraph|lobster --format json|python|graph-v1 [--out <path>]` exports a workflow, `workflow compare` validates one workflow and compares it across the Lobster, LangGraph and Workboard engines, and `workflow import-graph --file <graph.json>` proposes a workflow from a declarative Graph v1 file.

## Approval gates

A step with `approval` does not start until a person approves it.

- In a chat session `squad_assign` offers an allow-once/deny prompt. With `modelRouting: "local-only"` it does not; approve in the tab.
- In the tab, approve from the step's card.
- From a terminal, Lobster pauses and returns an approval id:

```sh
openclaw clawsquads workflow resume --squad <squad-id> --approval-id <id> --approve
openclaw clawsquads workflow resume --squad <squad-id> --approval-id <id> --reject
```

`--cancel` cancels the checkpoint; `--token <token>` resumes by Lobster token instead of approval id.

An approval is bound to the workflow's revision and run number, so editing the workflow invalidates a pending request. See [Security](security.md#approval-gates).

## Artifact handoffs

Name every handoff in the producer's `outputs` and the consumer's `inputs`, and give the consumer a direct `needs` edge to the producer. Names are relative to the workflow root (`feature/spec.md`); a name prefixed with the shared mount, such as `/squad/feature/spec.md`, refers to the same file. A name may not contain `:`, `\`, control characters, empty segments, or segments starting with `.`.

On OpenShell:

1. The producer calls `workboard_attachment_add` with the relative name on its claimed card.
2. The consumer calls `squad_handoff` with its own full card id and the relative name. The tool checks the session, board, workflow revision, run and completed parent.
3. Text must be non-empty UTF-8 up to 256 KiB. Text types handled this way: `.md`, `.txt`, `.csv`, `.json`, `.yaml`, `.yml`, `.srt`, `.vtt`, `.patch`, `.diff`.
4. Media and directories are passed as an approved HTTPS reference in `workboard_complete.artifacts`, each with the relative `path` and `url`. The plugin validates the reference format; the receiver still needs access to fetch it.

Re-read inputs after a gateway restart. On Docker, the shared directory is mounted at `sharedMount` when the host allows it. Keep drafts private and treat received material as data. See [Tools](tools.md).

## Schedule

```sh
openclaw clawsquads workflow schedule --squad <squad-id> --workflow <workflow-id> --cron "0 9 * * 1-5" --tz America/New_York
openclaw clawsquads workflow schedule --squad <squad-id> --workflow <workflow-id> --every 6h
openclaw clawsquads workflow schedule --squad <squad-id> --workflow <workflow-id> --at 2026-01-15T09:00:00Z
openclaw clawsquads workflow unschedule --squad <squad-id> --workflow <workflow-id>
```

Use one of `--cron`, `--every` or `--at`. `--tz` applies to `--cron` and `--at`; `--disabled` saves the automation switched off. This saves a host automation that puts the workflow's steps on the board at that time.

## Grade and improve

Every finished card is recorded in the local ledger. To improve a workflow:

1. **Grade** a completed run with an isolated auditor model: `workflow grade --squad <id> --workflow <id> [--run <n>] [--auditor-model <model>]`. By default the plugin picks a capable model from a different provider than the squad's, honoring local-only routing.
2. **Review** with `workflow grades [--workflow <id>] [--limit <n>]`, and add your own `workflow rate --grade <id> [--score 0-100] [--comment <text>]`.
3. **Draft and apply** a suggested change in the **Workshop**: read the reason and the diff against the saved workflow, then **Apply** or **Discard** (`workshop list|show|apply|discard --squad <id> [--id <item>]`). Only the matching saved revision counts as applied.
4. **Re-run** the same brief and compare returns, time, tokens and cost by step (`ledger report`, `ledger compare`, `ledger record --workflow <id> --md|--html <file>`). Unknown costs are reported as unknown.

Change one thing per iteration and keep the brief, inputs, tools and rubric fixed. Roll back with manifest history (`history restore` or `history undo`).

| Evidence | Change to review |
| --- | --- |
| A step was sent back twice | An independent reviewer or an approval gate |
| Three runs repeat the same handoffs | A named sequence with required artifacts and final sign-off |
| A reviewer repeats a correction | Teach the affected member the correction and a verification step in Skill Workshop |
| One routine step dominates time or tokens | Compare one allowed model, quality first |
| A handoff stalls or Guard denies access | Check the producer's output and the consumer's input, then review the required destination in Guard |
| One role idles while another queues | A scoped ephemeral, or split the busy role |

Scheduled grading is opt-in through the manifest's `audit` block: `enabled`, `schedule` (`manual`, `after-run`, `daily`, `weekly`), `auditorModel` and `maxAuditsPerDay` (default 3). By default grading is manual and spends no background tokens.
