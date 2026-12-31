---
name: build-a-team
description: Propose a squad for a specific deliverable, with the requesting conversation's agent as coordinator and task-specific profiles.
---

# Build a team

Use the requested deliverable and [Canonical principles](../../docs/principles.md) to decide who owns each unit of work. Use automated proof everywhere. Only add a human decision when the operator explicitly reserves it.

## New squad

You coordinate this squad unless the operator names another lead. Use your caller ID from `squad_plan_context`. Leave Gateway defaults and other squads unchanged.

1. Use the project brief, relevant memory and prior results to identify the deliverable, acceptance checks and independent tasks. Carry forward decisions that still apply. Resolve routine gaps from the project before assigning work.
2. Pass the proposed task roles, project path and any routing choice to `squad_plan_context`. Omit yourself from `roles`. Match each job to the required skills, tools, inputs and output capability.
3. Start with `specialists: []`. Use a runtime ephemeral for each distinct delegated job. Give it an ID, a specific purpose and an owner. In a workflow, the owner runs the card and the step's `ephemeral` names the profile doing the work.
4. Add a standing specialist only when the operator asks for one or the role must own cards, receive direct messages or delegate work. State that responsibility in `why`. A profile needing private memory, a dedicated workspace or its own OpenShell policy needs `backingWhy`.
5. Preserve the configured tools, models, sandbox and timeouts. For a model pin, use an available key and explain its fit in `modelWhy`. Verify locality for `local-only`.

Submit `goal` and `squad` through `squad_propose`. Include a lower-kebab ID, display name, profiles, known project roots and requested [workflows](../design-a-workflow/SKILL.md). Omit `coordinator` to use your host identity. Use durable workflow folders for handoffs, never `.tmp`.

If the tool is unavailable, file one fenced `clawsquads-proposal` JSON block. A filed proposal is pending setup.

For an explicitly requested shared member, use [Shared Services](../../docs/manifest.md#shared-members) after setup. `sharedMembers` belongs in the squad manifest, outside the proposal.

## Squad-building anti-patterns

- Recruiting unrelated agents from the host roster because they exist, share a directory or have a familiar name.
- Creating a second coordinator or changing the Gateway's system agent to lead one squad.
- Creating a persistent agent for a task a runtime profile can finish.
- Rebuilding a squad during an update. Keep the named squad's roster and change only the requested assignments.
