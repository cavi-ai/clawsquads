// Rules the control-UI tab runs unchanged. The tab is one script with no imports, so a rule reaches
// it as its own compiled source. Function references must use the local names registered by these
// sets, and the function bodies hold no template literals.
import { COMPARE_STAMPS_RULES } from "./compare-stamps.js";
import { EDIT_MODEL_RULES } from "./edit-model.js";
import { GRAPH_LAYOUT_RULES } from "./graph-layout.js";
import { MEMBER_RUNTIME_RULES } from "./member-runtime.js";
import { WORKFLOW_WAVES_RULES } from "./workflow-waves.js";
import { WORKFLOW_PATH_REPAIR_RULES } from "./workflow-path-repair.js";

type TabConstant = string | number | boolean | null | RegExp | readonly unknown[] | { readonly [key: string]: unknown };
export type TabRuleSet = {
  constants?: Readonly<Record<string, TabConstant>>;
  functions: readonly ((...args: never[]) => unknown)[];
};

/** The declarations of `sets` as plain script source: one `var` per constant, then each function. */
export function tabRuleSource(sets: readonly TabRuleSet[]): string {
  const lines: string[] = [];
  for (const set of sets) {
    for (const [name, value] of Object.entries(set.constants ?? {})) {
      lines.push("var " + name + " = " + (value instanceof RegExp ? String(value) : JSON.stringify(value)) + ";");
    }
    for (const fn of set.functions) lines.push(String(fn));
  }
  return lines.join("\n") + "\n";
}

export const TAB_RULE_SETS: readonly TabRuleSet[] = [
  GRAPH_LAYOUT_RULES,
  WORKFLOW_WAVES_RULES,
  COMPARE_STAMPS_RULES,
  MEMBER_RUNTIME_RULES,
  EDIT_MODEL_RULES,
  WORKFLOW_PATH_REPAIR_RULES,
];
export const TAB_RULES_SOURCE = tabRuleSource(TAB_RULE_SETS);
