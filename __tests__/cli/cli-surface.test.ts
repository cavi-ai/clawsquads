import { mkdtempSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import type { OpenClawPluginApi } from "../../api.js";
import { registerClawsquadsCli } from "../../src/cli.js";

type Call = [method: string, ...args: unknown[]];

/** Records every builder call per command path; a machine path becomes a placeholder. */
function recordingProgram(squadsDir: string) {
  const tree: Record<string, Call[]> = {};
  const plain = (value: unknown) =>
    typeof value === "string" ? value.split(squadsDir).join("<squads>").split(os.homedir()).join("<home>") : value;
  const make = (commandPath: string): unknown => {
    const calls: Call[] = (tree[commandPath] ??= []);
    const command: unknown = new Proxy({}, {
      get: (_target, method) => (...args: unknown[]) => {
        if (method === "command") return make(`${commandPath} ${String(args[0])}`.trim());
        calls.push([String(method), ...args.filter((arg) => typeof arg !== "function").map(plain)]);
        return command;
      },
    });
    return command;
  };
  return { tree, program: make("") };
}

describe("CLI surface", () => {
  it("registers every command with the same descriptions and options", () => {
    const squadsDir = realpathSync(mkdtempSync(path.join(os.tmpdir(), "clawsquads-cli-surface-")));
    const { tree, program } = recordingProgram(squadsDir);
    const api = {
      config: {},
      registerCli: (register: (ctx: { program: unknown }) => void) => register({ program }),
      logger: { info() {}, warn() {}, error() {}, debug() {} },
    } as unknown as OpenClawPluginApi;
    registerClawsquadsCli(api, { squadsDir }, {});
    const lines = Object.entries(tree).map(([commandPath, calls]) => [commandPath, ...calls.map((call) => JSON.stringify(call))].join(" | "));
    expect(lines.length).toBeGreaterThan(50);
    expect(lines).toMatchSnapshot();
  });
});
