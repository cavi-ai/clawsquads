---
title: Concepts
description: Squads, tiers, templates, presets, the squad brief, Workboard, the ledger and the team library.
order: 3
---

# Concepts

## Squad

A squad is a team of OpenClaw agents described by one manifest (`squad.json`). It has a shared folder, a private workspace for each member, workflows, and a version. See [Manifest](manifest.md).

## Three tiers

| Tier | Gets | Does not get |
| --- | --- | --- |
| **Coordinator** | Private workspace, agent entry, identity, memory | — |
| **Specialists** | The same, plus a domain they own | — |
| **Ephemerals** | On-demand sessions with a model, tool policy and optional private notes | Standing Workboard ownership |

Standing members are OpenClaw agents with their own workspaces. Attached agents (`source: "host"`) keep their host settings. Runtime-scoped ephemerals get a tool policy for their child session. Use a backing agent when a profile needs a persistent workspace, private memory or its own OpenShell policy. See [Ephemerals](manifest.md#ephemerals).

### Choosing a role

| Work | Start with | Reconsider when |
| --- | --- | --- |
| One bounded task | Ephemeral | Setup repeats or decisions are lost between runs |
| Private continuity for one lead | Ephemeral with an `owner`, `memory: "private"` and explicit tools | Delivery or delegation becomes part of the job |
| Own cards, receive chat or direct other agents | Specialist | Review assignments, tool grants and model use in **Members** |

**Members → Staffing & Health** highlights profiles that warrant review. A review is suggested after 3 completed workflow sessions on 2 days in the past 30 days. Promoting to a specialist requires 6 sessions on 3 days across at least 2 workflows and 2 runners; for a single-owner private profile, 8 sessions on 4 days across at least 2 workflows. Promotion always requires your decision.

### Private profiles

A private profile needs `memory_search`, `memory_get` and `write` in `tools.allow`. It runs through `sessions_spawn` in the owner's local backing workspace. OpenShell requires mirror mode, and private search rejects extra memory roots. Changing the owner requires a new profile id. Turning memory off stops search and leaves files intact.

## Runtimes

| Runtime | Where work happens | How members exchange results |
| --- | --- | --- |
| OpenShell (`--backend openshell`) | One sandbox per session | Declared attachments and artifact references |
| Docker (`--backend docker`) | One sandbox per session | A writable team bind at `sharedMount`, when the host allows it |
| Off (`--backend off`, default without an isolation setting) | Host workspace | Host files with the operator's permissions |
| Attached agent | Existing Gateway settings | Check the member matrix for the actual backend and mount |

See [Security](security.md) for the sandbox model.

## Templates

A template is a versioned package (`CLAW.md` plus assets) that defines an agent's identity, description, prompts and tool grants. Reference one on a member with `"source": "template", "template": "stock:<name>"`. Five stock templates ship with the plugin; see [Presets and templates](presets-and-templates.md).

## Presets

A preset is a ready-made squad definition: members, ephemerals and workflows. `init --preset <name>` builds a squad from it. Pass `--coordinator <agent-id>` to let an agent the host already has lead the preset's squad, keeping its identity, workspace and tools.

## The squad brief

Every session of a standing member starts with its squad in the system prompt, so a new chat works with the squad without being told to.

- The coordinator's block lists each teammate with its role and domain, each workflow with its goal and runner, and each on-demand profile with its purpose, under the tool that hands work to it. It is at most 2,400 characters; a specialist's block is at most 900.
- A profile's model, tools, skills and policy stay out of the prompt. The coordinator spawns with the label `eph:<id>` and the plugin writes the profile's settings into the spawn.
- The lines come from the squad brief (`schemaVersion: 1`), built from the manifest: the squad and its version, the member it is for, the other members, the profiles, each workflow's steps in dependency order, and a routing table of which work goes to which member, workflow or profile.

`squad_roster` returns the brief with every workflow step. `openclaw clawsquads brief --squad <id>` prints it; add `--member <id>` for one member's view and `--json` for machine output.

The host adds a plugin's lines to prompts unless `plugins.entries.clawsquads.hooks.allowPromptModification` is `false`. The doctor reports that setting.

## Workboard

Workboard dispatches cards assigned to standing members. Cards carry proof, comments and attachments. Open **Board → Kanban** for cards and **Workflows → Workflow DAG** for step dependencies. ClawSquads can use the OpenClaw Workboard plugin or its [internal board](manifest.md#top-level). See [Workflows](workflows.md) for execution engines.

## Ledger and results

Every finished Workboard card is recorded in a local SQLite ledger tagged with a skill-state stamp. Open **Results → Overview** for completion rates, token use, typical duration and local-versus-cloud routing. Open **Results → Run Records** for individual runs, or use `openclaw clawsquads ledger report --squad <id>` from the terminal.

## Team library

**Library** opens on an interactive map of squad facts, shared files and an optional `memory-wiki` vault slice. Select an item to open its reader. Select **Map** again for the searchable list, or use **Forget fact** in a squad memory fact's reader to remove it.

- **Squad memory** is durable Markdown bullets under `<privateRoot>/.memory`, in `squad`, `domain` and `member` scopes, with a disposable SQLite/FTS5 index that rebuilds on the next recall. Tools: `squad_memory_store`, `squad_memory_recall`, `squad_memory_forget`.
- **ClawClip** is an unpacked Chrome extension (`clawclip/`) that sends the active page, selection, tags and media to the Gateway. The plugin saves a Markdown note with its media under `<sharedDir>/clips/` and assigns an `Ingest clip:` card to the librarian, or to the coordinator when there is none.
- **Stock librarian** (`stock:librarian`) is a template preconfigured with knowledge tools to deduplicate clips, promote verified facts and correct records with citations.

## Voice

Standing members can store a provider-agnostic `voice` (`voiceId`, and optionally `provider`, `label`, `modelId`, `auto`). From a member's drawer, open **Voice settings** to preview, apply or restore the native OpenClaw text-to-speech settings. Recover offline with `openclaw clawsquads voice recover --member <id>`.

## Skill workshop

On a finished card, select **Save as skill for &lt;member&gt;** to use Skill Workshop, or **Save as project skill** when the card is linked to a project. Grade a completed run in **Workflows → Workflow DAG**. In **Workflows → Workshop**, review pending proposals and skill changes. **Squad settings** shows the squad version and the history of manifest changes, with **Restore** and **Undo the last change**.
