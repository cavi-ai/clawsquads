import { normalizeProviderId } from "openclaw/plugin-sdk/provider-model-shared";

export const UNKNOWN_MODEL = "unknown";

/** A native id can start with its own provider (openrouter/auto). A key has no separate provider. */
export function usageModelKey(model?: string, provider?: string): string | undefined {
  const id = model?.trim();
  if (!id) return undefined;
  return provider?.trim() ? `${normalizeProviderId(provider)}/${id}` : id;
}
