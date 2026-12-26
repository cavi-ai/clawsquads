# ClawSquads

**Many claws make light work.**

![ClawSquads in lobster-claw lettering beside four crab mechanics lighting a lighthouse beacon.](.github/assets/clawsquads-lighthouse-light-work.png)

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Give your OpenClaw agent a job that needs more than one pair of hands. ClawSquads drafts a team with roles, models, and tools for you to review. Once you approve the plan, watch the work move from agent to agent on a live board and decide when it can move past an approval gate.

[Try Guarded Delivery](#try-guarded-delivery) · [Choose a preset](#choose-a-preset) · [Read the docs](docs/index.md) · [Changelog](CHANGELOG.md)

## A release handoff, from brief to approval

With the **Guarded Delivery** preset, a researcher pulls in source material from GitHub, a builder can reach npm, and a reviewer examines the patch inside a sandbox with no network access. Each step gets the files it needs from the previous one. The planner prepares the release handoff when you approve it.

![Squad home with the crew, task entry box and a workflow proposal.](.github/assets/clawsquads-tab.jpg)

| Built-in 350-tool sample | One agent, full catalog | ClawSquads profiles |
| --- | ---: | ---: |
| Tools in each prompt | 350 | **20 at most** |
| Tool tokens per turn | 63,000 | **3,600** |
| Profiles | 1 | 30 |
| Tools dropped | 0 | **0** |

**94.3% fewer tool tokens per turn**, with every tool still reachable. Estimates use
180 tokens per tool schema. In **Members → Profile MCP tools**, you can inspect
enabled Gateway MCP servers that have a stdio command or a nonempty
`toolFilter.include` list. For other servers, paste a `tools/list` response under
**Paste custom tool list (JSON or text)**. You can also load the built-in
350-tool sample there or profile a saved catalog with
`openclaw clawsquads profile-mcp --file tools.json`.

### Multi-turn encapsulation benchmarks (350-tool catalog)

Measured deterministically from serialized UTF-8 JSON tool schemas (`Math.ceil(bytes / 4)`),
including coordinator provisioning grants (`MEMBER_GRANTED_TOOLS`, `dashboard`, and `lobster`)
on a generic 350-tool MCP catalog clustered into 30 scoped profiles (0 dropped tools):

| Workload | 1-agent monolith | Unbounded director | Encapsulated 3-tier ClawSquads | Reduction vs monolith |
| --- | ---: | ---: | ---: | ---: |
| 3-agent fanout (18 turns) | 1,386,486 tokens | 543,240 tokens | **125,334 tokens** | **-91.0%** |
| 5-agent fanout (30 turns) | 2,382,810 tokens | 638,268 tokens | **220,362 tokens** | **-90.8%** |
| Peak schema bytes / agent | 294,178 B (377 tools) | 294,178 B (377 tools) | **27,727 B (40 tools)** | **-90.6%** |

Reproduce: `pnpm build && node scripts/benchmark-encapsulation.mjs`. Full methodology and
per-agent breakdowns: [docs/benchmarks.md](docs/benchmarks.md).

## Why a squad beats one big agent

- **The plan comes first.** Your agent proposes members, roles, tools and the reason
  for each model. You edit and approve it in the tab; nothing is provisioned before that.
- **Least privilege by default.** New managed members use NVIDIA OpenShell session
  sandboxes with network access denied at creation. In Guarded Delivery the researcher
  reaches GitHub, the builder reaches npm and the reviewer has no network access.
- **Every chat already knows the team.** Each member's sessions start with the squad
  brief: teammates, workflows and who handles what.
- **Humans approve what matters.** Open **Workflows → Workflow DAG** to follow dependencies.
  Approval gates hold downstream steps until you sign off.
- **Cost you can see and cap.** The ledger records tokens, time and local or cloud
  routing for every finished card. Token budgets pause new work at the limit. Rerun the
  same brief and compare it step by step.
- **Squads get better.** Grade a run, review and apply the suggested workflow change,
  and undo the latest recorded change to a skill or manifest.
- **Local first.** Prefer local models or require local-only. A step without a
  verified local route does not run.
- **Keep the agents you have.** `adopt` turns an existing lead and teammates into a
  squad and keeps their identity, workspace and tools.
- **Model Advisor.** Ranks models from your Gateway catalog for each tier and routing
  mode (`local-only`, `prefer-local`, or `current`), catching homogeneous defaults
  and suggesting diverse alternatives before you approve.
- **Native Swarm & ACP lead sync.** Export any workflow as a `swarm-plan-v1` bundle
  and fold the board back with `openclaw clawsquads swarm export|sync|status` (or
  `squad_swarm_export` / `squad_swarm_sync`). Inspect outcome threads, worker states,
  and the **Screenshot timeline** under **Workflows → Swarm Runs**.
- **ClawClip to your squad library.** The included MV3 browser extension (`clawclip/`)
  sends the active page, selection, and media straight to a squad such as
  **Team Librarian** for sanitization, dedupe, and human-approved routing.

## See it work

![Workflow DAG, Members matrix, holographic collector card, and live MCP tool profiler.](.github/assets/clawsquads-screens.jpg)

[Watch the 30-second product walkthrough](.github/assets/clawsquads-demo.mp4)

**Board → Kanban** shows cards, while **Board → Journey** maps the run as a road.
**Workflows → Workflow DAG** shows the steps and their runners. **Results → Overview**
summarizes time and token use, and **Results → Run Records** shows individual runs.

## Start with one sentence

Requires OpenClaw 2026.12.15 or later, an up-to-date Node.js release supported by
your OpenClaw version, and the `openshell` and `workboard` plugins on the Gateway.
Install from this checkout:

```sh
pnpm sync:local
```

OpenClaw runs the agents and dispatches their work through Workboard. ClawSquads supplies the team, the workflow, and the controls to inspect each handoff. New managed members use per-session OpenShell sandboxes that start with network access denied. The Board shows progress and approval holds. Results shows completed steps, elapsed time, and token use by member and model.

## Try Guarded Delivery

Use **OpenClaw 2026.12.15 or later**, a Node.js version supported by your OpenClaw release, pnpm, and a working model route. Set up [OpenShell and Workboard on your Gateway](docs/security.md).

From the ClawSquads source checkout, install the plugin and review the preset before provisioning its members.

```sh
pnpm install --frozen-lockfile
pnpm sync:local
openclaw clawsquads init --id delivery --preset guarded-crew
openclaw clawsquads plan --squad delivery
openclaw clawsquads up --squad delivery
```

In the OpenClaw Control UI, open **ClawSquads → Guarded Delivery → Workflows → Workflow DAG** and select **Ship change**. Choose **Edit workflow** and add the repository URL and requested change to the research step’s notes. Save and select **Start workflow**. Check the patch, test results, and review under **Board → Kanban**, then approve the release handoff to let the final step run.

For a custom team, ask your agent, “Set up a ClawSquad to write and review our next release announcement.” Review the proposed members and their access in the ClawSquads tab. To bring an existing team, see [adopt and the CLI reference](docs/cli.md).

## Give each member the tools it needs

A large MCP catalog can crowd the prompt before an agent starts work. The profiler groups tools by job and creates scoped profiles that the team can call on demand, keeping all 350 bundled sample tools reachable across 30 profiles with at most 20 schemas per prompt (see the tables above and [docs/benchmarks.md](docs/benchmarks.md)). Open **Members → Profile MCP tools** to inspect supported Gateway servers, paste a tool list, or try the built-in 350-tool sample. To profile a saved catalog, run `openclaw clawsquads profile-mcp --file tools.json`.

## Choose a preset

| Preset | Use it to |
| --- | --- |
| `starter-squad` (default) | Plan, build, and review a small task |
| `guarded-crew` | Research, build, review, and prepare an approved release handoff with Guarded Delivery |
| `engineering-studio` | Build a change or audit a repository |
| `knowledge-lab` | Turn source material into a brief |
| `librarian` | Route incoming clippings to domain leads, promote verified candidates, and maintain libraries |
| `marketing-growth` | Take a campaign from strategy through launch preparation |
| `media-production` (advanced) | Coordinate generation, editing, and release preparation with configured media tools and access to assets across sessions |
| `media-studio` | Plan and review an episode |

See the [documentation](docs/index.md) for local-only routing, workflow editing, network policy, the team library, and run reports. Use the [team](skills/build-a-team/SKILL.md), [workflow](skills/design-a-workflow/SKILL.md), and [library](skills/squad-library/SKILL.md) skills to extend a squad.

## Develop

```sh
pnpm build
pnpm typecheck
pnpm test
pnpm test:setup-runtime
```

See [Setup and runtime checks](docs/setup-runtime.md) for fixture coverage.
