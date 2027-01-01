---
title: Troubleshooting
description: Run the doctor, read its findings and fix common setup problems.
order: 11
---

# Troubleshooting

## Run the doctor

```sh
openclaw clawsquads doctor --squad <id>      # one squad
openclaw clawsquads doctor --all             # the install and every squad
openclaw clawsquads doctor --all --fix       # repair unset hook consent and eligible disabled plugins
openclaw clawsquads doctor --lint --json     # every squad, as health checks
```

Findings have a severity (`error` or `warn`) and a code. `--lint` accepts `--only <id>` and `--skip <id>` to select checks.

Also useful:

```sh
openclaw clawsquads status --squad <id>
openclaw clawsquads openshell-status --squad <id>
openclaw clawsquads openshell-verify --squad <id> --member <member-id>
openclaw clawsquads version
```

## Common findings

| Code | Severity | Meaning | Fix |
| --- | --- | --- | --- |
| `openshell-plugin-off` | error | The squad runs in OpenShell but the Gateway's OpenShell plugin is not enabled | `openclaw plugins enable openshell` (or install `@openclaw/openshell-sandbox`), then `openclaw gateway restart` |
| `openshell-image-unset` | warn | The Gateway has no OpenShell image configured | Set `plugins.entries.openshell.config.from`, or let provisioning fill in the default image |
| `openshell-policy-not-baseline` | warn | New sandboxes do not start on the no-network baseline policy | Make the creation policy explicitly deny network access |
| `openshell-policy-unapplied` | warn | A member's policy is not applied to its sandbox | `openclaw clawsquads openshell-policy --squad <id> --apply` |
| `hooks-consent-missing` | warn | `plugins.entries.clawsquads.hooks.allowConversationAccess` is unset | `openclaw clawsquads doctor --all --fix`, or set it yourself |

Other codes cover OpenShell binds, handoff channels, shared scope, worker tools and ACP backends. Each finding's message names the field to change.

## Install and build

| Symptom | Cause and fix |
| --- | --- |
| `pnpm sync:local` exits non-zero and reports the Gateway is busy | Nothing was installed. Run it again when the Gateway is idle |
| `could not verify the live plugin build` | Installation finished, but the Gateway did not confirm the staged build. Compare `openclaw clawsquads version` with `build` from `openclaw gateway call clawsquads.squad.status --json` |
| Provisioning stops with an OpenShell error | OpenClaw could not load the plugin or verify the Gateway. Run `openclaw plugins inspect openshell --runtime --json` |
| A plugin update needs a newer Gateway API | Install the OpenShell release that matches your OpenClaw version, for example `@openclaw/openshell-sandbox@2026.12.15` on OpenClaw 2026.12.15 |
| `init` refuses to write | The doctor reported errors. Fix them, or pass `--force` to write anyway |
| `init` reports the manifest already exists | Choose another `--id`, or remove the squad with `disband` |

## Sandbox and network

| Symptom | Fix |
| --- | --- |
| A member cannot reach a host | The sandbox starts with network denied. Add a preset (`github`, `npm`, `pypi`) or `allowEndpoints` to the member's `openshellPolicy`, run `openshell-policy --write --lint`, then `--apply` |
| OpenShell denies an endpoint | Check the member's network policy in Guard. Allow once queues the matching retry. Allow always saves the endpoint |
| The tab shows the Gateway reachable but access is wrong | A reachable Gateway proves nothing about rules. Open **OpenShell Guard & Policies** to inspect the applied policy |

## Models

| Symptom | Fix |
| --- | --- |
| A local-only operation is blocked | Local-only routing needs a verified local route. Check a reply and a tool call, recheck the OpenClaw catalog and use the exact local model key with `--local-model <provider/model>` |
| The squad's prompt lacks the brief | Check `plugins.entries.clawsquads.hooks.allowPromptModification`; when it is `false` the host omits the plugin's lines |

## Data

| Task | How |
| --- | --- |
| Roll back a manifest change | `openclaw clawsquads history undo --squad <id>`, or `history restore --rev <n>` |
| Rebuild squad memory search | Delete the SQLite index under `<privateRoot>/.memory`; it rebuilds on the next recall |
| Recover a member's voice settings | `openclaw clawsquads voice recover --member <id>` |
| Remove a squad | `openclaw clawsquads disband --squad <id> --yes`. Its agents and workspaces stay on the Gateway |
