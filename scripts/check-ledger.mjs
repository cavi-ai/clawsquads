import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { resolveStateDir } from "openclaw/plugin-sdk/state-paths";

const setting = "plugins.entries.clawsquads.config.ledgerPath";

function parseCliJson(output) {
  const filtered = String(output ?? "")
    .split(/\r?\n/)
    .filter((line) => !line.trimStart().startsWith("[plugins]"))
    .join("\n")
    .trim();
  try {
    return JSON.parse(filtered);
  } catch {
    // Pretty-printed containers start on their own line; scalars sit on the final line.
    const containerStart = filtered.search(/^(?:\{|\[)[ \t]*$/m);
    const start = containerStart >= 0 ? containerStart : filtered.lastIndexOf("\n") + 1;
    return JSON.parse(filtered.slice(start));
  }
}

function readLedgerPath(openclaw) {
  const result = spawnSync(openclaw, ["config", "get", setting, "--json"], { encoding: "utf8" });
  const failure = `Could not read OpenClaw setting ${setting}.`;
  let value;
  try {
    value = parseCliJson(result.stdout);
  } catch {
    throw new Error(failure);
  }
  const defaultPath = join(resolveStateDir(), "clawsquads", "ledger.sqlite");
  if (result.status === 0 && typeof value === "string") return value.trim() || defaultPath;

  const message = value?.error?.message;
  const unset = result.status === 1 && typeof message === "string" && (
    message.startsWith(`Config path is valid but unset: ${setting}.`) ||
    message.startsWith(`Unknown config path: ${setting}.`)
  );
  if (!unset) throw new Error(failure);
  return defaultPath;
}

function checkLedger(path) {
  if (path === ":memory:" || !statSync(path, { throwIfNoEntry: false })) return;
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
  try {
    const hasTable = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?");
    const requiredColumns = [
      ["agent_runs", "squad_id, profile_id, tool_calls"],
      ["workflow_approvals", "binding"],
      ["gate_prompts", "binding, approval, expires, attempts"],
      ["gate_prompt_requests", "binding, requested_at"],
      ["session_notices", "id, pending, created, delivery"],
    ];
    for (const [table, columns] of requiredColumns) {
      if (!hasTable.get(table)) continue;
      try {
        db.prepare(`SELECT ${columns} FROM ${table} LIMIT 0`);
      } catch (error) {
        throw new Error(`${table}: ${error.message}`, { cause: error });
      }
    }
  } finally {
    db.close();
  }
}

let ledgerPath;
try {
  ledgerPath = readLedgerPath(process.argv[2]);
  checkLedger(ledgerPath);
} catch (error) {
  const detail = ledgerPath
    ? `Cannot open ${ledgerPath} with the current ledger schema. ${error.message}. Preserve this file and configure a new path with ${setting} before installing.`
    : error.message;
  console.error(`REFUSED: ${detail}`);
  process.exitCode = 1;
}
