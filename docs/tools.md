---
title: Tools, gateway methods and HTTP routes
description: Agent tools, gateway RPC methods and HTTP routes that ClawSquads registers.
order: 8
---

# Tools, gateway methods and HTTP routes

Agents call **tools**; operator UIs and dashboards call **gateway methods**; browser extensions and the panel use **HTTP routes**. For the command line see [CLI reference](./cli.md); for the squad vocabulary see [Concepts](./concepts.md); for the trust model see [Security](./security.md).

## Agent tools

Every tool answers from the caller's own squad, found through the agent id the host reports for the call. A member never sees, or can ask for, another squad's roster, board or memory. Where a tool lists an `agentId` parameter, it is only needed (or checked) when the host does not identify the caller.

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
| `squad_card_status` | `cardId` | Read a card's Workboard status: `todo`, `ready`, `running` (unfinished); `review` (finished, awaiting acceptance); `done`; `blocked`. A card held for operator approval says so. Cards on other boards are refused. |
| `squad_board` | optional `status`, `member`, `offset` (≥ 0), `agentId` | List the squad board's cards, newest first (id, status, member, title). Archived cards are omitted. The text lists 40 cards at a time; `offset` reads further. |
| `squad_handoff` | `cardId` (your own card), `fileName` (≤ 240 chars, the declared relative path), `action?` (`read` or `write`), `content?`, `contentBase64?`, `url?` | Reads one declared input by default. On the internal board, use `action: "write"` to publish a declared output with UTF-8 text or an HTTPS reference. Required inputs and outputs are verified on completion. |

### Workflows

| Tool | Parameters | Purpose |
| --- | --- | --- |
| `squad_workflow_propose` | `workflow` (`id`, optional `name`, `goal`, `project`, and `steps`), optional `squad`, `agentId` | Submit a workflow for your squad. A coordinator's submission is saved at once; other members' submissions wait for the operator (the squad's workflow mode can also save standing members' submissions at once). A change that removes an approval from a saved workflow waits for the operator in the Workshop. Resubmitting an existing id replaces that workflow. No agent tool deletes a workflow. |

Each step: `id`, `title` (≤ 120 chars), `runner` (an owned or authorized shared standing member), and optionally `needs` (step ids in the same workflow; no cycles), `notes`, `priority`, `approval` (`{ prompt }`, human approval before the step runs), `ephemeral` (a profile id for an owned runner), `ephemeralMode` (`"context"` consults the runner's own private notes only), `inputs` and `outputs` (artifact paths), and `check` (a verification condition, ≤ 1000 chars). See [Workflows](./workflows.md).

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
| `squad_memory_recall` | `query`, optional `shared`, `domainShared`, `limit` (1–100), `agentId` | Keyword search. You always see squad-wide facts, your domain's facts and your own, never another member's. `shared` restricts to squad-wide facts. |
| `squad_memory_forget` | `id`, optional `agentId` | Remove a fact by the id shown in brackets at the start of a `squad_memory_recall` line. You can forget your own facts and facts shared with your domain or the squad. |

A call that does not identify its caller through the host (only through `agentId`) reaches squad-wide memory only.

### Swarm

| Tool | Parameters | Purpose |
| --- | --- | --- |
| `squad_swarm_export` | optional `workflow` (optional when the squad has exactly one), `runId` (lowercase letters, digits, `-`, `_`; default workflow id plus timestamp), `monitor` | Export a workflow as a `swarm-plan-v1` run (plan, worker roster with a read-only verifier, profiles, coordinator brief) under the shared swarms directory. Returns the run id. `monitor` adds a read-only monitor worker. |
| `squad_swarm_sync` | optional `run` (optional when the squad has exactly one run) | Fold a run's board transcript (`events.jsonl`) back into the squad: per-thread and per-worker status, steps awaiting approval, and the screenshot timeline. Unsafe screenshot paths are refused. |

## Gateway methods

Registered through the plugin's gateway interface and declared in `openclaw.plugin.json` as dashboard data bindings and action verbs. Scope `operator.read` methods read state; `operator.write` methods change it. Errors use the codes `INVALID_REQUEST`, `NOT_FOUND`, `UNAVAILABLE` and `INTERNAL`. A refused action answers `INVALID_REQUEST` with its reasons; an unknown squad id answers `NOT_FOUND`.

| Method | Scope | Params | Returns / purpose |
| --- | --- | --- | --- |
| `clawsquads.squad.status` | read | `squadId?` (default: first squad), `workboardChange?` (`{ epoch, cardsRevision }`) | A squad's roster, theme tokens, sandbox mode and live status. |
| `clawsquads.squad.forSession` | read | `agentId?` or `sessionKey?`, `squadId?`, `preferCachedLive?` | The squad associated with a session's agent. |
| `clawsquads.workflows.list` | read | `squadId?` | Workflows with waves, steps and approval gates. |
| `clawsquads.usage.summary` | read | `squadId?` | Ledger runs and tokens per member over a 30-day window. |
| `clawsquads.workflow.grades` | read | `squadId?`, `workflowId?`, `limit?` (default 20) | Impartial grades, trends and operator scores/comments. |
| `clawsquads.workflow.start` | write | `squadId`, `workflowId` | Start or advance a workflow. |
| `clawsquads.workflow.approve` | write | `squadId`, `workflowId`, `stepId`, `cardId`, `run` (≥ 1), `revision`, `updatedAt` | Approve a gated step and resume. All fields are required; `revision` and `updatedAt` guard against approving a stale step. |
| `clawsquads.workflow.grade` | write | `squadId`, `workflowId`, `runNumber?` (≥ 1), `auditorModel?` | Grade a run with an isolated impartial auditor. |
| `clawsquads.workflow.rate` | write | `squadId`, `gradeId`, `score?` (0–100 or null), `comment?` (string or null) | Save an operator score and comment on a grade. |
| `clawsquads.workflow.gradeSuggestion` | write | `squadId`, `gradeId`, `suggestionId`, `decision` (`apply` or `dismiss`) | Apply or dismiss an improvement suggestion from an audit. |
| `clawsquads.card.assign` | write | `squadId`, `member`, `task`, `notes?`, `session?` | Assign a task card to a squad member. Quick Assign sends the panel's `sessionKey`, `sessionId`, `agentId` and available `lifecycleRevision` inside `session`. OpenClaw verifies write access before creation. Results and review requests stay bound to that conversation. |
| `clawsquads.dashboard.design` | write | `squadId`, `prompt` (length-limited) | Hands a custom-dashboard design brief to the coordinator as a card labeled `dashboard`. Returns the card id and whether it started. |
| `clawsquads.dashboard.seed` | write | `squadId`, `sessionKey?`, `force?` | Create the squad's starter dashboard tab and widgets (same as `dashboard seed`). `UNAVAILABLE` when the host cannot place them. |
| `clawsquads.openshell.verify` | — | `squadId`, `memberId` | Run the isolated OpenShell check for a provisioned, managed member and return `{ squadId, memberId, sandbox, policyHash }`. Answers `INVALID_REQUEST` unless the member is provisioned with per-session isolation on OpenShell, `UNAVAILABLE` when OpenShell does not confirm the policy. |

Required scope for `clawsquads.openshell.verify` is the host default; it is registered without an explicit scope.

## HTTP routes

All routes are served by the OpenClaw gateway under `/plugins/clawsquads/`.

| Route | Methods | Auth | Purpose |
| --- | --- | --- | --- |
| `/plugins/clawsquads/panel` | `GET` | gateway | The ClawSquads panel (`?squad=<id>` selects a squad). Self-contained HTML with inline styles and no external scripts, stylesheets or images. |
| `/plugins/clawsquads/panel/manifest` | `POST` | plugin | Manifest edits from the panel. |
| `/plugins/clawsquads/panel/action` | `POST` | plugin | Panel actions (approvals, board writes, clips and others). |
| `/plugins/clawsquads/clip` | `GET`, `POST` | gateway | Save a page clip into a squad's shared folder; list squads. |

Routes with `auth: gateway` require the gateway's bearer token, checked by the gateway before the handler runs. Routes with `auth: plugin` are authenticated by the plugin's own handler. Handler failures answer `500` with a JSON error body.

### `POST /plugins/clawsquads/clip`

Saves a page clip as Markdown in the squad's shared folder. Unless `ingest` is `false`, it also hands the clip to the librarian (else the coordinator) as a Workboard card labeled `clip`.

Request body (JSON object):

| Field | Required | Description |
| --- | --- | --- |
| `squad` | yes | Squad id, or `auto` to route the clip to the best-matching squad. |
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
