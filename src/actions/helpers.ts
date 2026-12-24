export { asString as str } from "../values.js";

export function strArray(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.map((entry) => String(entry)) : undefined;
}
