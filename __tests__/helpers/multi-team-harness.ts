import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach } from "vitest";

import type { OpenClawPluginApi, OpenClawPluginToolContext } from "../../api.js";
import type { SquadManifest } from "../../src/manifest/squad-manifest.js";
import { createSquadRegistry } from "../../src/squad/squad-registry.js";

export function createMultiTeamHarness() {
  const tempDirs: string[] = [];
  afterEach(async () => {
    while (tempDirs.length) {
      const dir = tempDirs.pop()!;
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
    tempDirs.push(dir);
    return dir;
  }

  async function writeRegistry(manifests: SquadManifest[]) {
    const squadsDir = await makeTempDir("clawsquads-multi-reg-");
    for (const manifest of manifests) {
      const dir = path.join(squadsDir, manifest.id);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, "squad.json"), JSON.stringify(manifest, null, 2));
    }
    return createSquadRegistry({ squadsDir });
  }

  return { makeTempDir, writeRegistry };
}

type RegisteredTool = {
  name: string;
  execute: (callId: string, params: Record<string, unknown>) => Promise<{ content: Array<{ type: string; text: string }>; details: Record<string, unknown> }>;
};

export function fakeToolApi(ctxFor: () => Partial<OpenClawPluginToolContext>) {
  const tools = new Map<string, RegisteredTool>();
  const handlers: Record<string, (event: unknown, ctx: unknown) => unknown> = {};
  const api = {
    config: {},
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    registerTool: (factory: (ctx: OpenClawPluginToolContext) => RegisteredTool) => {
      const probe = factory(ctxFor() as OpenClawPluginToolContext);
      tools.set(probe.name, {
        name: probe.name,
        execute: (id, params) => factory(ctxFor() as OpenClawPluginToolContext).execute(id, params),
      });
    },
    on: (name: string, fn: (event: unknown, ctx: unknown) => unknown) => {
      handlers[name] = fn;
    },
  } as unknown as OpenClawPluginApi;
  return { api, tools, emit: (name: string, event: unknown, ctx: unknown) => handlers[name]?.(event, ctx) };
}
