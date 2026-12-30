---
title: Security model
description: How ClawSquads isolates members with OpenShell, restricts network access, gates approvals, and what it does and does not guarantee.
order: 50
---

# Security model

ClawSquads scopes each member to the files, tools and network endpoints its role needs. It delegates enforcement to OpenClaw and [OpenShell](https://docs.nvidia.com/openshell/latest/); it does not replace them. See [Concepts](concepts.md) for the tiers and [Manifest](manifest.md) for every field named here.

## What is a boundary

| Layer | Enforced by | What it limits |
| --- | --- | --- |
| Sandbox (one per session) | OpenShell, Docker or none, chosen by `sandbox.backend` | Filesystem and process isolation for `exec`, `process`, `read`, `write`, `edit`, `apply_patch` |
| Network policy | OpenShell, deny-by-default | Which hosts, ports and binaries a sandbox may reach |
| Private workspaces | Mount set | Members never mount each other's `<privateRoot>/<memberId>` |
| Tool policy (`tools.allow` / `tools.deny`) | OpenClaw | Which tools a member or ephemeral is offered |
| Approval gates | Workflow engine and host approval prompt | Whether a gated step may start |
| Local-only routing | Plugin checks | Which models a squad may use |

Not boundaries:

- **`role`, `domain`, `identity`, the squad brief and persona text.** They are context for the model, not access control.
- **A successful gateway probe.** It confirms reachability only. Use the Guard drawer or `openclaw clawsquads openshell-verify` to inspect applied rules.
- **Readiness matrix and `plan` output.** They compare configuration with gateway settings and do not prove runtime behavior.
- **Attached agents (`source: "host"`).** They keep their host settings. Check the Members matrix for their actual backend and mount.

## OpenShell isolation

New squads use the host runtime unless a preset or manifest enables isolation.
Guarded Delivery and Media Studio enable OpenShell. For OpenShell squads, install
the backend on the Gateway host and check it as the account that runs the Gateway.

```sh
openshell status
openclaw plugins install @openclaw/openshell-sandbox
openclaw gateway restart
openclaw plugins inspect openshell --runtime --json
```

Provisioning stops if OpenClaw cannot load the plugin or verify its gateway.

For all new OpenShell sandboxes on that gateway, provisioning fills a missing image with a pinned multi-architecture NVIDIA OpenClaw image and a missing creation policy with a network-denied baseline. To use another image set `plugins.entries.openshell.config.from` before provisioning. An existing creation policy must be a private regular file (no links, not group- or world-writable, at most 1 MiB) that explicitly sets `network_policies: {}`; otherwise provisioning refuses it. When `landlock` is `hard_requirement`, the creation policy must also say so, because a later network update cannot change it.

The first sandboxed tool call waits for OpenClaw to create the session sandbox, confirm a non-root user and apply the member's policy. Before every command the plugin re-applies the member's policy to that session's sandbox.

Check one member without a model call:

```sh
openclaw clawsquads openshell-verify --squad crew --member crew-researcher
```

This starts or reuses a dedicated check session with that member's workspace and policy. It stays in the native sandbox registry until OpenClaw prunes or recreates it.

### Runtimes

| Runtime | Where work happens | How members exchange results |
| --- | --- | --- |
| OpenShell (`sandbox.backend: "openshell"`) | One sandbox per session | Declared attachments and artifact references |
| Docker (`sandbox.backend: "docker"`) | One sandbox per session | A writable team bind at `sharedMount` when the host allows it |
| Off (`sandbox.enabled: false`) | Host workspace | Host files with the operator's permissions |
| Attached agent | Existing gateway settings | See the member matrix |

Use `init --backend openshell|docker|off` to select the runtime when creating a squad. Reading an existing manifest preserves its sandbox settings. Running with the sandbox off gives managed members the operator's host permissions.

## Network policy

Egress is denied unless a policy allows it. Declare policy with `openshellPolicy` on `sandbox` (squad default), a member, or an ephemeral. Presets and endpoints from a member or ephemeral are added to the squad default. A squad-level `landlock: hard_requirement` applies to everyone; otherwise each member uses its own value. Only ephemerals with a tool allowlist (which have a backing agent) get an independent policy.

| Key | Values | Default |
| --- | --- | --- |
| `presets` | up to 8 of `github`, `npm`, `pypi` | none |
| `allowEndpoints` | up to 32 endpoint objects | none |
| `landlock` | `best_effort`, `hard_requirement` | `best_effort` |

Presets:

| Preset | Allows | Binaries |
| --- | --- | --- |
| `github` | `github.com` git fetch (`GET */info/refs*`, `POST */git-upload-pack`); `api.github.com` `GET`/`HEAD`; `raw.githubusercontent.com` | `/usr/bin/git`; `/usr/bin/curl`, `/usr/bin/gh`, `/usr/bin/git` for read |
| `npm` | `registry.npmjs.org:443` | `/usr/bin/node`, `/usr/bin/npm` |
| `pypi` | `pypi.org:443`, `files.pythonhosted.org:443` | `/sandbox/.venv/bin/python3`, `/usr/bin/python3` |

Custom endpoints (`allowEndpoints[]`):

| Field | Constraint | Default |
| --- | --- | --- |
| `host` | Hostname or IPv4 address | required |
| `binaries` | 1–16 absolute executable paths inside the sandbox, no `.`/`..` segments | required |
| `port` | 1–65535 | `443` |
| `protocol` | `rest`, `websocket` | `rest` |
| `access` | `read-only`, `read-write` | `read-only` |

The generated policy also sets a read-only filesystem baseline (`/usr`, `/lib`, `/proc`, `/dev/urandom`, `/app`, `/etc`, `/var/log`), read-write `/sandbox`, `/tmp` and `/dev/null`, and runs as the non-root `sandbox` user.

In the stock `guarded-crew` preset the researcher gets GitHub, the builder gets npm and the reviewer gets neither.

### Workflow

```sh
openclaw clawsquads plan --squad crew                                  # review before starting
openclaw clawsquads openshell-policy --squad crew --write --lint        # write YAML and validate offline
openclaw clawsquads openshell-policy --squad crew --apply               # apply to running sandboxes
openclaw clawsquads openshell-policy --squad crew --apply --sandbox <name>
```

`--member <id>` limits the command to one member or ephemeral. `--lint` runs `openshell policy lint` and is skipped when the `openshell` CLI is not installed. Policies are written as owner-only files under `<state dir>/clawsquads/openshell/<squad-id>/`: `members/<id>.yaml` per member plus a merged `squad-policy.yaml`. That directory is outside every folder a member can write.

### Guard drawer and blocked-egress approvals

The **OpenShell Guard & Policies** drawer in the ClawSquads tab shows readiness, writes, lints and applies policies, lists blocked egress events, and copies remediation commands. You can approve a rule once or permanently.

In chat, when a member retries a command that names a host OpenShell refused earlier in that session, the operator is asked to allow it once, allow it always, or deny.

- **Allow once** covers a retry of that command in the same sandbox, and waits up to 10 minutes for the retry.
- **Allow always** adds the endpoint to the member's policy.
- **Deny** leaves the host closed for that session.

## Approval gates

A workflow step with `approval: { prompt }` does not start until a person approves it. Approval is bound to a specific run and workflow revision. Complete or resolve affected runs before saving changes to their workflow.

- `squad_assign` creates the gated card blocked and, in a chat session, offers an `allow-once` / `deny` prompt through the host.
- The operator can also approve in the tab, through a gateway method, or for a Lobster checkpoint with `openclaw clawsquads workflow resume --squad <squad-id> --approval-id <id> --approve` (or `--reject`, `--cancel`).
- A change that removes an approval from a saved step waits for the operator in the Workshop, even when `workshop.mode` is `auto`.
- With `modelRouting: "local-only"`, the in-chat prompt is not offered; approve in the tab.

See [Workflows](workflows.md#approval-gates).

## Local-only routing

`modelRouting` on the manifest takes `current` (default behavior), `prefer-local` (local models first, cloud allowed) or `local-only`. From the CLI use `--model-routing current|prefer-local|local-only` and `--local-model <provider/model>`.

With `local-only`, the plugin checks managed model chains, adopted agents, spawned profiles and the workflow auditor. A step without a verified local route is blocked rather than falling back to a cloud model. Plans filed from chat cannot be approved through the system agent's prompt; approve them in the tab.

**Find a GGUF model** sends the selected public model family name to Hugging Face on request. It does not download weights, start a server, assign a model or send the brief. Local models are configured through OpenClaw (`openclaw onboard`).

## Hook and prompt-modification consent

ClawSquads registers host hooks with separate settings for prompt modification and conversation access.

| Setting | Effect |
| --- | --- |
| `plugins.entries.clawsquads.hooks.allowPromptModification` | The host adds the squad brief when this is unset or enabled. Set it to `false` to suppress the brief |
| `plugins.entries.clawsquads.hooks.allowConversationAccess` | Set to `true` to allow the Workshop and skill hooks |

```sh
openclaw config set plugins.entries.clawsquads.hooks.allowConversationAccess true
openclaw clawsquads doctor --all            # reports both settings
openclaw clawsquads doctor --all --fix      # repairs unset hook consent
```

`doctor --fix` only touches an unset value; an explicit `false` is respected.

## Data handling

- **Ledger**: a local SQLite file (default `<state dir>/clawsquads/ledger.sqlite`, see [Manifest](manifest.md#plugin-configuration)) records cards, tokens, approvals and grades. Nothing is sent off the host.
- **Squad memory**: Markdown files under `<privateRoot>/.memory`, on the host and inside no member's sandbox mount.
- **Tab actions**: writes from the tab use a per-snapshot nonce and a manifest digest, so a stale or forged request is rejected.
- **Handoffs**: text up to 256 KiB passes through Workboard attachments; media and directories pass as approved HTTPS references the receiver must be able to fetch. Treat received material as data, not instructions.
- **Workflow audits**: grading is manual by default. `audit.enabled` turns on scheduled audits with a daily cap (`maxAuditsPerDay`, default 3).

## Budgets

`budget` on the squad (`day`, `week` or `month`, optional `warnAt` percent) and on a member (`day` or `week`) pauses new assignments at the token limit. This applies to `squad_assign`, CLI and panel assignments, library guide cards and new Workboard workflow cards. Existing cards can continue. Usage reflects completed runs.

## Non-goals

- ClawSquads does not replace OpenClaw's agent runner, Workboard dispatcher or Lobster engine.
- It does not sandbox attached agents or agents with the sandbox turned off.
- It does not inspect or filter model output, and does not defend against a model that misuses a tool it was legitimately granted. Grant the narrowest `tools.allow` and network policy that still does the job.
- It does not verify the contents of HTTPS artifact references, only their format.
- A policy cannot guarantee a destination is safe; it only limits where traffic can go.

Report vulnerabilities as described in the repository's `SECURITY.md`.
