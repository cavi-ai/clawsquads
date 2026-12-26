// Functions of the panel's tab script by name.
import { loadTab } from "./tab-script.js";

export const esc = (value: string): string => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The tab script's function `name`, with every key of `ctx` replacing the script's name of that key. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function load(name: string, ctx: Record<string, unknown>): (...args: any[]) => any {
  return loadTab(ctx)[name];
}
