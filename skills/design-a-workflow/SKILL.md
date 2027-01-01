---
name: design-a-workflow
description: Design or improve a squad workflow with measurable outputs, direct handoffs and evidence from prior runs.
---

# Design a workflow

Follow the [Canonical principles](../../docs/principles.md). Use automated proof everywhere. A step gets an `approval` only for a decision the operator explicitly reserves.

## Start from the result

The squad coordinator plans the work from the brief, project decisions and relevant prior results. Compare those with `squad_roster` and any named workflow. Keep configured access, routing, limits and reserved decisions.

## Build the shortest complete path

- Honor assigned owners. For unassigned steps, match the job to the runner's domain, relevant skills and project access. A coordinator who tracks a code change needs separate engineering qualifications to implement it. For an owned `ephemeral`, its standing owner runs the card and the profile supplies the specialist capability.
- Run independent units in parallel within configured limits. For each handoff, list the producer directly in `needs` and copy its exact `outputs` path into the consumer's `inputs`. Use durable paths relative to the workflow folder, never `tmp` or `.tmp`.
- On OpenShell, publish text up to 256 KiB with `squad_handoff` (`action: "write"`) on the internal board or `workboard_attachment_add` on OpenClaw Workboard. For media or folders, use [HTTPS artifact references](../../docs/workflows.md#artifact-handoffs) the recipient can fetch. Read parent inputs with `squad_handoff`.
- Show the plan in the workflow's steps and dependencies. Give each delegated task a visible step with its runner, output and `check`. Keep work in the run so the operator can follow it without polling chat.
- Include a quality check or review step before delivery. For a data export, open the file, compare row counts with the source and check for missing keys. Put the evidence with the output. Use the delivery step for this check when it can verify the result directly.
- On failure, use the observed error to correct the affected unit. Keep valid outputs. Reconcile uncertain external effects at the destination before retrying. Continue independent work and report any unresolved dependency with its evidence.

Avoid duplicate owners, planning cards that restate the brief, review loops, invented deadlines, main-chat polling and approval requests as a substitute for verification.

## Save and run

Check `squad_roster` saved workflows before proposing. When adding, removing, or modifying steps on an existing workflow, update that workflow in place by calling `squad_workflow_propose` with its existing `workflow.id` and the full updated `steps` array — never create a duplicate workflow alongside it unless the operator explicitly asked for a separate workflow (`allowSeparateWorkflow: true`).

Submit the complete `workflow` through `squad_workflow_propose`. Use reusable lower-kebab IDs, a goal and steps with IDs, titles and runners. Never create per-run, dated, or shift-stamped workflow IDs or names (e.g., `pipeline-20261231-s6`); keep workflows reusable and start each run with `squad_workflow_run`.

By default the coordinator's proposal is saved to the squad at once. Member proposals follow the configured submission mode. A revision that removes an approval goes to the operator. Check the returned status. If execution was requested and the workflow is saved, start it with `squad_workflow_run` and `workflowId`.

## Improve from evidence

Use the affected cards, corrections and Workshop grades. Fix the largest observed loss at its source. Compare one change on the same brief. Hold quality constant and compare elapsed time, rework and tokens per verified output. Skip extra reviews when the result already meets the target.
