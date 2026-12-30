---
title: Tools, gateway methods and HTTP routes
description: Agent tools, gateway RPC methods and HTTP routes that ClawSquads registers.
order: 8
---

# Tools, gateway methods and HTTP routes

Agents call **tools**; operator UIs and dashboards call **gateway methods**; browser extensions and the panel use **HTTP routes**. For the command line see [CLI reference](./cli.md); for the squad vocabulary see [Concepts](./concepts.md); for the trust model see [Security](./security.md).

## Agent tools

Squad-member tools resolve the caller from the host's agent identity and scope access to the current squad. Authorized shared services can act in a consumer squad's card session. An optional `agentId` parameter must agree with the host's identity when the tool requires a named caller.

### Orientation

| Tool | Parameters | Purpose |
| --- | --- | --- |
| `squad_roster` | `agentId?` | List the squad's standing members and authorized shared services, the shared directory path, every workflow's steps, and which work goes to which member, workflow or profile. Call before handing work to a teammate. |
| `squad_ephemeral_profile` | `profile` | Look up an on-demand profile listed in `squad_roster`. Returns the spawn instruction (`sessions_spawn` with label `eph:<profile-id>`), the overrides applied automatically, and any declared settings the runtime cannot enforce. |
| `squad_profile_mcp` | `tools` (string[]), `maxPerProfile?` (1–`MAX_PROFILE_TOOLS`, default 20), `maxProfiles?` (1–64, default the proposal ephemeral cap), `prefix?`, `model?`, `modelWhy?` | Partition a large MCP tool catalog into focused ephemeral profiles with per-turn token reduction estimates, ready for `squad_propose.ephemerals`. |

### Work and the board

| Tool | Parameters | Purpose |
| --- | --- | --- |
| `squad_assign` | `member`, `task`; optional `notes`, `priority` (`low`, `normal`, `high`, `urgent`; default `normal`), `board`, `labels`, `parents` (card ids), `workspace` (`{ kind: "dir", path }` — a squad project directory), `workflow` + `step` (for a workflow step) | Assign a Workboard card to one of the squad's standing members or an [authorized shared member](manifest.md#shared-members). Cards go to the squad's board. A repeat call for the same workflow step in the same run returns the existing card. Steps that require approval are held by Workboard. |
| `squad_card_status` | `cardId`, optional `action` (`retry`, `accept`, or `reassign`), `member` for reassignment | Read a card's status and latest outcome. In the original assignment conversation, the operator can request a retry, accept a card in review, or reassign an eligible card. Workflow approval holds still require the workflow approval path. |
| `squad_board` | optional `status`, `member`, `offset` (≥ 0), `agentId` | List the squad board's cards, newest first (id, status, member, title). Archived cards are omitted. The text lists 40 cards at a time; `offset` reads further. |
| `squad_handoff` | `cardId` (your own card), `fileName` (≤ 240 chars, the declared relative path), `action?` (`read` or `write`), `content?`, `contentBase64?`, `url?` | Reads one declared input by default. On the internal board, use `action: "write"` to publish a declared output with UTF-8 text or an HTTPS reference. Required inputs and outputs are verified on completion. |

### Workflows

| Tool | Parameters | Purpose |
| --- | --- | --- |
| `squad_workflow_propose` | `workflow` (`id`, optional `name`, `goal`, `project`, and `steps`), optional `squad`, `agentId` | Submit a workflow for your squad. A coordinator's submission is saved at once; other members' submissions wait for the operator (the squad's workflow mode can also save standing members' submissions at once). A change that removes an approval from a saved workflow waits for the operator in the Workshop. Resubmitting an existing id replaces that workflow. No agent tool deletes a workflow. |
| `squad_workflow_run` | `workflowId?`, `agentId?`, `approve?`, Direct `runId?` and `stepId?`, or Lobster `token?` or `approvalId?` | List saved workflows by omitting `workflowId`. Only the coordinator can start or advance a run in a direct operator conversation. If OpenClaw has an active approval prompt for the checkpoint, answer it directly. Otherwise, to resume or cancel a paused Direct or Lobster checkpoint, pass its identifiers and `approve: true` or `approve: false`. |

Each step has an `id`, a `title` (≤ 120 chars), and a `runner` (an owned or authorized shared standing member, or an ephemeral profile for a manual step). Optional fields include `needs`, `notes`, `priority`, `approval`, `ephemeral`, `ephemeralMode`, `inputs`, `outputs`, and `check`. See [Workflows](./workflows.md#steps) for their meanings and constraints.

### Planning and proposing a squad

| Tool | Parameters | Purpose |
| --- | --- | --- |
| `squad_plan_context` | optional `roles`, `modelRouting` (`current`, `prefer-local`, `local-only`), `refreshModels`, `ggufSearch`, `projectPath` | Inspect OpenShell readiness, agent sandboxes, host models and workspaces. With `roles`, returns an advisory staffing and model matrix to use before `squad_propose`. `refreshModels` refreshes the model catalog and may contact configured providers. `ggufSearch` searches Hugging Face for a GGUF family only when the operator asks for online recommendations; results are not runnable model keys. `projectPath` is an absolute directory to match against host agent workspaces. |
| `squad_propose` | `goal`, `squad` | Propose a whole squad for the operator to approve in the ClawSquads tab. Nothing is created until approval. The result lists errors and warnings; a proposal with errors is stored but cannot be approved until re-proposed with fixes. A newer proposal for the same squad id replaces the older one. |
| `squad_apply` | `proposalId` | **System agent only.** Asks the operator to approve a pending proposal; the prompt lists members and config changes. After approval the squad is created when the agent's turn ends and the result is sent back. The approval is valid for 10 minutes and is bound to the proposal's content and the gateway's isolation settings; if either changes, the call is refused. |

`squad_propose.squad` fields: `id` (lower-kebab, ≤ 48 chars), `name`, `coordinator`, `specialists` (array; empty for a single lead with on-demand profiles); optional `modelRouting`, `theme`, `ephemerals` (tool-scoped spawn profiles), `workflows`, `projects` (`{ id, name?, path }` with an absolute host path), and `sandbox` (`{ enabled?, backend?: "docker" | "openshell", openshellPolicy? }`). Member, profile and workflow shapes follow the [manifest](./manifest.md).

### Memory

| Tool | Parameters | Purpose |
| --- | --- | --- |
| `squad_memory_store` | `text`, optional `shared`, `domainShared`, `tags` (string[]), `source`, `agentId` | Save a durable fact. Default scope is your own memory; `shared` writes squad-wide, `domainShared` writes to your domain. Storing the same text twice updates one fact. |
| `squad_memory_recall` | `query`, optional `shared`, `domainShared`, `limit` (1–100), `agentId` | Keyword search. By default, local results can include squad-wide facts, your domain's facts and your own. `shared` limits local results to squad-wide facts. |
| `squad_memory_forget` | `id`, optional `agentId` | Remove a fact by the id shown in brackets at the start of a `squad_memory_recall` line. You can forget your own facts and facts shared with your domain or the squad. |

Without a host-identified caller, recall requires `shared: true` and limits the local search to squad-wide facts. With the `obsidian-vault` adapter, non-guest recalls can return read-only vault results even with `shared: true`. Store and forget require a host-identified caller.

### Swarm

| Tool | Parameters | Purpose |
| --- | --- | --- |
| `squad_swarm_export` | optional `workflow` (optional when the squad has exactly one), `runId` (lowercase letters, digits, `-`, `_`; default workflow id plus timestamp), `monitor` | Export a workflow as a `swarm-plan-v1` run (plan, worker roster with a read-only verifier, profiles, coordinator brief) under the shared swarms directory. Returns the run id. `monitor` adds a read-only monitor worker. |
| `squad_swarm_sync` | optional `run` (optional when the squad has exactly one run) | Fold a run's board transcript (`events.jsonl`) back into the squad: per-thread and per-worker status, steps awaiting approval, and the screenshot timeline. Unsafe screenshot paths are refused. |

## Gateway methods

ClawSquads registers Gateway methods for operator interfaces. The dashboard bindings and action verbs in `openclaw.plugin.json` expose a subset of these methods. Errors use the codes `INVALID_REQUEST`, `NOT_FOUND`, `UNAVAILABLE` and `INTERNAL`. A refused action returns `INVALID_REQUEST` with its reasons. An unknown squad id returns `NOT_FOUND`.

| Method | Scope | Params | Returns / purpose |
| --- | --- | --- | --- |
| `clawsquads.squad.status` | read | `squadId?` (default: first squad), `workboardChange?` (`{ epoch, cardsRevision }`) | A squad's roster, theme tokens, sandbox mode and live status. |
| `clawsquads.squad.forSession` | read | `agentId?` or `sessionKey?`, `squadId?`, `preferCachedLive?` | The squad associated with a session's agent. |
| `clawsquads.workflows.list` | read | `squadId?` | Workflows with waves, steps and approval gates. |
| `clawsquads.usage.summary` | read | `squadId?` | Ledger runs and tokens per member over a 30-day window. |
| `clawsquads.workflow.grades` | read | `squadId?`, `workflowId?`, `limit?` (default 20) | Impartial grades, trends and operator scores/comments. |
| `clawsquads.workflow.start` | write | `squadId`, `workflowId`, `engine?`, `session?` | Start or advance a workflow. Use a verified `session` for conversation-bound notifications and approvals. |
| `clawsquads.workflow.approve` | write | `squadId`, `workflowId`, plus the gate or checkpoint identifiers below | Approve, deny, or cancel a paused step, as supported by the engine. |
| `clawsquads.workflow.grade` | write | `squadId`, `workflowId`, `runNumber?` (≥ 1), `auditorModel?` | Grade a run with an isolated impartial auditor. |
| `clawsquads.workflow.rate` | write | `squadId`, `gradeId`, `score?` (0–100 or null), `comment?` (string or null) | Save an operator score and comment on a grade. |
| `clawsquads.workflow.gradeSuggestion` | write | `squadId`, `gradeId`, `suggestionId`, `decision` (`apply` or `dismiss`) | Apply or dismiss an improvement suggestion from an audit. |
| `clawsquads.card.assign` | write | `squadId`, `member`, `task`, `notes?`, `session?` | Assign a task card to a squad member. Quick Assign sends the panel's `sessionKey`, `sessionId`, `agentId` and available `lifecycleRevision` inside `session`. OpenClaw verifies write access before creation. Results and review requests stay bound to that conversation. |
| `clawsquads.card.approve` | write | `squadId`, `cardId`, `expectedUpdatedAt?` | Accept a card in review. |
| `clawsquads.card.retry` | write | `squadId`, `cardId`, `expectedUpdatedAt?` | Retry a blocked card. |
| `clawsquads.dashboard.design` | write | `squadId`, `prompt` (length-limited), `session?` | Hands a custom-dashboard design brief to the coordinator as a card labeled `dashboard`. Returns the card id and whether it started. |
| `clawsquads.dashboard.seed` | write | `squadId`, `sessionKey?`, `force?` | Create the squad's starter dashboard tab and widgets (same as `dashboard seed`). `UNAVAILABLE` when the host cannot place them. |
| `clawsquads.openshell.verify` | admin | `squadId`, `memberId` | Run the isolated OpenShell check for a provisioned, managed member and return `{ squadId, memberId, sandbox, policyHash }`. Returns `INVALID_REQUEST` unless the member is provisioned with per-session isolation on OpenShell, or `UNAVAILABLE` when OpenShell cannot confirm the policy. |

If OpenClaw has an active approval prompt for the checkpoint, answer it directly. When there is no active prompt, use `clawsquads.workflow.approve`. For a Workboard approval, pass `stepId`, `cardId`, `run` (≥ 1), `revision`, and `updatedAt` from the current gate. For a Direct checkpoint, pass `runId` and the step when needed. For Lobster, pass `token` or `approvalId`. For LangGraph, pass `threadId`, `stepId`, and any returned interrupt ID as `approvalId`. Use `engine` to select the adapter explicitly. The default decision is approval. Pass `approved: false` to decline or `cancel: true` to cancel where the adapter supports cancellation.

## HTTP routes

All routes are served by the OpenClaw gateway under `/plugins/clawsquads/`.

| Route | Methods | Auth | Purpose |
| --- | --- | --- | --- |
| `/plugins/clawsquads/panel` | `GET` | gateway | The ClawSquads panel (`?squad=<id>` selects a squad). Self-contained HTML with inline styles and no external scripts, stylesheets or images. |
| `/plugins/clawsquads/panel/manifest` | `POST` | plugin | Manifest edits from the panel. |
| `/plugins/clawsquads/panel/action` | `POST` | plugin | Panel actions (approvals, board writes, clips and others). |
| `/plugins/clawsquads/clip` | `GET`, `POST` | gateway | Save a page clip into a squad's shared folder; list squads. |

The Gateway authenticates routes with `auth: gateway`. The plugin authenticates its own `auth: plugin` routes. Handlers can return specific status codes for invalid input, stale revisions, oversized requests, or host failures.

### `POST /plugins/clawsquads/clip`

Saves a page clip as Markdown in the squad's shared folder. Unless `ingest` is `false`, it also hands the clip to the librarian (else the coordinator) as a Workboard card labeled `clip`.

Request body (JSON object):

| Field | Required | Description |
| --- | --- | --- |
| `squad` | yes | Squad id. Use `auto` with `autoRoute: true` to select the best-matching squad. |
| `autoRoute` | no | When `squad` is `auto`, `true` selects automatic routing even when a squad has that id. Without this flag, a real squad named `auto` takes precedence. |
| `url` | yes | `http` or `https` URL of the page. It is canonicalized. |
| `title` | yes | Clip title. |
| `markdown` | yes | Page content as Markdown (sanitized on save). |
| `selection` | no | Selected text, as a string. |
| `tags` | no | Array of strings, deduplicated; at most 20, each at most 40 characters. |
| `media` | no | Array of `{ url, kind, name? }`; `url` is `http(s)`, `kind` is `image`, `audio`, `video` or `file`. |
| `files` | no | Array of `{ name, base64, mime? }`; names must be safe file names, `mime` defaults to `application/octet-stream`. |
| `ingest` | no | `false` saves the clip without creating a card. |

Limits:

| Limit | Value |
| --- | --- |
| `markdown`, `selection` | 1 MiB each |
| `files` | 10 files, 10 MiB each (decoded) |
| `tags` | 20 tags, 40 characters each |
| Request body | about 136 MiB in total (`10 × ⌈10 MiB × 4/3⌉ + 2 MiB + 256 KiB`); a larger declared `Content-Length` is refused before any body is read |

Responses (JSON, `cache-control: no-store`):

| Status | Meaning |
| --- | --- |
| `200` | Saved. Body: `{ ok: true, path, relPath, mediaSaved, card, routedSquad, canonicalUrl, ... }`, plus `cardReason`, `sourceKind` and `suggestedTarget` when present. A clip already saved for the same page answers `{ ok: true, existing: true, path, relPath, ... }`. |
| `400` | Invalid body (missing or malformed field). |
| `404` | Unknown squad, or no squads available for `auto` routing. |
| `405` | Method other than `GET` or `POST`. |
| `413` | A size limit was exceeded. |
| `500` | The clip was not saved. |

```sh
curl -X POST "http://127.0.0.1:<gateway-port>/plugins/clawsquads/clip" \
  -H "Authorization: Bearer <gateway-token>" \
  -H "Content-Type: application/json" \
  -d '{"squad":"research-desk","url":"https://example.com/post","title":"Example post","markdown":"# Example","tags":["reading"]}'
```

### `GET /plugins/clawsquads/clip?squads=1`

Returns `[{ "id": "<squad-id>", "name": "<display name>" }, ...]` for every squad with a readable manifest. Without `squads=1` it answers `400`.
