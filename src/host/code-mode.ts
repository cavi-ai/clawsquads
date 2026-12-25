// Helpers to distinguish OpenClaw Code Mode control tools from shell `exec`.
// OpenClaw mirrors `params.code` into `params.command`, so `toolKind === "code_mode_exec"`
// is the authoritative discriminator. Inner bridged tool calls run through `before_tool_call`
// with `toolKind === undefined` and their real tool name.

export const CODE_MODE_EXEC_TOOL_KIND = "code_mode_exec";
export const CODE_MODE_WAIT_TOOL_NAME = "wait";

export function isCodeModeExecCall(
  event?: { toolName?: string; toolKind?: unknown },
  ctx?: { toolName?: string; toolKind?: unknown },
): boolean {
  return event?.toolKind === CODE_MODE_EXEC_TOOL_KIND || ctx?.toolKind === CODE_MODE_EXEC_TOOL_KIND;
}

export function isCodeModeControlCall(
  event?: { toolName?: string; toolKind?: unknown },
  ctx?: { toolName?: string; toolKind?: unknown },
): boolean {
  return (
    isCodeModeExecCall(event, ctx) ||
    event?.toolName?.trim().toLowerCase() === CODE_MODE_WAIT_TOOL_NAME
  );
}
