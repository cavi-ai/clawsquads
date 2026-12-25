---
title: Manifest reference
description: Every field of the squad manifest (squad.json) and the plugin configuration, with types, defaults and constraints.
order: 40
---

# Manifest reference

A squad is described by one JSON file, `squad.json`. Everything the provisioner does is derived from it. Squads live at `<squadsDir>/<id>/squad.json`; see [plugin configuration](#plugin-configuration). Unknown keys are rejected, and validation reports every problem at once as `path: message`.

Related: [Concepts](concepts.md), [Security](security.md), [Workflows](workflows.md), [CLI](cli.md).

## Complete example

```json
{
  "schemaVersion": 1,
  "version": "0.1.0",
  "id": "alpha",
  "name": "Alpha Team",
  "modelRouting": "current",
  "budget": { "tokens": 2000000, "period": "week", "warnAt": 80 },
  "sharedDir": "/srv/squads/alpha/shared",
  "privateRoot": "/srv/squads/alpha/private",
  "sharedMount": "/squad",
  "coordinator": {
    "id": "atlas",
    "role": "planner",
    "model": "<provider/model>",
    "identity": { "name": "Atlas", "emoji": "🧭" },
    "tools": { "deny": ["browser"] }
  },
  "specialists": [
    {
      "id": "vale",
      "role": "builder",
      "domain": "delivery",
      "delegates": ["sage"],
      "openshellPolicy": { "presets": ["npm"] },
      "budget": { "tokens": 500000, "period": "day" }
    },
    {
      "id": "sage",
      "role": "librarian",
      "domain": "library",
      "source": "template",
      "template": "stock:librarian"
    }
  ],
  "ephemerals": [
    {
      "id": "log-reader",
      "purpose": "Read and summarize build logs",
      "owner": "vale",
      "thinking": "low",
      "runTimeoutSeconds": 300,
      "tools": { "allow": ["read", "exec"] },
      "openshellPolicy": {
        "allowEndpoints": [{ "host": "ci.example.com", "binaries": ["/usr/bin/curl"], "access": "read-only" }]
      }
    }
  ],
  "projects": [
    { "id": "app", "name": "App repo", "path": "/srv/repos/app", "isolate": "worktree" }
  ],
  "workflows": [
    {
      "id": "ship-change",
      "goal": "Build and publish a change",
      "project": "app",
      "steps": [
        { "id": "build", "title": "Implement", "runner": "vale", "outputs": ["change/patch.diff"] },
        { "id": "publish", "title": "Publish", "runner": "atlas", "needs": ["build"],
          "inputs": ["change/patch.diff"], "approval": { "prompt": "Publish this change?" } }
      ]
    }
  ],
  "sandbox": {
    "enabled": true,
    "backend": "openshell",
    "openshellPolicy": { "landlock": "best_effort" }
  },
  "ui": { "victory": "banner" },
  "audit": { "enabled": false, "schedule": "manual", "maxAuditsPerDay": 3 },
  "memory": { "adapter": "knowledge" }
}
```

## Conventions

- **Ids** (squad, member, ephemeral, workflow, step, project, domain): lower-kebab, `a-z`, `0-9` and dashes, no leading dash, 1–48 characters.
- **One id namespace** across the coordinator, specialists and ephemerals. A workflow id only needs to be unique among workflows, a step id among its workflow's steps, a project id among projects.
- **Paths** named as host or container paths (`sharedDir`, `privateRoot`, `sharedMount`, `extraSharedRoots`, project `path`) must be absolute.

## Top level

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `schemaVersion` | `1` | required | The manifest format version |
| `version` | string `MAJOR.MINOR.PATCH` | `"0.1.0"` | The squad's own version. Member Template packages are built with it and ledger entries record it. Raise it with `history bump --part major\|minor\|patch` |
| `id` | id | required | Squad id |
| `name` | string, 1–120 | none | Display name |
| `modelRouting` | `current` \| `prefer-local` \| `local-only` | none (current routing) | See [Security](security.md#local-only-routing) |
| `budget` | object | none | `tokens` (positive int), `period` (`day` \| `week` \| `month`), optional `warnAt` (int 1–99, percent at which the tab warns). New cards pause when members collectively reach the limit |
| `sharedDir` | absolute path | required | Host directory every member can read and write. The squad's only shared filesystem surface |
| `privateRoot` | absolute path | required | Parent of `<privateRoot>/<memberId>`. Kept apart from `sharedDir`. Memory defaults to `<privateRoot>/.memory` |
| `sharedMount` | absolute path | `"/squad"` | Container path where `sharedDir` is mounted |
| `coordinator` | [member](#members) | required | Exactly one |
| `specialists` | array of [specialist](#members) | `[]` | Max 32 |
| `sharedMembers` | array of [shared member references](#shared-members) | absent | Max 32 |
| `ephemerals` | array of [ephemeral](#ephemerals) | `[]` | Max 64 |
| `workflows` | array of [workflow](#workflows) | absent | Max 16 |
| `projects` | array of [project](#projects) | absent | Max 32 |
| `sandbox` | [object](#sandbox) | `{ "enabled": true }` | |
| `ui` | [object](#ui) | absent | |
| `audit` | [object](#audit) | absent | |
| `workflowEngine` | id | `lobster` | Default workflow engine adapter |
| `board` | object | auto | Set `adapter` to `internal` or `openclaw`. Defaults to `internal` for OpenShell squads or when the Workboard plugin is disabled |
| `memory` | object | absent | `adapter` (id, default `knowledge`) and `vaultPath` (string, 1–1024) |

## Members

The coordinator and each specialist share these fields. Members are standing agents with a private workspace; `role` and `domain` are model-visible context, not access control.

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `id` | id | required | |
| `role` | string, 1–120 | none | Short description shown to teammates |
| `source` | `agent` \| `template` \| `host` | `agent` | `agent`: `up` creates the agent and seeds its workspace. `template`: `up` installs `template`. `host`: attach an agent the gateway already has; the squad never creates or removes it |
| `template` | string | none | Required with `source: "template"`, rejected otherwise. A package directory (absolute or relative to the manifest), a ClawHub ref like `@publisher/slug`, a stock template `stock:coordinator\|builder\|reviewer\|researcher\|librarian`, or a host role `role:coordinator\|researcher\|writer\|reviewer` |
| `model` | string | none | Model key. Blank follows the group or native setting |
| `tools` | object | none | `allow` (non-empty array of tool names) narrows what the host offers; `deny` removes tools; [`rules`](#tool-argument-rules) constrain tool arguments |
| `skills` | array of string (1–300 each) | none | Max 32. `SKILL.md` files or directories copied into the member's workspace on `up` |
| `persona` | string, 1–16384 | none | Markdown persona and guardrails, written as `PERSONA.md`. Must contain text and no control characters |
| `effort` | `none` \| `minimal` \| `low` \| `medium` \| `high` \| `xhigh` \| `max` | none | Portable reasoning effort |
| `lobster` | boolean | on for the coordinator, off for specialists | Grants the `lobster` tool |
| `identity` | object | none | Cosmetic: `name` (≤80), `emoji` (≤16), `avatar` (data URI `data:image/(png\|jpeg\|gif\|webp\|svg+xml);base64,…`, or a path relative to the manifest with no `..` segment), `theme` (≤80, the host identity theme) |
| `voice` | object | none | `voiceId` (required, ≤160), `provider`, `label` (≤80), `modelId` (≤120), `auto` (`off` \| `always` \| `inbound` \| `tagged`) |
| `extraSharedRoots` | array of absolute paths | none | Extra host roots this member alone may mount |
| `openshellPolicy` | [policy](#openshell-policy) | none | Network and landlock additions for this member |
| `budget` | object | none | `tokens` (positive int), `period` (`day` \| `week`). `squad_assign` gives no new card once reached |
| `runtime` | object | native | `type`: `native` \| `acp`. With `acp`, an `acp` object is required: `agent` (1–64, letters, digits, `.`, `_`, `-`), optional `backend`, `model` (≤160), `cwd` (absolute, ≤1024), `swarm` (boolean). `acp` is rejected with `native` |
| `sharedWith` | array of squad ids or `"*"` | absent | Max 64. Consumer squads authorized to use this member |

Specialists add:

| Field | Type | Notes |
| --- | --- | --- |
| `domain` | id | Routing key and shared memory scope for specialists that share it |
| `delegates` | array of specialist ids, 1–31 | Specialists this member may spawn through `sessions_spawn`. Each named once, no cycles, not allowed on `source: "host"` members, and the member must allow `sessions_spawn` |

### Shared members

Set `"sharedWith": ["delivery"]` on the `research` squad's standing member `scout`. In the
`delivery` manifest, add `"sharedMembers": [{ "id": "scout", "homeSquad": "research" }]`.
Each reference can also specify `role` and `domain` for the consumer's roster.

The home squad owns the member's identity and workspace. The consumer can assign Workboard
cards and use the member as a workflow runner on its own board while the share is authorized.
Use **Members → Shared Services** to inspect incoming and outgoing shares. Steps with
`ephemeral` require a standing member of the consumer squad.

## Ephemerals

On-demand spawn profiles, not standing members.

Give each profile an explicit `provider/model` key, a tool policy, and a positive
`runTimeoutSeconds`. Bind skills named in its purpose or persona in `skills[]`.
Doctor flags omissions. A spawn without an explicit model key is refused.

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `id` | id | required | |
| `role` | string, 1–120 | none | Role shown separately from the profile's display name |
| `purpose` | string, 1–280 | required | Shown to the spawning agent |
| `owner` | member id | none | The only standing member that may spawn it. The owner must be allowed `sessions_spawn` |
| `domain` | id | none | Only a coordinator or a specialist in that domain may spawn it |
| `memory` | `"private"` | none | Private notes searchable across runs by the owner. Requires `owner` and explicit `tools.allow` of `memory_search`, `memory_get` and `write` (not denied) |
| `model` | string | none | Set an exact `provider/model` key for the spawned run |
| `thinking` | `off` \| `minimal` \| `low` \| `medium` \| `high` \| `xhigh` \| `max` | none | |
| `effort` | as member `effort` | none | Maps to `thinking` when `thinking` is omitted (`none` becomes `off`) |
| `persona` | string, 1–16384 | none | Materialized on backed ephemerals |
| `tools` | object | none | `allow`, `deny`, and [`rules`](#tool-argument-rules). Runtime-scoped profiles apply this policy to the spawned session |
| `skills` | array of string | none | Skill names or paths. Runtime lanes include verified `SKILL.md` contents in the child task when the host resolves the bindings |
| `runTimeoutSeconds` | integer ≥ 0 | none | Use a positive timeout matched to the workload |
| `identity` | object | none | Display `name`, `emoji`, or a bundled portrait as `avatar` |
| `isolation` | `runtime` \| `backing` | automatic | Runtime scope uses a child session. Backing needs a tool allowlist and is used for a persistent workspace, private memory, or a custom OpenShell policy |
| `openshellPolicy` | [policy](#openshell-policy) | none | |
| `runtime` | `subagent` \| `acp` | `subagent` | `acp` only where ACP execution is permitted |

Pass scoped artifacts for extra inputs. Doctor rejects ephemeral `sharedRoots` because
the runtime cannot mount them.

### Tool argument rules

Use `tools.rules` to constrain arguments on an allowed tool or tool glob.
All matching rules apply. A rule can require parameters, restrict values with
`in` or `notIn`, constrain string prefixes, reject substrings, or forbid
parameters entirely with `denyParams`.

```json
{
  "allow": ["mcp__catalog__lookup"],
  "rules": [
    {
      "tool": "mcp__catalog__lookup",
      "params": { "collection": { "required": true, "in": ["public-docs"] } },
      "denyParams": ["includeDrafts"]
    }
  ]
}
```

## Workflows

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `id` | id | required | Unique among workflows |
| `name` | string, 1–120 | none | |
| `goal` | string, 1–2000 | none | |
| `project` | project id | none | Must exist in `projects`. Absent means squad-wide |
| `engine` | id | squad `workflowEngine`, else `lobster` | |
| `steps` | array, max 32 | required | |

Step fields:

| Field | Type | Notes |
| --- | --- | --- |
| `id` | id | Unique within the workflow |
| `title` | string, 1–120 | |
| `runner` | id | A standing member id from the squad or an authorized shared member |
| `needs` | array of step ids | Dependencies; no cycles |
| `priority` | `low` \| `normal` \| `high` \| `urgent` | |
| `notes` | string, 1–2000 | |
| `approval` | `{ "prompt": string 1–300 }` | Approval gate before the step |
| `ephemeral` | id | Profile the runner spawns (`eph:<id>`). Requires a standing member of this squad |
| `ephemeralMode` | `"context"` | The runner uses its own private notes. Requires a `memory: "private"` profile owned by the runner |
| `inputs`, `outputs` | arrays of string 1–240, max 16 | Artifact names |
| `check` | string, 1–1000 | Verification before completion |

A step that spawns a profile is checked against the profile's `owner` and `domain`. See [Workflows](workflows.md).

## Projects

| Field | Type | Notes |
| --- | --- | --- |
| `id` | id | Unique among projects |
| `name` | string, 1–120 | |
| `path` | absolute path, 1–2000 | Repository or project folder |
| `isolate` | `"worktree"` | Each card runs in its own git worktree and branch, reviewed before it merges |

## Sandbox

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `enabled` | boolean | `true` | `false` runs members on the host with the operator's permissions |
| `backend` | `docker` \| `openshell` | follows the gateway; new squads choose `openshell` | |
| `image` | string | none | Sandbox image (Docker) |
| `network` | string | none | Docker network (Docker) |
| `openshellPolicy` | [policy](#openshell-policy) | none | Squad-wide default |

### OpenShell policy

Valid on `sandbox`, members and ephemerals. Details and semantics: [Security](security.md#network-policy).

| Field | Type | Constraint |
| --- | --- | --- |
| `presets` | array of `github` \| `npm` \| `pypi` | max 8 |
| `allowEndpoints` | array | max 32 |
| `allowEndpoints[].host` | string | hostname or IPv4 |
| `allowEndpoints[].binaries` | array of absolute paths | 1–16 |
| `allowEndpoints[].port` | integer | 1–65535, default `443` |
| `allowEndpoints[].protocol` | `rest` \| `websocket` | default `rest` |
| `allowEndpoints[].access` | `read-only` \| `read-write` | default `read-only` |
| `landlock` | `best_effort` \| `hard_requirement` | default `best_effort` |

## UI

| Field | Type | Notes |
| --- | --- | --- |
| `skin` | string, 1–64 | Tab skin |
| `dashboards` | array of string (1–64), max 16 | Dashboards to offer |
| `skinsDir`, `dashboardsDir` | string | Directories for custom skins and dashboards |
| `victory` | `banner` \| `chiptune` \| `silent` | How the tab marks a card reaching done. Default `banner` |

## Audit

| Field | Type | Default | Notes |
| --- | --- | --- | --- |
| `enabled` | boolean | `false` | |
| `schedule` | `manual` \| `after-run` \| `daily` \| `weekly` | `manual` | |
| `auditorModel` | string, 1–160 | automatic | |
| `maxAuditsPerDay` | integer 1–20 | `3` | |

## Plugin configuration

Plugin settings live in the OpenClaw configuration under `plugins.entries.clawsquads.config`. Unknown keys are rejected. All are optional.

```json5
{
  plugins: {
    entries: {
      clawsquads: {
        config: {
          // squadsDir: "/srv/squads",
          // manifestPath: "/srv/other/squad.json",
          // memoryDir: "/var/lib/squad-memory",
          // ledgerPath: "/var/lib/clawsquads/ledger.sqlite",
          // workshop: { mode: "propose" },
        },
      },
    },
  },
}
```

| Option | Type | Default | Purpose |
| --- | --- | --- | --- |
| `squadsDir` | string | `<state dir>/squads` | Squads home: every `<squadsDir>/<id>/squad.json` is served |
| `manifestPath` | string | none | One squad manifest outside the squads home that this install also serves |
| `memoryDir` | string | `<privateRoot>/.memory` | Directory of the squad memory tree |
| `ledgerPath` | string | `<state dir>/clawsquads/ledger.sqlite` | Ledger SQLite file |
| `workshop.mode` | `propose` \| `auto` | `propose` | `propose`: only coordinators save workflows directly. `auto`: all standing members can. Suggestions and approval removals always need the operator |
| `attachedToolChanges` | object | none | Recorded before/after `allow`, `alsoAllow` and `deny` lists for attached agents' `agent` and `sandbox` tool policy |

Host consent for hooks is set separately under `plugins.entries.clawsquads.hooks`; see [Security](security.md#hook-and-prompt-modification-consent).

## Validating

```sh
openclaw clawsquads plan --squad <id>      # dry-run what provisioning would do
openclaw clawsquads doctor --squad <id>    # checks the manifest and its host state
openclaw clawsquads workflow validate --squad <id>
```

Manifest edits are versioned: `history list|diff|restore|undo|bump`. See [CLI](cli.md).
