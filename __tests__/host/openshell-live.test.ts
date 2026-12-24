import { readFile } from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { readSandboxDenials } from "../../src/host/openshell/openshell-guard.js";
import { OPEN_SHELL_START_TIMEOUT_MS } from "../../src/host/openshell/openshell-enforce.js";
import { defaultExec } from "../../src/host/run-readiness.js";

// Opt in on a disposable local Gateway with Guarded Delivery provisioned as "proof".
// This starts real check sessions, reads public metadata and inspects the resulting policy denials.
it.runIf(process.env.CLAWSQUADS_OPENSHELL_RIG === "1")(
  "isolates Guarded Delivery network access by role on the native OpenShell backend",
  async ({ onTestFinished }) => {
    const home = path.resolve(process.env.OPENCLAW_HOME!);
    const state = path.join(home, "state");
    expect(process.env.OPENCLAW_CONFIG_PATH).toBe(path.join(home, "openclaw.json"));
    expect(process.env.OPENCLAW_GATEWAY_PORT).toMatch(/^\d+$/);
    const manifest = JSON.parse(await readFile(path.join(state, "squads/proof/squad.json"), "utf8"));
    expect(manifest).toMatchObject({ id: "proof", name: "Guarded Delivery", sandbox: { enabled: true, backend: "openshell" } });
    const previous = process.env.OPENCLAW_STATE_DIR!;
    onTestFinished(() => { process.env.OPENCLAW_STATE_DIR = previous; });
    process.env.OPENCLAW_STATE_DIR = state;
    const { callGatewayFromCli } = await import("openclaw/plugin-sdk/gateway-runtime");
    const runtimes = new Set<string>();
    for (const role of ["researcher", "builder", "reviewer"]) {
      const member = "proof-" + role;
      const result = await callGatewayFromCli("clawsquads.openshell.verify",
        { json: true, timeout: String(OPEN_SHELL_START_TIMEOUT_MS), port: process.env.OPENCLAW_GATEWAY_PORT },
        { squadId: "proof", memberId: member }, { progress: false, scopes: ["operator.admin"] }) as { sandbox: string };
      expect(result).toMatchObject({ memberId: member, policyHash: expect.stringMatching(/^[a-f0-9]{64}$/) });
      expect(result.sandbox).toMatch(/^oc-[a-z0-9]+$/);
      expect(runtimes.has(result.sandbox)).toBe(false);
      runtimes.add(result.sandbox);
      const since = Date.now();
      const run = (...args: string[]) => defaultExec("openshell", ["sandbox", "exec", result.sandbox, "--", ...args], { timeout: 15000 });
      const github = run("/usr/bin/curl", "--max-time", "8", "-sS", "-o", "/dev/null", "-w", "%{http_code}", "https://api.github.com/repos/openclaw/openclaw");
      if (role === "researcher") await expect(github).resolves.toMatchObject({ stdout: "200" });
      else await expect(github).rejects.toMatchObject({ code: 7 });
      const npm = run("/usr/bin/npm", "ping", "--registry=https://registry.npmjs.org", "--fetch-retries=0", "--fetch-timeout=8000");
      if (role === "builder") await npm;
      else await expect(npm).rejects.toMatchObject({ code: 1 });
      // The sandbox exports audit events asynchronously after the blocked process exits.
      const denied = role === "researcher" ? ["registry.npmjs.org"] : role === "builder"
        ? ["api.github.com"] : ["api.github.com", "registry.npmjs.org"];
      await expect.poll(async () => {
        const events = await readSandboxDenials({ exec: defaultExec, plugin: { command: "openshell" } }, {
          name: result.sandbox, member, sessionKey: `agent:${member}:clawsquads-check`,
        });
        return events.filter((event) => event.at >= since).map((event) => event.host);
      }, { interval: 1000, timeout: 10000 }).toEqual(expect.arrayContaining(denied));
    }
  }, 1_100_000,
);
