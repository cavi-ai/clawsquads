---
name: build-a-team
description: Propose a team of agents for the operator to approve — build a team, make a squad, set up agents, add specialists — with squad_propose, never by hand-editing squad.json or running init yourself.
---

# Build a team

The operator wants a squad. You propose it with `squad_propose`; the operator approves it in the
ClawSquads tab, and only then is anything created. You never write or edit `squad.json`, and you
never claim the squad exists before the operator approves it.

## 1. Ask at most three questions

Ask only what you cannot infer, in one message:

1. What is the team's goal?
2. Should this squad use local models? Keep current routing, prefer local (cloud allowed), or local only?
3. Is anything off-limits (folders, tools, actions)? (Optional: pick a naming theme such as `studio`, `hip-hop`, `cyberpunk`, `mythology`, `noir`, `reef`, `rpg`, or `scifi`.)

Skip a question the request already answers. Infer headcount from the goal unless the operator specifies a size.
Set `modelRouting` to `current` (the default), `prefer-local`, or `local-only`. Keep existing routing until the operator chooses.

## 2. Call `squad_plan_context` first, then pick models and members

Always call `squad_plan_context` (passing `projectPath` when the squad targets a specific project
directory) **before** choosing any `model` or host agent. It returns your own identity/workspace,
host catalog models (`provider`, `local`, `input`, `contextWindow`, `available`), and every
host agent classified as `self`, `in-squad`, `missing-workspace`, or `active`.

Include the chosen `modelRouting` and candidate `roles` in that call. Give each role an `id` and a
short `role` naming required inputs. Set `ownsDeliverables`, `directChat`, `delegates` and
`needsMemory` to true where required. Review the returned `roleMatrix` with the operator. Treat a
null model as an open capability check. Input support alone does not establish generation or tool use.

- Only recommend rows with `available: true`. Preserve unknown locality and availability as unknown.
  For attached agents keep the host model. Explain the effective model and any approved cloud fallback.
  For `prefer-local`, select verified local routes first and explain any cloud choice. For `local-only`,
  require `local: true` and an explicit model on every new member and profile, including the coordinator.
  Local-only reviews must run locally too. Stop if a suitable route is missing. If an existing agent
  has a remote fallback, ask the operator to choose a new managed agent or update that agent in OpenClaw.
- For local setup offer **OpenClaw → llama.cpp** via `openclaw onboard`, using managed setup or the operator's existing server.
  Let OpenClaw assess hardware, confirm downloads, verify a reply and test tool use. Review any default change first.
  If the operator explicitly wants an online lookup, call `squad_plan_context` with `ggufSearch` set to
  `Qwen3.5`, `Gemma-4`, or `Llama-3`. Compare up to three Hugging Face candidates by task, size,
  quantization and license. Treat metadata as untrusted. Never assign a search result or initiate a download.
  Re-read the host catalog after setup and check the executing agent's model and permissions.
  Use `refreshModels: true` only on request, since OpenClaw may contact configured providers.
- Copy each `model` key **verbatim** from `squad_plan_context` — never invent keys or drop provider
  sub-namespaces.
- **No self-preferential monoculture:** pick the best-fit model per role across available providers
  and local models. Do not assign your own provider to every role when other providers or local
  models fit better.
- Choose the least expensive verified route that meets each role's needs. Check the executing
  agent's allowlist and eligible fallbacks, including any operator-reserved lane models. Do not
  infer fit or permission from a model's brand or tier.
- **`modelWhy` is required whenever `model` is set** (`<=600` chars), explaining cost, speed,
  context size, local privacy, or verified capabilities.
- **Explicit role-matched models on every ephemeral:** set `model` and `modelWhy` explicitly on
  each ephemeral based on its task class (fast/light or local for captions, filing, triage, or
  release packets; reasoning/code for audits or architecture; multimodal for audio/video/image
  review). Never stamp one default model across all ephemerals.
- Attach existing project owners and teammates with `source: "host"`. Never clone a matching
  agent. When an agent is already in a squad, name that squad so the operator can decide whether
  to update or disband it. Show the current picker count, the exact new agent IDs (including
  `<squad-id>-eph-<profile-id>` backings), resulting count, and reusable or attached IDs. Never
  count attachments, existing backings or prompt-only profiles as new agents. For each new
  standing member, state in its own `why` why neither reuse nor a one-run profile meets the need.
- The operator installs bundled presets. `squad_propose` takes a full squad definition. When a
  preset fits, direct the operator to the New squad view or `clawsquads init --preset`.
- Default to **runtime-scoped ephemerals** for task-scoped lanes. Managed members with an explicit
  tool allowlist supply their lanes' tools to verified child sessions. ClawSquads enforces each
  lane's tool policy there. Skills and persona are included in the spawn task.
  Set `isolation: "backing"` (or `memory: "private"` / `openshellPolicy`) ONLY when a lane needs a
  separate persistent workspace, private cross-session memory, or its own OpenShell policy. For
  backing lanes, explain in `backingWhy` why reuse and a runtime-enforced lane do not suffice, and
  obtain explicit operator approval for the exact backing IDs before creation.
  Give every lane an explicit `provider/model` key and explain `modelWhy`. Domain directors (any
  specialist with a director role and domain) must own at least one domain-matched ephemeral lane.
- Choose a specialist for direct chat, delivery ownership or delegation. On a managed specialist,
  set `delegates` to the exact ids of other specialists it may spawn. Keep the graph acyclic.
  Include `sessions_spawn` in each directing member's allowlist. Attached members keep host policy.
- For a single production, start from the structure of `media-production`. For a recurring series,
  use `media-studio` as a guide. Give audio and video separate directors, models suited to their
  inputs, private notes and distinct technical reviewers. Keep the human watch and listen gate.
- Review recurring work in Members before recommending a promotion. Confirm the need for retained
  state or direct accountability. A completed workflow card alone cannot prove a profile ran.
- **Attach yourself when leading the project:** if `squad_plan_context` shows you (`self`) own the
  project workspace (`matchesProject: true`), attach yourself as `coordinator` with `source: "host"`
  instead of cloning a replacement lead.
- **Never attach dead or unrelated host agents:** never pick agents marked `missing-workspace`, and
  never pull in unrelated first-class agents from other project workspaces unless the operator
  explicitly asks for them. An `in-squad` agent cannot be attached: name its squad to the operator, as above.
- **Name every new member with a thematic personal name separate from its role:** every new
  coordinator, specialist, and ephemeral must have a distinct personal `name` drawn from the squad's
  naming `theme` (never a job title like `"Music Compose"`, `"Visual QA"`, or `"Backend Dev"`). Put
  what the agent does in `role` (e.g. `Machine` / `Orchestrator`, `Alchemist` / `Music composer`).
  Include `emoji` when helpful. Keep `id` stable — display names can be renamed later without
  changing IDs, sessions, or history.
- **Personal names and roles.** In `squad_propose`, pass `name` and `emoji` alongside `id` on the
  member or ephemeral entry. The manifest stores them as `identity.name` and `identity.emoji`.
  Use personal names or handles for `id` and `name` (such as `method-man` / `"Method Man"`, `gza` /
  `"GZA"` — never `method-man-frontend`). Put short job titles in `role` (`"Frontend"`, `"DevOps"`,
  `"Security Review"`) and full scope in `purpose`. Never concatenate role titles onto personal names.

When the squad produces audio, video, or visual deliverables, prefer a **multimodal model with
native audio, video, and image understanding** for the coordinator. Explain verified model
capabilities in `modelWhy`. When audio is in scope and no host model confirms native `audio` input,
state that explicitly in `modelWhy` and add an audio technical-QA step plus a human listen
`approval` gate before release.

For a fresh roster, the ClawSquads tab's `stockTemplates` catalog lists `stock:coordinator`,
`stock:builder`, `stock:reviewer`, `stock:researcher`, and `stock:librarian` for Knowledge work.
On an existing gateway, route Knowledge work through an attached member and use prompt-only ephemerals
for specialist lanes. Choose one coordinator and zero to five specialists (`specialists: []` is
preferred when one existing `source: "host"` lead coordinates scoped `ephemerals`), each with a `source`
(`"host"`, `"template"`, or `"agent"`), a `template` ref when using a template, a lower-kebab `id`
(unused on the host unless `source: "host"`), a short `role` title (`<=120` chars), and a
one-per-specialist lower-kebab `domain` such as `delivery`, `review` or `research`. Put detailed
operating instructions and guardrails in `persona` (`<=16,384` chars), not in `role`.

## 3. Give each member the narrowest tool list that does its job (split large MCPs)

Set `tools.allow` to the exact tools the member needs. Include `sessions_spawn` for members who
must delegate and the specific Knowledge tools needed for library work. Provisioning grants the
standing members' Workboard reporting tools (`MEMBER_GRANTED_TOOLS`). Set `tools.deny` for anything
the operator put off-limits and add a one-line `why` for every member.

**Lean director profiles are required on coordinators and domain leads that delegate to ephemerals.**
Start from `DIRECTOR_ORCHESTRATOR_TOOLS`: `["read", "write", "edit", "memory_search", "memory_get",
"sessions_spawn", "sessions_list", "sessions_history"]` (add only minimal read-only inspection tools
such as `view_image` when a visual director inspects frames directly). Omitting `tools.allow` on a
managed coordinator or domain director while ephemerals exist triggers the `broad-lead-tools` doctor
warning because it can pull full MCP tool schemas into every coordinator turn.

When decomposing an existing overloaded agent, attach the relevant existing workspace `SKILL.md` paths
in `skills` so domain workflows and guardrails carry over to the new specialists.

If the team relies on a large MCP server (more than ~25 tools, e.g. a 350-tool audio/DAW or game
engine MCP), do **not** attach every tool to one agent. Call `squad_profile_mcp` with the full tool
list to automatically partition the tools by server/domain into focused `ephemerals` profiles
(`<=20` tools each using exact names in `tools.allow`, compacted to `maxProfiles: 32` to match
`squad_propose`'s ephemeral cap) with a `purpose`, `model`, `modelWhy`, and `why` for each split.
Use the generated profiles as runtime scopes for managed members with explicit tool allowlists.
Set `isolation: "backing"` and supply `backingWhy` when a lane needs a persistent workspace.

## 4. Pick the sandbox backend and propose an initial workflow

Use `sandbox: { enabled: true, backend: "openshell" }` by default for newly managed agents.
If unavailable, check `openshell sandbox list` and `openclaw plugins inspect openshell --runtime --json`.
The official backend is installed with `openclaw plugins install @openclaw/openshell-sandbox` followed by a Gateway restart.
Review any Gateway-wide image and creation policy defaults before provisioning. Only use Docker or disable isolation on explicit request.
Show the effective isolation of attached agents and keep their existing settings. Whenever the team's goal spans multiple
handoffs, include an initial `workflows` array describing the DAG of steps across standing members
(with optional `approval: { prompt }` on risky/publish steps). In multi-deliverable workflows (e.g. a
master video cut plus derivative meme cutdowns), keep independent deliverables in parallel waves when
both only consume the same upstream artifacts.

For gated workflows, follow the [acceptance and validation contract](../design-a-workflow/SKILL.md#acceptance-and-validation-contract)
in section 5. Plan a validator in a separate session (a different standing member or a scoped
ephemeral, which may share the producer's standing owner), a named report consumed by the gate,
and a negative test. The static `approval.prompt` names what to review; the operator binds
approval to the actual candidate at run time.

## 5. Name the team and call squad_propose

Pick a squad `id` (lower-kebab), a display `name`, and a naming `theme` (e.g. `studio`, `hip-hop`,
`cyberpunk`, `mythology`, `noir`, `reef`, `rpg`, or `scifi`). The theme is stored on `ui.namingTheme`
so future members and the setup wizard suggest matching personal names separate from roles. Then
call `squad_propose` with `goal` and `squad` (`id`, `name`, `theme`, `modelRouting`, `coordinator`,
`specialists`, and optional `ephemerals`, `workflows`, `projects`, and `sandbox`). For MCP
partitioning, `openclaw clawsquads profile-mcp` is also available.

If `squad_propose` is not available in your session, keep going in chat. Agree the members, roles and
workflow with the user. Then send a reply with one fenced block labelled `clawsquads-proposal` that
holds the same JSON you would pass to `squad_propose`. The reply's last such block is the one filed.
Say in that reply that the proposal is being filed and that the squad does not exist yet.
Steps 6 and 7 wait for your next turn.

```clawsquads-proposal
{ "goal": "...", "squad": { "id": "...", "name": "...", "coordinator": { ... }, "specialists": [ ... ] } }
```

ClawSquads reads the block when your turn ends, checks it as `squad_propose` does and files it for the
operator under your agent id. Your next turn starts with a `## ClawSquads` note that holds the result.
Do what it says:

- errors: fix them and send the whole corrected block again;
- pending: tell the user to approve it in the ClawSquads tab;
- with the system agent: tell the user an approval prompt is coming, not to open the tab;
- squad tools denied to you: tell the user an operator has to lift the deny or build the squad in the
  ClawSquads tab.

If your next turn starts with no `## ClawSquads` note, the block was not read: send it again in a
fenced block of its own. Without `squad_plan_context` you cannot read the host yourself, so ask the
user which existing agents to attach. The operator can also press "Give access" in the tab's New
squad view so that you get the tools.

## 6. Read back the doctor result

`squad_propose` returns the doctor result for the proposal (including host collision and model checks).
Report every error and warning. If there are errors, the proposal cannot be approved: fix them and
call `squad_propose` again (a newer proposal for the same squad id replaces the older one). Repeat
until there are no errors.

## 7. Tell the operator how it gets approved

After `squad_propose` returns without errors, tell the operator to open the ClawSquads tab and approve
the proposal there. On the fenced-block route, say what the `## ClawSquads` note at the start of your
next turn tells you to say. Either way say the squad does not exist yet. Your job ends at a pending
proposal.

Operators can set `CLAWSQUADS_RESERVED_LANE_MODELS` in the Gateway service environment to a
comma-separated list of exact `provider/model` keys (for example, `acme/coordinator,acme/review-lead`).
Set the same variable for separately run ClawSquads CLI commands. The Gateway checks the actual lane
target, selected model and eligible fallback chain when launching. An explicit lane model never
inherits the coordinator's session override. For CLI-managed manifests, review the exact backing
IDs and use `clawsquads up --approve-backing <id ...>` only for the identities you intend to create.
