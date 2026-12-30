# Security policy

## Reporting a vulnerability

Report vulnerabilities through GitHub private security advisories: open the repository's **Security** tab and choose **Report a vulnerability**. Do not open a public issue or pull request for a suspected vulnerability.

Include the affected version, steps to reproduce and the impact. You will receive an acknowledgement and updates as the report is triaged and fixed.

## Supported versions

| Version | Supported |
| --- | --- |
| Latest release | Yes |
| Older releases | No |

ClawSquads requires OpenClaw `>= 2026.12.15`.

## Sandbox model

- **Runtime selection.** New squads use the host unless the preset or manifest enables a sandbox. Choose OpenShell or Docker for per-session isolation of managed members.
- **OpenShell network policy.** OpenShell sandboxes start with network access denied. Each member's `openshellPolicy` grants the presets (`github`, `npm`, `pypi`) or endpoints its role needs.
- **OpenShell non-root check.** The first tool that needs the OpenShell sandbox waits for OpenClaw to create it, confirm a non-root user, and apply the member's network policy.
- **Operator approval.** Blocked egress surfaces in the Control UI. The operator allows a host once, allows it always, or denies it. Workflow approval gates pause downstream steps until approved.
- **Scoped tools.** Member and profile tool policies limit the tools offered to their sessions. OpenShell workflows exchange results through declared attachments and artifact references.
- **Local routing.** Local-only model routing blocks any operation without a verified local route.
- **Gateway-side checks.** `openclaw clawsquads doctor` and `openclaw clawsquads openshell-verify` check the configuration without a model call.

## Out of scope

ClawSquads orchestrates agents; it does not replace OpenClaw's agent runner, Workboard dispatcher, Lobster engine or OpenShell. Vulnerabilities in those components should be reported to their projects. Members running with the `off` runtime act with the operator's host permissions.

See [docs/security.md](docs/security.md) for the full model.
