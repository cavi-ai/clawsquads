# Restricted Workboard cards

A restricted card needs a worker sandbox that confines access to the local
workspace. OpenShell does not provide that specific guarantee to Workboard.
OpenShell can still be used for other work. Docker and Podman support this
check, but the worker must also have a session-exclusive sandbox and writable
access limited to the permitted workspace. Workboard makes the final decision.

## Check a failed start

Replace the placeholders with the card ID and its assigned member ID:

```sh
openclaw workboard show <card-id> --json
openclaw sandbox explain --agent <member-id>
```

These commands only inspect state. Check the card's status and assignee,
then review the effective sandbox settings with the operator. If the target
uses OpenShell, ask the operator to review a compatible Docker or Podman
sandbox for that worker. Leave the card restricted. A backend change alone
does not establish that the workspace is safe to use.

ClawSquads checks an existing card when Workboard reports an explicit
restriction and the target backend is known. For new cards or incomplete
metadata, Workboard may report the restriction at launch. A workflow can
create cards even when a step fails to start. Check the existing run and
its approval holds before retrying. Other workers may already be running.

ClawSquads does not retry on the host, request broader permissions, or
change the card's workspace to get past a refusal.
