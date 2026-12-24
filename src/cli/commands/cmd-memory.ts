// Operator CLI commands for inspecting pluggable memory adapters (default: OpenClaw Knowledge).
import { DEFAULT_MEMORY_ADAPTER_ID, defaultMemoryAdapterRegistry } from "../../memory/adapters/index.js";
import type { CliCommand, CliContext } from "../helpers.js";

export function registerMemoryCommands(command: CliCommand, ctx: CliContext): void {
  const { api, writeJson } = ctx;
  const memoryCommand = command
    .command("memory")
    .description("Inspect pluggable squad memory adapters (default: knowledge)");

  memoryCommand
    .command("adapters")
    .description("List registered memory adapters and their canonical OpenClaw capabilities")
    .option("--json", "Print JSON", false)
    .action((opts: { json?: boolean }) => {
      const adapters = defaultMemoryAdapterRegistry.list();
      if (opts.json) {
        writeJson({ ok: true, defaultAdapter: DEFAULT_MEMORY_ADAPTER_ID, adapters });
        return;
      }
      for (const adapter of adapters) {
        const badge = adapter.isDefault ? " [default]" : "";
        const caps = [
          adapter.capabilities.knowledgeVault ? "knowledge-vault" : "",
          adapter.capabilities.canonicalCorpus ? "openclaw-canonical" : "",
          adapter.capabilities.scoped ? "scoped" : "",
          adapter.capabilities.fts ? "fts5" : "",
          adapter.capabilities.writable ? "writable" : "read-only",
        ].filter(Boolean).join(", ");
        api.logger.info(`${adapter.id}${badge} (${adapter.label}) — ${caps}`);
      }
    });
}
