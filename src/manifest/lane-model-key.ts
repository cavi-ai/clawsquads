// Pure, zero-internal-dependency helpers for canonical provider/model lane keys.
import { normalizeProviderId } from "openclaw/plugin-sdk/provider-model-shared";

export function exactLaneModel(value: unknown): value is string {
  return typeof value === "string" && /^[^/\s*@\x00-\x1f\x7f]+\/[^\s*@\x00-\x1f\x7f]+$/.test(value);
}

export function laneModelKey(value: string): string {
  const split = value.indexOf("/");
  return normalizeProviderId(value.slice(0, split)) + value.slice(split);
}
