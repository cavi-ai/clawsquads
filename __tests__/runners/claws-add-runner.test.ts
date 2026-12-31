import { describe, expect, it, vi } from "vitest";

import { cliCommandTimeoutMs, commandErrorMessage, openclawCliRunner, readProfileFlag, type ClawCommandResult } from "../../src/runners/claws-add-runner.js";

const fail = (stdout: string, stderr = ""): ClawCommandResult => ({ code: 1, stdout, stderr });

describe("readProfileFlag", () => {
  it("forwards --profile <name>", () => {
    expect(readProfileFlag(["node", "cli", "--profile", "rig", "clawsquads", "up"])).toBe("rig");
  });
  it("forwards --profile=<name>", () => {
    expect(readProfileFlag(["node", "cli", "--profile=rig"])).toBe("rig");
  });
  it("is undefined when absent", () => {
    expect(readProfileFlag(["node", "cli", "clawsquads", "up"])).toBeUndefined();
  });
});

describe("openclawCliRunner", () => {
  it("leaves a native agent deadline alone when omitted or disabled", () => {
    expect(cliCommandTimeoutMs(["agent", "--agent", "lead", "--message", "Review", "--json"])).toBe(0);
    expect(cliCommandTimeoutMs(["agent", "--timeout", "0"])).toBe(0);
    expect(cliCommandTimeoutMs(["agent", "--timeout=0"])).toBe(0);
  });

  it("allows agent turns to finish without interpreting gateway timeouts as seconds", () => {
    expect(cliCommandTimeoutMs(["agent", "--message", "--timeout", "--json", "--timeout", "900"])).toBe(930_000);
    expect(cliCommandTimeoutMs(["gateway", "call", "status", "--timeout", "8000"])).toBe(120_000);
    expect(cliCommandTimeoutMs(["agent", "--timeout", "invalid"])).toBe(120_000);
    expect(cliCommandTimeoutMs(["config", "get", "plugins.slots.memory"])).toBe(120_000);
  });

  it("fails clearly, without spawning, when there is no CLI entry to re-invoke", async () => {
    // argv[1] is the OpenClaw CLI entry when the plugin runs under the real CLI; embedded or
    // unusual hosts may not have one, and spawning node with junk args would only yield a cryptic error.
    const run = openclawCliRunner(["/usr/bin/node"], "/usr/bin/node");
    const result = await run(["templates", "add", "/pkg"]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toMatch(/cannot locate the OpenClaw CLI entry/i);
  });

  it("terminates a slow child on timeout and exits 124", async () => {
    const run = openclawCliRunner([process.execPath, "-e"], process.execPath, { timeoutMs: 80 });
    const started = Date.now();
    const result = await run(["setTimeout(() => {}, 5000)"]);
    expect(result.code).toBe(124);
    expect(result.stderr).toMatch(/timed out after 80ms/i);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it.skipIf(process.platform === "win32")("sends UTF-8 input and closes the child's standard input", async () => {
    const run = openclawCliRunner(["/bin/cat", "--"], "/bin/cat");
    const input = "差".repeat(60_000);
    expect(await run([], input)).toEqual({ code: 0, stdout: input, stderr: "" });
  });

  it("terminates a child whose output exceeds maxBytes", async () => {
    const run = openclawCliRunner([process.execPath, "-e"], process.execPath, { maxBytes: 128 });
    const result = await run(["process.stdout.write('x'.repeat(4096))"]);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toMatch(/exceeded 128 bytes/i);
  });

  it.skipIf(process.platform === "win32")("kills a timed-out child that ignores SIGTERM", async () => {
    const run = openclawCliRunner([process.execPath, "-e"], process.execPath, { timeoutMs: 500 });
    const result = await run(["process.on('SIGTERM', () => {}); console.log(process.pid); setInterval(() => {}, 1000)"]);
    const pid = Number(result.stdout.trim());
    expect(result.code).toBe(124);
    expect(pid).toBeGreaterThan(0);
    try {
      await vi.waitFor(() => {
        expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
      }, { timeout: 4000, interval: 100 });
    } catch (error) {
      try {
        process.kill(pid, "SIGKILL");
      } catch (killError) {
        if ((killError as NodeJS.ErrnoException).code !== "ESRCH") throw killError;
      }
      throw error;
    }
  }, 6000);
});

describe("commandErrorMessage", () => {
  it("reads a nested error.message from pretty-printed JSON on stderr, not its last line", () => {
    const stderr = '{\n  "status": "failed",\n  "error": {\n    "code": "plugin_capability_consent_required",\n    "message": "Plugin capabilities require --accept-capabilities or interactive confirmation."\n  }\n}\n';
    expect(commandErrorMessage(fail("", stderr))).toBe(
      "Plugin capabilities require --accept-capabilities or interactive confirmation.",
    );
  });

  it("prefers a top-level message on stdout", () => {
    expect(commandErrorMessage(fail('{"message":"agent_id_collision"}'))).toBe("agent_id_collision");
  });

  it("falls back to the last non-empty raw line, then the exit code", () => {
    expect(commandErrorMessage(fail("", "boom\nlast line\n"))).toBe("last line");
    expect(commandErrorMessage(fail("", ""))).toBe("exit 1");
  });

  it("surfaces a plan's error blocker over an unrelated config warning on stderr", () => {
    const plan = JSON.stringify({
      schemaVersion: "openclaw.templateAddPlan.v1",
      dryRun: true,
      blockers: [
        { level: "warning", code: "noise", message: "ignored" },
        { level: "error", code: "agent_id_collision", phase: "plan", message: 'Agent id "member-one" already exists.' },
      ],
    });
    const stderr = "[config] warnings: plugins.entries.codex: plugin disabled (bundled (disabled by default)) but config is present\n";
    expect(commandErrorMessage(fail(plan, stderr))).toBe('agent_id_collision: Agent id "member-one" already exists.');
  });
});
