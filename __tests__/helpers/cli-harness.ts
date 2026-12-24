import { mkdtempSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import type { OpenClawPluginApi } from "../../api.js";
import { registerClawsquadsCli, type ClawsquadsCliDeps } from "../../src/cli.js";
import type { ClawsquadsPluginConfig } from "../../src/config.js";

type Action = (opts: Record<string, unknown>) => Promise<void> | void;
type FakeCommand = {
  description(text: string): FakeCommand;
  command(name: string): FakeCommand;
  option(...args: unknown[]): FakeCommand;
  requiredOption(...args: unknown[]): FakeCommand;
  action(handler: Action): FakeCommand;
};

/** Drives one CLI action by its command path ("clawsquads doctor") without commander. */
export function cliHarness(deps: ClawsquadsCliDeps, pluginConfig: ClawsquadsPluginConfig = {}, hostConfig?: Record<string, unknown>) {
  // A caller that names no squadsDir must never have the registry scan the operator's real squads
  // home: default to a fresh, isolated temp directory instead of resolveSquadsDir's real-machine path.
  const resolvedConfig: ClawsquadsPluginConfig = pluginConfig.squadsDir
    ? pluginConfig
    : { ...pluginConfig, squadsDir: realpathSync(mkdtempSync(path.join(os.tmpdir(), "clawsquads-cli-harness-"))) };
  const actions = new Map<string, Action>();
  const make = (commandPath: string): FakeCommand => {
    const command: FakeCommand = {
      description: () => command,
      command: (name) => make(`${commandPath} ${name}`.trim()),
      option: () => command,
      requiredOption: () => command,
      action: (handler) => {
        actions.set(commandPath.trim(), handler);
        return command;
      },
    };
    return command;
  };
  const logs: string[] = [];
  const api = {
    ...(hostConfig ? { config: hostConfig } : {}),
    registerCli(fn: (ctx: { program: FakeCommand }) => void) {
      fn({ program: make("") });
    },
    logger: {
      info: (m: string) => logs.push(m),
      warn: (m: string) => logs.push(m),
      error: (m: string) => logs.push(m),
      debug() {},
    },
  } as unknown as OpenClawPluginApi;
  registerClawsquadsCli(api, resolvedConfig, deps);
  return {
    actions,
    logs,
    run: (name: string, opts: Record<string, unknown> = {}) => {
      const action = actions.get(name);
      if (!action) throw new Error(`no action registered for ${JSON.stringify(name)}: ${[...actions.keys()].join(", ")}`);
      return action(opts);
    },
  };
}
