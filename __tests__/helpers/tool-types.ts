// A registered tool as the tool suites call it.
export type ToolResult = { content: Array<{ type: string; text: string }>; details: Record<string, unknown> };

export type Tool = {
  name: string;
  execute: (toolCallId: string, params: Record<string, unknown>) => Promise<ToolResult>;
};

export type ToolFactory = (ctx: { agentId?: string }) => Tool;

export function text(result: ToolResult): string {
  return result.content.map((entry) => entry.text).join("\n");
}
