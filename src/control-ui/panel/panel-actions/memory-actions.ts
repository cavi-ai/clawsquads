import { str } from "../../../actions/helpers.js";
import type { PanelActionDeps, PanelActionResult } from "../../../actions/types.js";
import type { SquadManifest } from "../../../manifest/squad-manifest.js";
import { resolveMemoryAdapter } from "../../../memory/adapters/index.js";
import { resolveSquadMemoryDir } from "../../../squad/squad-memory.js";

/** Operator action: remove one fact by id from any scope of the squad's memory store. */
export async function runMemoryForget(
  deps: PanelActionDeps,
  manifest: SquadManifest,
  args: Record<string, unknown>,
): Promise<PanelActionResult> {
  const id = str(args.id)?.trim();
  if (!id) {
    return { ok: false, errors: ["memory-forget needs a fact id"] };
  }
  const adapter = resolveMemoryAdapter(manifest);
  if (!adapter.capabilities.writable) {
    return { ok: false, errors: [`The ${adapter.label} memory adapter is read-only.`] };
  }
  const baseDir = resolveSquadMemoryDir(manifest, deps.memoryDir);
  const store = adapter.createStore({ manifest, baseDir, hostConfig: deps.readHostConfig?.() });
  try {
    const removed = await store.forget(id);
    if (!removed) {
      return { ok: false, errors: [`Fact ${id} was not found in squad memory.`] };
    }
    return { ok: true, id, removed: true };
  } finally {
    store.close();
  }
}
