// OpenClaw 2026.12.15 exports this entry point at runtime but ships no declaration for it.
const SANDBOX_SDK_SPECIFIER = "openclaw/plugin-sdk/sandbox";

export async function loadOpenClawSandboxSdk(): Promise<unknown> {
  return import(SANDBOX_SDK_SPECIFIER);
}
