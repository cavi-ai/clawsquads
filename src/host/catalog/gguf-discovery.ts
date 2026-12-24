import { z } from "zod";

// The Gateway sends only a public model family. Catalog results never enter the host model list.
export const GGUF_FAMILIES = ["Qwen3.5", "Gemma-4", "Llama-3"] as const;
const familySchema = z.enum(GGUF_FAMILIES);
const rowSchema = z.object({
  id: z.string().max(180).regex(/^[\w-][\w.-]*\/[\w-][\w.-]*$/),
  tags: z.array(z.string()).default([]),
  gguf: z.object({ total: z.number().positive().optional(), totalFileSize: z.number().positive().optional() }).optional(),
  siblings: z.array(z.object({ rfilename: z.string() })).default([]),
});

export function ggufCandidates(rows: unknown) {
  if (!Array.isArray(rows)) throw new Error("Hugging Face returned an invalid model list.");
  return rows.flatMap((raw) => {
    const result = rowSchema.safeParse(raw);
    if (!result.success || !result.data.tags.includes("gguf")) return [];
    const { id, tags, gguf, siblings } = result.data;
    const license = tags.find((tag) => /^license:[\w.-]{1,48}$/.test(tag))?.slice(8);
    const quants = siblings.flatMap(({ rfilename }) => {
      const quant = /[.-](Q[2-8](?:_[A-Z0-9]+){1,2})\.gguf$/i.exec(rfilename);
      return quant ? [quant[1]!.toUpperCase()] : [];
    });
    return [{
      id, url: `https://huggingface.co/${id}`, license,
      parameters: gguf?.total, reportedBytes: gguf?.totalFileSize,
      quantization: quants.includes("Q4_K_M") ? "Q4_K_M" : quants[0],
      task: tags.includes("image-text-to-text") ? "image + text" : tags.includes("text-generation") ? "text" : undefined,
    }];
  }).slice(0, 3);
}

export async function searchGguf(family: unknown) {
  const selected = familySchema.safeParse(family);
  if (!selected.success) throw new Error("Choose a supported GGUF family.");
  const url = new URL("https://huggingface.co/api/models");
  url.search = new URLSearchParams({ search: selected.data, filter: "gguf", sort: "downloads", direction: "-1", limit: "3" }).toString();
  for (const key of ["gguf", "tags", "siblings"]) url.searchParams.append("expand[]", key);
  const response = await fetch(url, { redirect: "error", credentials: "omit", signal: AbortSignal.timeout(5_000) });
  if (!response.ok || !response.body) throw new Error(`Hugging Face catalog unavailable (HTTP ${response.status}).`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 512 * 1024) throw new Error("Hugging Face catalog response exceeds the size limit.");
    chunks.push(chunk);
  }
  return ggufCandidates(JSON.parse(Buffer.concat(chunks).toString("utf8")));
}
