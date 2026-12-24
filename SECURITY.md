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

- **Per-session sandboxes.** New managed members run in OpenShell sandboxes, one per session. Docker and host (`off`) runtimes are explicit choices.
- **Network denied by default.** Sandboxes start with network access denied. Each member's `openshellPolicy` grants only the presets (`github`, `npm`, `pypi`) or endpoints its role needs.
- **Non-root.** The first sandboxed tool waits for OpenClaw to create the sandbox, confirm a non-root user and apply the member's network policy.
- **Operator approval.** Blocked egress surfaces in the Control UI. The operator allows a host once, allows it always, or denies it. Workflow approval gates pause downstream steps until approved.
- **Scoped tools.** Each member and spawn profile has its own tool allowlist. Members exchange results through declared Workboard attachments and artifact references, not shared host files.
- **Local routing.** Local-only model routing blocks any operation without a verified local route.
- **Gateway-side checks.** `openclaw clawsquads doctor` and `openclaw clawsquads openshell-verify` check the configuration without a model call.

## Out of scope

ClawSquads orchestrates agents; it does not replace OpenClaw's agent runner, Workboard dispatcher, Lobster engine or OpenShell. Vulnerabilities in those components should be reported to their projects. Members running with the `off` runtime act with the operator's host permissions.

See [docs/security.md](docs/security.md) for the full model.
