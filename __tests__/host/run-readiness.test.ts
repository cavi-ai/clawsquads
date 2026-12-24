import { describe, expect, it } from "vitest";

import {
  dockerImageProbe,
  openshellProbe,
  readRunReadiness,
  type ImageProbe,
  type OpenShellProbe,
  type ProbeExec,
} from "../../src/host/run-readiness.js";

const IMG = "openclaw-sandbox-common:bookworm-slim";

describe("a Docker bind the host refuses", () => {
  it("is carried for the sandboxed member whose bind source is outside its workspace", async () => {
    const cfg = { agents: { entries: { a: { workspace: "/w/a", sandbox: { mode: "all", docker: { binds: ["/srv/shared:/squad:rw"] } } }, b: { workspace: "/w/b" } } } };
    const out = await readRunReadiness(cfg, ["a", "b"], async () => undefined);
    expect(out).toEqual({ a: { sandboxed: true, backend: "docker", bindRefused: "/srv/shared" }, b: { sandboxed: false } });
  });
});

describe("dockerImageProbe", () => {
  it("runs docker image inspect without a shell and answers true on exit 0", async () => {
    const calls: Array<{ file: string; args: string[]; timeout: number }> = [];
    const exec: ProbeExec = async (file, args, options) => { calls.push({ file, args, timeout: options.timeout }); return { stdout: "sha256:abc\n", stderr: "" }; };
    expect(await dockerImageProbe(exec)(IMG)).toBe(true);
    expect(calls).toEqual([{ file: "docker", args: ["image", "inspect", "--format", "{{.Id}}", IMG], timeout: 3000 }]);
  });

  it("answers false when docker says there is no such image", async () => {
    const exec: ProbeExec = async () => { throw Object.assign(new Error("Command failed"), { stderr: "Error response from daemon: No such image: x" }); };
    expect(await dockerImageProbe(exec)(IMG)).toBe(false);
  });

  it("answers undefined for a spawn error and for a timeout", async () => {
    const spawn: ProbeExec = async () => { throw Object.assign(new Error("spawn docker ENOENT"), { code: "ENOENT" }); };
    const timeout: ProbeExec = async () => { throw Object.assign(new Error("Command failed: docker"), { killed: true, signal: "SIGTERM", stderr: "" }); };
    expect(await dockerImageProbe(spawn)(IMG)).toBeUndefined();
    expect(await dockerImageProbe(timeout)(IMG)).toBeUndefined();
  });
});

describe("readRunReadiness", () => {
  it("probes each distinct image once and sets imagePresent only on a definite answer", async () => {
    const cfg = { agents: {
      defaults: { sandbox: { mode: "all", docker: { image: IMG } } },
      list: [{ id: "c", sandbox: { mode: "off" } }, { id: "d", sandbox: { docker: { image: "other:1" } } }, { id: "e", sandbox: { docker: { image: "unknown:1" } } }, { id: "f", sandbox: { backend: "ssh" } }],
    } };
    const probed: string[] = [];
    const probe = async (image: string) => { probed.push(image); return image === IMG ? false : image === "other:1" ? true : undefined; };
    const out = await readRunReadiness(cfg, ["a", "b", "c", "d", "e", "f"], probe);
    expect(probed.sort()).toEqual([IMG, "other:1", "unknown:1"].sort());
    expect(out).toEqual({
      a: { sandboxed: true, backend: "docker", image: IMG, imagePresent: false },
      b: { sandboxed: true, backend: "docker", image: IMG, imagePresent: false },
      c: { sandboxed: false },
      d: { sandboxed: true, backend: "docker", image: "other:1", imagePresent: true },
      e: { sandboxed: true, backend: "docker", image: "unknown:1" },
      f: { sandboxed: true, backend: "ssh" },
    });
  });
});

describe("Docker readiness across refreshes", () => {
  it.each([true, false])("reports unknown during a Docker outage after imagePresent=%s and recovers", async (present) => {
    const cfg = { agents: { defaults: { sandbox: { mode: "all", docker: { image: IMG } } } } };
    const answers = [present, undefined, !present];
    const probe: ImageProbe = async () => answers.shift();
    const read = async () => (await readRunReadiness(cfg, ["agent"], probe)).agent;
    expect(await read()).toHaveProperty("imagePresent", present);
    expect(await read()).toEqual({ sandboxed: true, backend: "docker", image: IMG });
    expect(await read()).toHaveProperty("imagePresent", !present);
  });
});

describe("openshellProbe", () => {
  const plugin = { command: "openshell", gateway: "gw-1", workspace: "ws" };

  it("runs the command with the gateway and workspace and answers ready on exit 0", async () => {
    const calls: Array<{ file: string; args: string[]; timeout: number }> = [];
    const exec: ProbeExec = async (file, args, options) => { calls.push({ file, args, timeout: options.timeout }); return { stdout: "--annotation <KEY=VALUE>", stderr: "" }; };
    expect(await openshellProbe(exec)(plugin)).toBe("ready");
    expect(calls).toEqual([
      { file: "openshell", args: ["--gateway", "gw-1", "--workspace", "ws", "sandbox", "list"], timeout: 3000 },
      { file: "openshell", args: ["sandbox", "create", "--help"], timeout: 3000 },
    ]);
    await openshellProbe(exec)({ command: "/opt/openshell" });
    expect(calls[2]).toEqual({ file: "/opt/openshell", args: ["sandbox", "list"], timeout: 3000 });
    expect(calls[3]).toEqual({ file: "/opt/openshell", args: ["sandbox", "create", "--help"], timeout: 3000 });
  });

  const withHelp = (help: () => { stdout: string; stderr: string }): ProbeExec => async (_file, args) => {
    if (args.includes("create")) return help();
    return { stdout: "", stderr: "" };
  };

  it("answers outdated when sandbox create does not accept --annotation", async () => {
    expect(await openshellProbe(withHelp(() => ({ stdout: "Usage: openshell sandbox create [OPTIONS]", stderr: "" })))(plugin)).toBe("outdated");
  });

  it("answers ready when --annotation shows in either stream of the help", async () => {
    expect(await openshellProbe(withHelp(() => ({ stdout: "  --annotation <KEY=VALUE>", stderr: "" })))(plugin)).toBe("ready");
    expect(await openshellProbe(withHelp(() => ({ stdout: "", stderr: "  --annotation <KEY=VALUE>" })))(plugin)).toBe("ready");
  });

  it("answers not-installed when only the help call finds no command", async () => {
    const exec: ProbeExec = async (_file, args) => {
      if (args.includes("create")) throw Object.assign(new Error("spawn openshell ENOENT"), { code: "ENOENT" });
      return { stdout: "", stderr: "" };
    };
    expect(await openshellProbe(exec)(plugin)).toBe("not-installed");
  });

  it("keeps readiness unknown if required CLI support could not be verified", async () => {
    const exec = withHelp(() => { throw Object.assign(new Error("Command failed"), { code: 2 }); });
    expect(await openshellProbe(exec)(plugin)).toBe("unknown");
  });

  it("answers not-installed for ENOENT", async () => {
    const exec: ProbeExec = async () => { throw Object.assign(new Error("spawn openshell ENOENT"), { code: "ENOENT" }); };
    expect(await openshellProbe(exec)(plugin)).toBe("not-installed");
  });

  it("answers unreachable when the gateway refuses the connection", async () => {
    const exec: ProbeExec = async () => { throw Object.assign(new Error("Command failed"), { code: 1, stderr: "Error: Connection refused (os error 61)" }); };
    expect(await openshellProbe(exec)(plugin)).toBe("unreachable");
  });

  it("answers unknown for an unrecognised error", async () => {
    const exec: ProbeExec = async () => { throw Object.assign(new Error("Command failed"), { code: 2, stderr: "something odd" }); };
    expect(await openshellProbe(exec)(plugin)).toBe("unknown");
  });
});

describe("readRunReadiness with OpenShell", () => {
  const cfg = {
    plugins: { entries: { openshell: { enabled: true, config: { gateway: "gw-1" } } } },
    agents: {
      defaults: { sandbox: { mode: "all", docker: { image: IMG, binds: ["/x:/x"] } } },
      list: [
        { id: "a", sandbox: { backend: "openshell" } },
        { id: "b", sandbox: { backend: "openshell", docker: { binds: ["/y:/y"] } } },
        { id: "c", sandbox: { backend: "openshell" } },
        { id: "d" },
      ],
    },
  };

  it("reports the backend and image for a docker member and the plugin state for an openshell member", async () => {
    const probe: ImageProbe = async () => true;
    const probeShell: OpenShellProbe = async () => "ready";
    const out = await readRunReadiness(cfg, ["a", "d"], probe, probeShell);
    expect(out).toEqual({
      a: { sandboxed: true, backend: "openshell", openshell: { enabled: true, state: "ready", binds: 1 } },
      d: { sandboxed: true, backend: "docker", image: IMG, imagePresent: true },
    });
  });

  it("probes OpenShell once for three openshell members and passes the plugin settings", async () => {
    const seen: unknown[] = [];
    const probeShell: OpenShellProbe = async (plugin) => { seen.push(plugin); return "unreachable"; };
    const out = await readRunReadiness(cfg, ["a", "b", "c"], async () => undefined, probeShell);
    expect(seen).toEqual([{ command: "openshell", gateway: "gw-1" }]);
    expect(out.b).toEqual({ sandboxed: true, backend: "openshell", openshell: { enabled: true, state: "unreachable", binds: 2 } });
  });

  it("forwards --gateway-endpoint in openshellProbe and surfaces policy in readRunReadiness", async () => {
    const seenArgs: string[][] = [];
    const exec: ProbeExec = async (_file, args) => {
      seenArgs.push(args);
      return { stdout: "--annotation <KEY=VALUE>", stderr: "" };
    };
    expect(await openshellProbe(exec)({ command: "openshell", gatewayEndpoint: "https://gw.local:17670" })).toBe("ready");
    expect(seenArgs[0]).toEqual(["--gateway-endpoint", "https://gw.local:17670", "sandbox", "list"]);

    const withPolicy = {
      plugins: { entries: { openshell: { enabled: true, config: { gatewayEndpoint: "https://gw.local:17670", policy: "/srv/policy.yaml" } } } },
      agents: { defaults: { sandbox: { mode: "all", backend: "openshell" } }, list: [{ id: "a" }] },
    };
    const out = await readRunReadiness(withPolicy, ["a"], async () => undefined, async (p) => {
      expect(p).toEqual({ command: "openshell", gatewayEndpoint: "https://gw.local:17670" });
      return "ready";
    });
    expect(out.a?.openshell).toEqual({ enabled: true, state: "ready", binds: 0, policy: "/srv/policy.yaml" });
  });

  it("never probes OpenShell when no member uses it, and reads unknown when no probe is wired", async () => {
    let calls = 0;
    const probeShell: OpenShellProbe = async () => { calls++; return "ready"; };
    await readRunReadiness(cfg, ["d"], async () => undefined, probeShell);
    expect(calls).toBe(0);
    const out = await readRunReadiness(cfg, ["a"], async () => undefined);
    expect(out.a?.openshell?.state).toBe("unknown");
  });

  it("caches openshell sandbox create --help capability check per command path", async () => {
    const helpCalls: string[] = [];
    const listCalls: string[] = [];
    const exec: ProbeExec = async (file, args) => {
      if (args.includes("create")) {
        helpCalls.push(file);
        return { stdout: "--annotation <KEY=VALUE>", stderr: "" };
      }
      listCalls.push(file);
      return { stdout: "", stderr: "" };
    };
    const probe = openshellProbe(exec);
    expect(await probe({ command: "openshell" })).toBe("ready");
    expect(await probe({ command: "openshell" })).toBe("ready");
    expect(listCalls).toEqual(["openshell", "openshell"]);
    expect(helpCalls).toEqual(["openshell"]);
  });
});
