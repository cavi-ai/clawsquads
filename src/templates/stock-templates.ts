// `stock:<id>` Template refs name one of the plugin's own Template packages under templates/.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { resolvePackageDir } from "../package-dir.js";
import { fail, type Failure } from "../values.js";

export type StockTemplate = {
  ref: string;
  id: string;
  name: string;
  emoji: string;
  role: string;
  description: string;
  tools: string[];
};

const STOCK_REF_PREFIX = "stock:";

export function isStockRef(template: string): boolean {
  return template.startsWith(STOCK_REF_PREFIX);
}

/** <packageRoot>/templates, the folder of Template packages the plugin ships. */
export function resolveStockTemplatesDir(startDir?: string): string {
  return resolvePackageDir("templates", startDir);
}

function readStockTemplate(dir: string, id: string): StockTemplate | undefined {
  try {
    const pkg = JSON.parse(readFileSync(path.join(dir, id, "package.json"), "utf8")) as { openclaw?: { template?: unknown } };
    const entry = typeof pkg.openclaw?.template === "string" ? pkg.openclaw.template : "CLAW.md";
    const match = /^---\n([\s\S]*?)\n---\n/.exec(readFileSync(path.join(dir, id, entry), "utf8"));
    if (!match) return undefined;
    const agent = (JSON.parse(match[1]!) as { agent?: Record<string, unknown> }).agent ?? {};
    const identity = (agent.identity ?? {}) as { name?: unknown; emoji?: unknown };
    const tools = (agent.tools ?? {}) as { allow?: unknown };
    const text = (value: unknown) => (typeof value === "string" ? value : "");
    return {
      ref: `${STOCK_REF_PREFIX}${id}`,
      id,
      name: text(agent.name) || text(identity.name) || id,
      emoji: text(identity.emoji),
      role: id,
      description: text(agent.description),
      tools: Array.isArray(tools.allow) ? tools.allow.filter((tool): tool is string => typeof tool === "string") : [],
    };
  } catch {
    // A stock template that does not read or parse is left out.
    return undefined;
  }
}

export function listStockTemplates(dir: string = resolveStockTemplatesDir()): StockTemplate[] {
  const ids = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  return ids.flatMap((id) => {
    const template = readStockTemplate(dir, id);
    return template ? [template] : [];
  });
}

export function listStockTemplateIds(dir: string = resolveStockTemplatesDir()): string[] {
  return listStockTemplates(dir).map((template) => template.id);
}

export type StockTemplateResolution = { ok: true; dir: string } | Failure;

export function resolveStockTemplate(ref: string, dir: string = resolveStockTemplatesDir()): StockTemplateResolution {
  const id = ref.startsWith(STOCK_REF_PREFIX) ? ref.slice(STOCK_REF_PREFIX.length) : "";
  const ids = listStockTemplateIds(dir);
  if (!id || !ids.includes(id)) {
    return fail(`unknown stock Template ${JSON.stringify(ref)}; expected ${ids.map((known) => `${STOCK_REF_PREFIX}${known}`).join(", ")}`);
  }
  return { ok: true, dir: path.join(dir, id) };
}
