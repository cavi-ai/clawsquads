---
title: Getting started
description: Install ClawSquads, provision the Guarded Delivery preset and run your first workflow.
order: 2
---

# Getting started

## Prerequisites

| Requirement | Notes |
| --- | --- |
| OpenClaw `>= 2026.12.15` | The plugin's peer dependency |
| Node.js 24.16 or later on 24.x, or 26.1 or later | ClawSquads uses `node:sqlite` and has no native addons |
| pnpm | Needed to build from source |
| OpenShell plugin | Only for squads configured to use OpenShell |
| Workboard plugin | Required for the native Workboard adapter. The internal board can dispatch cards without it |
| A working model route | Any model your OpenClaw Gateway can reach |

Optional integrations: `memory-wiki` and `lobster`.

### Optional OpenShell setup

The bundled presets use the host runtime by default. For per-session OpenShell isolation, install the backend on the Gateway host and add `--backend openshell` to `init`.

```sh
openshell status
openshell sandbox list
openclaw plugins install @openclaw/openshell-sandbox
openclaw gateway restart
openclaw plugins inspect openshell --runtime --json
```

If the backend is installed but disabled, run `openclaw plugins enable openshell` instead of the install step. Provisioning stops if OpenClaw cannot load the plugin or verify its gateway.

## Install the plugin

From a source checkout:

```sh
pnpm install --frozen-lockfile
pnpm sync:local
```

`pnpm sync:local` builds and installs the plugin without restarting the Gateway. On a live Gateway it checks the running version, commit, working tree state and build time against the installed build. An offline Gateway loads the plugin on its next start. A busy Gateway leaves the installation unchanged and returns exit code 3.

Confirm the installed build:

```sh
openclaw clawsquads version
```

## Create the Guarded Delivery squad

Guarded Delivery has a planner, a researcher, a builder and a reviewer. With OpenShell selected, the researcher gets the GitHub policy, the builder gets npm and the reviewer has no network grants.

```sh
openclaw clawsquads presets
openclaw clawsquads init --id delivery --preset guarded-crew
openclaw clawsquads plan --squad delivery
openclaw clawsquads up --squad delivery
openclaw clawsquads doctor --squad delivery
```

| Command | Effect |
| --- | --- |
| `init` | Writes the squad manifest. Nothing is provisioned yet |
| `plan` | Shows what `up` will create, with each role's model, isolation, tools and delegation |
| `up` | Provisions every member |
| `doctor` | Checks the squad against the Gateway's settings |

Add `--up` to `init` to write and provision in one step. Use `--squad <id>` to select a saved squad when a command targets one.

### Check a member's OpenShell sandbox

```sh
openclaw clawsquads openshell-verify --squad delivery --member delivery-researcher
```

This starts or reuses a dedicated check session with that member's workspace and policy, without a model call.

## Run the first workflow

1. Open **ClawSquads → Guarded Delivery → Workflows → Workflow DAG** in the OpenClaw Control UI and select **Ship change**.
2. Choose **Edit workflow** and add the repository URL and the requested change to the research step's notes. Save.
3. Select **Start workflow**.
4. Find the patch, test results, review and release handoff in **Board → Kanban**.

## Create a custom squad

Ask the agent working on your project. If you're starting from scratch, you can ask the Gateway's configured system agent.

> Set up a ClawSquad to write and review our next release announcement.

The agent you ask coordinates this squad unless you name a different lead. Gateway defaults stay unchanged. Delegated tasks use on-demand profiles by default. Review the proposed roles, tools and models in the **ClawSquads** tab, then approve setup.

To handle setup through the Gateway's system agent, run:

```sh
openclaw clawsquads setup system-agent
```

To bring an existing team instead, adopt it:

```sh
openclaw clawsquads adopt --coordinator lead --id team --specialist dev --specialist qa
```

Use `--solo` to adopt the coordinator alone.

## Verify

```sh
openclaw clawsquads status --squad delivery
openclaw clawsquads doctor --all
```

## Next steps

- [Concepts](concepts.md) for how squads, tiers and the brief fit together
- [Presets and templates](presets-and-templates.md) to pick a starting point
- [Troubleshooting](troubleshooting.md) if a check fails
