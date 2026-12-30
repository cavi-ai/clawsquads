---
title: ClawSquads
description: Turn one goal into a coordinated team of OpenClaw agents with scoped tools and optional sandboxing.
order: 1
---

# ClawSquads

**Tell your agent what you need. Approve the plan. Watch the squad work.**

ClawSquads is an OpenClaw plugin that turns one goal into a team of agents. A squad can provision agents, install them from templates, or attach existing agents. Members share a board, a team library, and an interactive Control UI tab.

OpenClaw runs the agents. ClawSquads supplies the team, the workflow, and the controls to inspect each handoff on native Workboard or the internal board.

![Squad home with the crew, task entry box and a workflow proposal.](../.github/assets/clawsquads-tab.jpg)

## How it works

1. **Ask.** Tell your main agent "Set up a ClawSquad to `<your goal>`". It inspects the available models and agents and files a proposal that explains each member's role, tools and model choice.
2. **Approve.** Review or edit the plan in the **ClawSquads** tab. Nothing is created until you approve it.
3. **Run and observe.** Start in **Workflows → Workflow DAG**. Follow cards in **Board → Kanban** and review completed runs in **Results → Run Records**.

![Workflow DAG, Members matrix, holographic collector card, and live MCP tool profiler.](../.github/assets/clawsquads-screens.jpg)

Open **Workflows → Workshop** for proposals and skill changes, **Members → Shared Services**
for cross-squad members, **Members → Staffing & Health** for staffing diagnostics, and
**Library** for the map of squad knowledge.

## Documentation

| Page | What it covers |
| --- | --- |
| [Getting started](getting-started.md) | Prerequisites, install, and your first squad |
| [Concepts](concepts.md) | Squads, tiers, templates, presets, the brief, Workboard, ledger and library |
| [Principles](principles.md) | Canonical operating principles for successful and optimal workflows |
| [Workflows](workflows.md) | Step graphs, approvals, handoffs, runs and scheduling |
| [Security](security.md) | Sandboxing, network policy, approval gates and local-only routing |
| [Presets and templates](presets-and-templates.md) | Every bundled preset and stock template |
| [MCP profiler](mcp-profiler.md) | Split a large tool catalog into scoped profiles |
| [Manifest](manifest.md) | The squad manifest and plugin configuration |
| [CLI](cli.md) | The `openclaw clawsquads` commands |
| [Tools](tools.md) | Agent tools, gateway methods and HTTP routes |
| [Troubleshooting](troubleshooting.md) | Doctor checks and common fixes |
| [Contributing](contributing.md) | Development setup, checks and tests |
| [Benchmarks](benchmarks.md) | Measured results |

## Requirements

- OpenClaw 2026.12.15 or later
- Node.js 24.16 or later on 24.x, or 26.1 or later
- The `openshell` plugin for OpenShell squads and the `workboard` plugin for the native Workboard adapter

ClawSquads does not replace OpenClaw's agent runner, Workboard dispatcher or Lobster engine. It orchestrates who runs what, with which tools and boundaries, and gives operators one surface to approve, inspect and iterate.

License: MIT.
