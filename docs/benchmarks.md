# Encapsulation Benchmarks

Deterministic measurement of tool-schema bytes, startup prompt overhead, and multi-turn fanout input tokens comparing three architectures on the same generic 350-tool MCP catalog:

1. **1-agent monolith**: loads all 350 MCP tool schemas plus core runtime tools on every turn.
2. **Unbounded director + scoped ephemerals**: director omits `tools.allow` (inherits all 350 MCP tool schemas) while ephemerals receive profiled `<=20`-tool slices.
3. **Encapsulated 3-tier ClawSquads**: director uses `DIRECTOR_ORCHESTRATOR_TOOLS` (plus auto-appended `MEMBER_GRANTED_TOOLS`, `dashboard`, and `lobster`) and delegates domain work to profiled `<=20`-tool ephemerals.

## Reproduce

```sh
pnpm build
node scripts/benchmark-encapsulation.mjs
```

Pass `--write` to regenerate this file or `--json` to inspect the raw structured report.

## Methodology

- **Catalog**: Generic 350-tool MCP catalog (10 domains x 35 operations) (100% generic public tool schemas; zero private names or paths).
- **Clustering**: real `clusterMcpTools(..., { maxPerProfile: 20 })` output — **30 profiles**, max **20 tools/profile**, **0 tools dropped**.
- **Token formula**: `Math.ceil(utf8Bytes / 4)` applied to exact UTF-8 serialized JSON tool-schema bytes and system prompt text bytes.
- **History growth**: `1,600 B` per subsequent turn per agent (6 turns per agent).
- **Tool loadouts**: the encapsulated director has **27 effective tools** after provisioning. Each benchmark ephemeral includes `read`, `write`, `edit`, and `MEMBER_GRANTED_TOOLS` explicitly in its allowlist alongside its MCP slice.
- **Conservative slice selection**: fanout scenarios pick the *largest* profiled slices first so savings are not cherry-picked.
- **Pricing assumption**: illustrative $3.00 per 1M input tokens (no cache discounts applied).

## 3-Agent Multi-Turn Fanout

Total workload: **18 turns** (1 coordinator + 2 ephemerals × 6 turns/agent in multi-agent runs; equivalent 18 turns for the 1-agent monolith).

| Architecture | Peak tools / agent | Peak schema bytes | Peak startup tokens | Sum startup tokens | Total run input tokens | Est. input cost ($3/1M) | vs monolith |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1-agent monolith (all 350 MCP tools) | 377 | 294,178 B | 73,627 | 73,627 | 1,386,486 | $4.1595 | baseline |
| Unbounded director + scoped ephemerals | 377 | 294,178 B | 73,642 | 87,540 | 543,240 | $1.6297 | -60.8% |
| **Encapsulated 3-tier ClawSquads** | 40 | 27,727 B | 6,994 | 17,889 | 125,334 | $0.3760 | -91.0% |

## 5-Agent Multi-Turn Fanout

Total workload: **30 turns** (1 coordinator + 4 ephemerals × 6 turns/agent in multi-agent runs; equivalent 30 turns for the 1-agent monolith).

| Architecture | Peak tools / agent | Peak schema bytes | Peak startup tokens | Sum startup tokens | Total run input tokens | Est. input cost ($3/1M) | vs monolith |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1-agent monolith (all 350 MCP tools) | 377 | 294,178 B | 73,627 | 73,627 | 2,382,810 | $7.1484 | baseline |
| Unbounded director + scoped ephemerals | 377 | 294,178 B | 73,642 | 101,378 | 638,268 | $1.9148 | -73.2% |
| **Encapsulated 3-tier ClawSquads** | 40 | 27,727 B | 6,994 | 31,727 | 220,362 | $0.6611 | -90.8% |

### Per-agent breakdown (5-agent encapsulated 3-tier)

| Role | Tier | Tools | Schema bytes | Schema tokens | Prompt bytes | Startup tokens | Run total tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| lean-director | coordinator | 27 | 15,573 B | 3,894 | 387 B | 3,991 | 29,946 |
| ephemeral-1 | ephemeral | 40 | 27,727 B | 6,932 | 246 B | 6,994 | 47,964 |
| ephemeral-2 | ephemeral | 40 | 27,367 B | 6,842 | 246 B | 6,904 | 47,424 |
| ephemeral-3 | ephemeral | 40 | 27,447 B | 6,862 | 246 B | 6,924 | 47,544 |
| ephemeral-4 | ephemeral | 40 | 27,407 B | 6,852 | 246 B | 6,914 | 47,484 |

## Headline Takeaways

- **5-agent run vs monolith**: **220,362** tokens vs **2,382,810** tokens (**-90.8%**, saving **2,162,448** input tokens and **$6.4873** per run).
- **Why narrowing directors matters**: an unbounded director still carries **294,178 B** (**377 tools**) on every coordinator turn, driving **638,268** total tokens vs **220,362** once the director uses `DIRECTOR_ORCHESTRATOR_TOOLS`.
- **Zero dropped tools**: all **350** MCP tools remain reachable across **30** scoped profiles.
