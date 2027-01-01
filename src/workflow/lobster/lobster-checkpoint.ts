import { z } from "zod";

export function loopbackOrigin(urlText: string): string | undefined {
  const parsed = URL.parse(urlText);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.username || parsed.password) return undefined;
  return ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname) ? parsed.origin : undefined;
}

const nonBlank = z.string().refine((value) => value.trim().length > 0);
const checkpointSchema = z.object({
  pipelinePath: nonBlank,
  gatewayUrl: z.string().refine((value) => loopbackOrigin(value) === value),
  squadId: nonBlank,
  workflowId: nonBlank,
  revision: nonBlank,
  projectPath: z.string().optional(),
  pendingSteps: z.array(nonBlank),
  runNumber: z.number().int().positive().optional(),
  binding: z.string().optional(),
  direct: z.boolean().optional(),
  directRunKey: nonBlank.optional(),
  resumeToken: nonBlank.optional(),
  approvalId: nonBlank.optional(),
}).refine(({ resumeToken, approvalId }) => !!(resumeToken || approvalId));

export type LobsterCheckpoint = z.infer<typeof checkpointSchema>;

export function parseLobsterCheckpoint(value: unknown): LobsterCheckpoint | undefined {
  return checkpointSchema.safeParse(value).data;
}

export function lobsterCheckpointError(file: string, squadId: string): string {
  return `Cannot verify Lobster checkpoint ${file} for squad ${squadId}. Check its contents and permissions, or discard the stale checkpoint before retrying.`;
}
