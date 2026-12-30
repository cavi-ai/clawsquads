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
- **Tool loadouts**: the encapsulated director has **29 effective tools** after provisioning. Each benchmark ephemeral includes `read`, `write`, `edit`, and `MEMBER_GRANTED_TOOLS` explicitly in its allowlist alongside its MCP slice.
- **Conservative slice selection**: fanout scenarios pick the *largest* profiled slices first so savings are not cherry-picked.
- **Pricing assumption**: illustrative $3.00 per 1M input tokens (no cache discounts applied).

## 3-Agent Multi-Turn Fanout

Total workload: **18 turns** (1 coordinator + 2 ephemerals × 6 turns/agent in multi-agent runs; equivalent 18 turns for the 1-agent monolith).

| Architecture | Peak tools / agent | Peak schema bytes | Peak startup tokens | Sum startup tokens | Total run input tokens | Est. input cost ($3/1M) | vs monolith |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1-agent monolith (all 350 MCP tools) | 379 | 295,332 B | 73,915 | 73,915 | 1,391,670 | $4.1750 | baseline |
| Unbounded director + scoped ephemerals | 379 | 295,332 B | 73,930 | 88,120 | 546,720 | $1.6402 | -60.7% |
| **Encapsulated 3-tier ClawSquads** | 41 | 28,311 B | 7,140 | 18,469 | 128,814 | $0.3864 | -90.7% |

## 5-Agent Multi-Turn Fanout

Total workload: **30 turns** (1 coordinator + 4 ephemerals × 6 turns/agent in multi-agent runs; equivalent 30 turns for the 1-agent monolith).

| Architecture | Peak tools / agent | Peak schema bytes | Peak startup tokens | Sum startup tokens | Total run input tokens | Est. input cost ($3/1M) | vs monolith |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1-agent monolith (all 350 MCP tools) | 379 | 295,332 B | 73,915 | 73,915 | 2,391,450 | $7.1744 | baseline |
| Unbounded director + scoped ephemerals | 379 | 295,332 B | 73,930 | 102,250 | 643,500 | $1.9305 | -73.1% |
| **Encapsulated 3-tier ClawSquads** | 41 | 28,311 B | 7,140 | 32,599 | 225,594 | $0.6768 | -90.6% |

### Per-agent breakdown (5-agent encapsulated 3-tier)

| Role | Tier | Tools | Schema bytes | Schema tokens | Prompt bytes | Startup tokens | Run total tokens |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| lean-director | coordinator | 29 | 16,727 B | 4,182 | 387 B | 4,279 | 31,674 |
| ephemeral-1 | ephemeral | 41 | 28,311 B | 7,078 | 246 B | 7,140 | 48,840 |
| ephemeral-2 | ephemeral | 41 | 27,951 B | 6,988 | 246 B | 7,050 | 48,300 |
| ephemeral-3 | ephemeral | 41 | 28,031 B | 7,008 | 246 B | 7,070 | 48,420 |
| ephemeral-4 | ephemeral | 41 | 27,991 B | 6,998 | 246 B | 7,060 | 48,360 |

## Headline Takeaways

- **5-agent run vs monolith**: **225,594** tokens vs **2,391,450** tokens (**-90.6%**, saving **2,165,856** input tokens and **$6.4976** per run).
- **Why narrowing directors matters**: an unbounded director still carries **295,332 B** (**379 tools**) on every coordinator turn, driving **643,500** total tokens vs **225,594** once the director uses `DIRECTOR_ORCHESTRATOR_TOOLS`.
- **Zero dropped tools**: all **350** MCP tools remain reachable across **30** scoped profiles.
