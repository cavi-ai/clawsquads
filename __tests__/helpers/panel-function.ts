// Pieces of the panel runtime by name.
import { PANEL_APP_SOURCE } from "../../src/control-ui/panel/panel-app.js";
import { extractFunction, extractFunctions, extractVarDecl } from "./runtime-source.js";

export const esc = (value: string): string => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function load(name: string, ctx: Record<string, unknown>, prefix = "") {
  return new Function(...Object.keys(ctx), prefix + extractFunction(PANEL_APP_SOURCE, name) + "\nreturn " + name + ";")(...Object.values(ctx)) as (...args: any[]) => any;
}

export const fns = (names: string[]) => extractFunctions(PANEL_APP_SOURCE, names);

export const varDecl = (name: string) => extractVarDecl(PANEL_APP_SOURCE, name);
