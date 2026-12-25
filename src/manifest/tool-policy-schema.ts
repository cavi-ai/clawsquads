import { z } from "zod";

/** Constraint on one parameter value in a declarative tool-argument policy rule. */
export const toolParamConstraintSchema = z
  .object({
    required: z.boolean().optional(),
    in: z.array(z.union([z.string(), z.number(), z.boolean()])).min(1).max(64).optional(),
    notIn: z.array(z.union([z.string(), z.number(), z.boolean()])).min(1).max(64).optional(),
    prefix: z.array(z.string().min(1).max(240)).min(1).max(32).optional(),
    denySubstring: z.array(z.string().min(1).max(240)).min(1).max(32).optional(),
  })
  .strict();
export type ToolParamConstraint = z.infer<typeof toolParamConstraintSchema>;

/** Declarative, fail-closed argument restriction for a matched tool name or glob. */
export const toolArgRuleSchema = z
  .object({
    tool: z.string().min(1).max(160),
    params: z.record(z.string().min(1).max(120), toolParamConstraintSchema).optional(),
    denyParams: z.array(z.string().min(1).max(120)).min(1).max(32).optional(),
  })
  .strict();
export type ToolArgRule = z.infer<typeof toolArgRuleSchema>;

/** A standing member's tool loadout: allow/deny lists plus optional argument-level policy rules. */
export const squadMemberToolsSchema = z
  .object({
    allow: z.array(z.string().min(1)).min(1, "tools.allow must list at least one tool").optional(),
    deny: z.array(z.string().min(1)).optional(),
    rules: z.array(toolArgRuleSchema).max(64).optional(),
  })
  .strict();
export type SquadMemberTools = z.infer<typeof squadMemberToolsSchema>;
