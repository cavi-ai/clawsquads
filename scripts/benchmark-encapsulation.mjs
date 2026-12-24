#!/usr/bin/env node
// Reproducible encapsulation benchmark runner.
// Uses the compiled TypeScript engine (`dist/src/profiles/encapsulation-metrics.js`) and
// emits deterministic Markdown (or JSON with `--json`). Pass `--write` to update docs/benchmarks.md.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const ENGINE_PATH = path.join(ROOT, "dist", "src", "profiles", "encapsulation-metrics.js");

if (!fs.existsSync(ENGINE_PATH)) {
  console.error("Missing compiled benchmark engine. Run `pnpm build` first.");
  process.exit(1);
}

const { runEncapsulationBenchmark } = await import(ENGINE_PATH);
const report = runEncapsulationBenchmark();

const fmt = (n) => n.toLocaleString("en-US");
const fmtUsd = (n) => `$${n.toFixed(4)}`;

function renderFanoutTable(title, scenario) {
  const rows = scenario.architectures.map((a) => {
    const label = a.id === "encapsulated-3-tier" ? `**${a.label}**` : a.label;
    const saved = a.id === "monolith-350" ? "baseline" : `-${a.savingsVsMonolithPct.toFixed(1)}%`;
    return [
      label,
      fmt(a.peakAgentToolCount),
      `${fmt(a.peakAgentToolSchemaBytes)} B`,
      fmt(a.peakAgentStartupInputTokens),
      fmt(a.totalStartupInputTokens),
      fmt(a.totalRunInputTokens),
      fmtUsd(a.estUsdInput),
      saved,
    ];
  });
  return [
    `## ${title}`,
    "",
    `Total workload: **${scenario.agentCount * scenario.turnsPerAgent} turns** (${scenario.agentCount === 1 ? "1 agent" : `1 coordinator + ${scenario.agentCount - 1} ephemerals`} × ${scenario.turnsPerAgent} turns/agent in multi-agent runs; equivalent ${scenario.agentCount * scenario.turnsPerAgent} turns for the 1-agent monolith).`,
    "",
    "| Architecture | Peak tools / agent | Peak schema bytes | Peak startup tokens | Sum startup tokens | Total run input tokens | Est. input cost ($3/1M) | vs monolith |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ...rows.map((r) => `| ${r.join(" | ")} |`),
    "",
  ].join("\n");
}

function renderPerAgentTable(scenario) {
  const enc = scenario.architectures.find((a) => a.id === "encapsulated-3-tier");
  if (!enc) return "";
  const lines = [
    `### Per-agent breakdown (${scenario.agentCount}-agent encapsulated 3-tier)`,
    "",
    "| Role | Tier | Tools | Schema bytes | Schema tokens | Prompt bytes | Startup tokens | Run total tokens |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const agent of enc.agents) {
    lines.push(
      `| ${agent.role} | ${agent.tier} | ${fmt(agent.toolCount)} | ${fmt(agent.toolSchemaBytes)} B | ${fmt(agent.toolSchemaTokens)} | ${fmt(agent.promptOverheadBytes)} B | ${fmt(agent.startupInputTokens)} | ${fmt(agent.totalTokensForRun)} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

function renderMarkdown(r) {
  const fiveMono = r.fanouts.fiveAgent.architectures[0];
  const fiveUnb = r.fanouts.fiveAgent.architectures[1];
  const fiveEnc = r.fanouts.fiveAgent.architectures[2];
  return [
    "# Encapsulation Benchmarks",
    "",
    "Deterministic measurement of tool-schema bytes, startup prompt overhead, and multi-turn fanout input tokens comparing three architectures on the same generic 350-tool MCP catalog:",
    "",
    "1. **1-agent monolith**: loads all 350 MCP tool schemas plus core runtime tools on every turn.",
    "2. **Unbounded director + scoped ephemerals**: director omits `tools.allow` (inherits all 350 MCP tool schemas) while ephemerals receive profiled `<=20`-tool slices.",
    "3. **Encapsulated 3-tier ClawSquads**: director uses `DIRECTOR_ORCHESTRATOR_TOOLS` (plus auto-appended `MEMBER_GRANTED_TOOLS`, `dashboard`, and `lobster`) and delegates domain work to profiled `<=20`-tool ephemerals.",
    "",
    "## Reproduce",
    "",
    "```sh",
    "pnpm build",
    "node scripts/benchmark-encapsulation.mjs",
    "```",
    "",
    "Pass `--write` to regenerate this file or `--json` to inspect the raw structured report.",
    "",
    "## Methodology",
    "",
    `- **Catalog**: ${r.catalogName} (100% generic public tool schemas; zero private names or paths).`,
    `- **Clustering**: real \`clusterMcpTools(..., { maxPerProfile: 20 })\` output — **${r.profileCount} profiles**, max **${r.maxToolsPerProfile} tools/profile**, **${r.toolsDropped} tools dropped**.`,
    `- **Token formula**: \`${r.tokenFormula}\` applied to exact UTF-8 serialized JSON tool-schema bytes and system prompt text bytes.`,
    `- **History growth**: \`${fmt(r.turnHistoryBytes)} B\` per subsequent turn per agent (${r.turnsPerAgent} turns per agent).`,
    `- **Tool loadouts**: the encapsulated director has **${r.effectiveDirectorToolCount} effective tools** after provisioning. Each benchmark ephemeral includes \`read\`, \`write\`, \`edit\`, and \`MEMBER_GRANTED_TOOLS\` explicitly in its allowlist alongside its MCP slice.`,
    `- **Conservative slice selection**: fanout scenarios pick the *largest* profiled slices first so savings are not cherry-picked.`,
    `- **Pricing assumption**: illustrative $${r.usdPerMillionInputTokens.toFixed(2)} per 1M input tokens (no cache discounts applied).`,
    "",
    renderFanoutTable("3-Agent Multi-Turn Fanout", r.fanouts.threeAgent),
    renderFanoutTable("5-Agent Multi-Turn Fanout", r.fanouts.fiveAgent),
    renderPerAgentTable(r.fanouts.fiveAgent),
    "## Headline Takeaways",
    "",
    `- **5-agent run vs monolith**: **${fmt(fiveEnc.totalRunInputTokens)}** tokens vs **${fmt(fiveMono.totalRunInputTokens)}** tokens (**-${fiveEnc.savingsVsMonolithPct.toFixed(1)}%**, saving **${fmt(fiveEnc.savingsVsMonolithTokens)}** input tokens and **${fmtUsd(fiveMono.estUsdInput - fiveEnc.estUsdInput)}** per run).`,
    `- **Why narrowing directors matters**: an unbounded director still carries **${fmt(fiveUnb.peakAgentToolSchemaBytes)} B** (**${fmt(fiveUnb.peakAgentToolCount)} tools**) on every coordinator turn, driving **${fmt(fiveUnb.totalRunInputTokens)}** total tokens vs **${fmt(fiveEnc.totalRunInputTokens)}** once the director uses \`DIRECTOR_ORCHESTRATOR_TOOLS\`.`,
    `- **Zero dropped tools**: all **${r.mcpToolCount}** MCP tools remain reachable across **${r.profileCount}** scoped profiles.`,
    "",
  ].join("\n");
}

const args = process.argv.slice(2);
if (args.includes("--json")) {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} else {
  const md = renderMarkdown(report);
  if (args.includes("--write")) {
    const outPath = path.join(ROOT, "docs", "benchmarks.md");
    fs.writeFileSync(outPath, md, "utf8");
    console.log(`Wrote ${path.relative(ROOT, outPath)}`);
  } else {
    process.stdout.write(md);
  }
}
