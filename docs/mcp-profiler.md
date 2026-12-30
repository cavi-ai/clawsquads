---
title: MCP profiler
description: Split a large MCP tool catalog into small, domain-scoped ephemeral profiles, and measure what that saves.
order: 70
---

# MCP profiler

A large MCP server can expose hundreds of tools. Every tool schema an agent can see is paid for on every turn. The profiler deterministically partitions a tool catalog into domain-grouped [ephemeral profiles](concepts.md), each with a tool allowlist of at most `maxPerProfile` tools, so a coordinator stays lean and delegates domain work to a scoped profile.

Guarantees:

- **No tools dropped.** Every distinct input tool lands in exactly one profile.
- **Deterministic.** The same catalog and options produce the same profiles.
- **Bounded.** Each profile has at most `maxPerProfile` tools.

## Input

The profiler accepts an MCP `tools/list` JSON payload, a JSON array of strings or objects, or newline/comma-separated tool names. Names are trimmed and de-duplicated, and must match `[a-zA-Z0-9_.:/-]` up to 120 characters.

## Options

| Option | Default | Constraint |
| --- | --- | --- |
| `maxPerProfile` | `20` | integer, 1–100 |
| `maxProfiles` | `32` | positive integer; the call fails if the catalog needs more profiles than allowed |
| `prefix` | none | prepended to generated profile ids |
| `model` | none | model key applied to every generated profile |
| `modelWhy` | none | rationale recorded with the model choice |

Profiles are grouped by server and by the domain word in each tool name (leading verbs such as `get`, `list` or `create` are ignored); small sibling domains are packed together and oversized ones are split. Each profile gets an id, a `purpose`, and `tools.allow` set to its tools.

## Savings estimate

The report estimates prompt tokens per turn at 180 tokens per tool schema:

| Field | Meaning |
| --- | --- |
| `totalTools` | Distinct tools in the catalog |
| `profileCount` | Profiles generated |
| `maxToolsPerProfile` | Largest profile |
| `baselineTokensPerTurn` | `totalTools × 180` |
| `peakProfileTokensPerTurn` | `maxToolsPerProfile × 180` |
| `estimatedTokensSavedPerTurn` | Baseline minus peak profile |
| `reductionPct` | Saved as a percentage of baseline |

This is an estimate from tool counts, not a measurement of your provider's tokenizer.

## Use it

**CLI**

```sh
openclaw clawsquads profile-mcp --file tools.json
openclaw clawsquads profile-mcp --file tools.json --max-per-profile 15 --prefix audio --json
openclaw clawsquads profile-mcp --file tools.json --squad <squad-id> --write
```

| Flag | Purpose |
| --- | --- |
| `--file <path>` | Required. Catalog file |
| `--max-per-profile <n>` | Tools per profile (default 20) |
| `--max-profiles <n>` | Profile cap (default 32) |
| `--prefix <str>` | Profile id prefix |
| `--model <id>`, `--model-why <text>` | Model and rationale for every profile |
| `--squad <id>` or `--manifest <path>` | Target manifest (with `--write`) |
| `--write` | Merge the profiles into the manifest's `ephemerals`. Existing ids are updated; the result is validated before saving |
| `--json` | Print JSON |

Without `--write` the command only prints the plan.

**Agent tool.** `squad_profile_mcp` takes `tools` (array of names) and the optional `maxPerProfile`, `maxProfiles`, `prefix`, `model` and `modelWhy`, and returns profiles ready to pass to `squad_propose`. See [Tools](tools.md).

**Control UI.** Open **Members → Profile MCP tools** (or `/add=mcp` in the Add wizard), paste a catalog, review the KPI summary and per-profile tool checklists, and append the selected profiles to the manifest.

## Portable profiles

Share profile definitions between squads and other tools:

```sh
openclaw clawsquads profile export --squad <squad-id> --out profiles.json
openclaw clawsquads profile import --file profiles.json --squad <squad-id> --write
```

`export --format` accepts `clawsquads` (default), `capability-v1`, `agent-sessions`, or `cavi-producer`. `--out` takes a `.json` file or a directory for one file per profile. Import accepts those formats or `auto`, and can read one file with `--file` or process a directory of JSON files with `--dir`. Use `--profile-id` to select from a bundle and `--tier ephemeral|specialist` to choose the destination tier. See [CLI](cli.md#profile) for the reset flags and how to save with `--write`.

## Benchmarks

[Encapsulation benchmarks](benchmarks.md) compare a single agent, an unbounded director with scoped ephemerals, and an encapsulated three-tier squad on the same generic 350-tool catalog. The figures are deterministic and reproducible:

```sh
pnpm build
node scripts/benchmark-encapsulation.mjs
```

Pass `--write` to regenerate `docs/benchmarks.md` or `--json` for the raw report.
