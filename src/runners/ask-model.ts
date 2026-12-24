import type { z } from "zod";
import { parseCliJsonValue, parseJsonOutput } from "../cli/cli-output.js";
import type { ModelRouting } from "../manifest/squad-manifest.js";
import { JSON_ONLY_INSTRUCTION, validateJsonReply } from "./ask-coordinator.js";
import { commandErrorMessage, type ClawCommandRunner } from "./claws-add-runner.js";

type InferenceReply = {
  ok?: boolean;
  provider?: string;
  model?: string;
  outputs?: { text?: unknown }[];
};

const DOWNGRADED_TIER_RE = /(?:^|[-/_.:])(mini|nano|flash|haiku|lite|small|tiny|fast|instant|air|scout)(?:$|[-/_.:])/i;
const DATE_OR_REV_SUFFIX_RE = /^(\d{4}-\d{2}-\d{2}|\d{8}|v\d+|preview|latest)(?:[-.].*)?$/i;

/** Local-only verification covers exactly the catalog key checked before the request.
 * Other routes also permit revision suffixes and a router prefix around the requested key. */
export function isCompatibleReturnedModel(requested: string, returned: string, routing?: ModelRouting): boolean {
  const req = requested.trim();
  const got = returned.trim();
  if (!req || !got) return false;
  if (routing === "local-only") return got === req && req.indexOf("/") > 0;
  if (got === req) return true;
  if (!DOWNGRADED_TIER_RE.test(req) && DOWNGRADED_TIER_RE.test(got)) return false;
  if (got.endsWith(`/${req}`)) return true;
  if (got.startsWith(`${req}-`) && DATE_OR_REV_SUFFIX_RE.test(got.slice(req.length + 1))) return true;
  if (req.startsWith(`${got}-`) && DATE_OR_REV_SUFFIX_RE.test(req.slice(got.length + 1))) return true;
  return false;
}

/** A one-shot model prompt with no chat history, workspace context, or tools. */
export async function askModelForJson<T>(
  run: ClawCommandRunner,
  request: { agentId: string; model: string; modelRouting?: ModelRouting; prompt: string; schema: z.ZodType<T> },
): Promise<{ ok: true; data: T } | { ok: false; errors: string[] }> {
  const result = await run([
    "infer", "model", "run", "--agent", request.agentId, "--model", request.model,
    "--thinking", "high", "--prompt-stdin", "--json",
  ], `${request.prompt}\n\n${JSON_ONLY_INSTRUCTION}`);
  if (result.code !== 0) return { ok: false, errors: [commandErrorMessage(result)] };
  const reply = [result.stdout, result.stderr]
    .map(stream => parseCliJsonValue<InferenceReply>(stream) ?? parseJsonOutput<InferenceReply>(stream))
    .find(value => typeof value?.ok === "boolean");
  if (reply?.ok !== true || !Array.isArray(reply.outputs)) {
    return { ok: false, errors: ["OpenClaw inference returned no successful model reply."] };
  }
  if (typeof reply.provider !== "string" || !reply.provider || typeof reply.model !== "string" || !reply.model) {
    return { ok: false, errors: ["OpenClaw inference did not identify the model that answered."] };
  }
  const prefix = `${reply.provider}/`;
  const model = reply.model.startsWith(prefix) ? reply.model : prefix + reply.model;
  if ((request.modelRouting === "local-only" && reply.provider !== request.model.split("/", 1)[0]) ||
      !isCompatibleReturnedModel(request.model, model, request.modelRouting)) {
    return { ok: false, errors: ["OpenClaw inference used a different model than requested."] };
  }
  const text = reply.outputs.flatMap((output) => typeof output?.text === "string" ? [output.text] : []).join("\n");
  return validateJsonReply(text, request.schema, "The model");
}
