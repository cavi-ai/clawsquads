import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { buildOpenShellBaseArgs, hostSandboxFacts, openshellPlugin, type OpenShellPluginInfo } from "./host-sandbox.js";

export type OpenShellState = "ready" | "unreachable" | "not-installed" | "outdated" | "unknown";
export type RunReadiness = {
  sandboxed: boolean;
  backend?: string;
  image?: string;
  imagePresent?: boolean;
  /** A Docker bind source outside the member's workspace that the host refuses, so its runs stop as they start. */
  bindRefused?: string;
  openshell?: { enabled: boolean; state: OpenShellState; binds: number; policy?: string };
};
export type OpenShellProbe = (
  plugin: Pick<OpenShellPluginInfo, "command" | "gateway" | "gatewayEndpoint" | "workspace">,
) => Promise<OpenShellState>;
export type ImageProbe = (image: string) => Promise<boolean | undefined>;
export type ProbeExec = (file: string, args: string[], options: { timeout: number; maxBuffer?: number; signal?: AbortSignal }) => Promise<{ stdout: string; stderr: string }>;

const PROBE_TIMEOUT_MS = 3000;

export const defaultExec: ProbeExec = promisify(execFile) as unknown as ProbeExec;

/** Asks Docker whether an image is present: true or false when it answers, undefined when it cannot (not installed, daemon down, timeout). */
export function dockerImageProbe(exec: ProbeExec = defaultExec): ImageProbe {
  return async (image) => {
    try {
      await exec("docker", ["image", "inspect", "--format", "{{.Id}}", image], { timeout: PROBE_TIMEOUT_MS });
      return true;
    } catch (error) {
      const e = error as { stdout?: unknown; stderr?: unknown; message?: unknown };
      const output = [e?.stderr, e?.stdout, e?.message].map((p) => (typeof p === "string" ? p : "")).join("\n");
      return /no such image/i.test(output) ? false : undefined;
    }
  };
}

/** Asks the OpenShell CLI to list sandboxes: ready on exit 0, otherwise why it could not (not installed, too old for the host, gateway unreachable, or unknown). */
export function openshellProbe(exec: ProbeExec = defaultExec): OpenShellProbe {
  const annotationSupport = new Set<string>();
  return async (plugin) => {
    const args = [...buildOpenShellBaseArgs(plugin), "sandbox", "list"];
    let listError: unknown;
    try {
      await exec(plugin.command, args, { timeout: PROBE_TIMEOUT_MS });
    } catch (error) {
      listError = error;
    }
    if ((listError as { code?: unknown } | undefined)?.code === "ENOENT") return "not-installed";
    // The host passes --annotation to every sandbox create; cache the binary capability check.
    if (!annotationSupport.has(plugin.command)) {
      try {
        const help = await exec(plugin.command, ["sandbox", "create", "--help"], { timeout: PROBE_TIMEOUT_MS });
        const supported = `${help?.stdout ?? ""}\n${help?.stderr ?? ""}`.includes("--annotation");
        if (!supported) return "outdated";
        annotationSupport.add(plugin.command);
      } catch (error) {
        if ((error as { code?: unknown })?.code === "ENOENT") return "not-installed";
        if (listError === undefined) return "unknown";
      }
    }
    if (listError === undefined) return "ready";
    const e = listError as { stdout?: unknown; stderr?: unknown; message?: unknown };
    const output = [e?.stderr, e?.stdout, e?.message].map((p) => (typeof p === "string" ? p : "")).join("\n");
    return /connection refused|transport error|connect error|no active gateway|unauthori[sz]ed|deadline|timed out/i.test(output) ? "unreachable" : "unknown";
  };
}

/** Per-member sandbox facts; each distinct Docker image is probed once, and OpenShell once when any member runs in it. */
export async function readRunReadiness(
  hostConfig: unknown,
  memberIds: string[],
  probe: ImageProbe,
  probeOpenShell?: OpenShellProbe,
): Promise<Record<string, RunReadiness>> {
  const facts = memberIds.map((id) => [id, hostSandboxFacts(hostConfig, id)] as const);
  const dockerImage = (f: (typeof facts)[number][1]) => (f.sandboxed && f.backend === "docker" ? f.image : undefined);
  const images = [...new Set(facts.flatMap(([, f]) => (dockerImage(f) ? [dockerImage(f)!] : [])))];
  const answers = new Map<string, boolean | undefined>(await Promise.all(images.map(async (image) => [image, await probe(image)] as const)));
  const plugin = openshellPlugin(hostConfig);
  const usesOpenShell = facts.some(([, f]) => f.sandboxed && f.backend === "openshell");
  const state: OpenShellState =
    usesOpenShell && probeOpenShell
      ? await probeOpenShell({
          command: plugin.command,
          ...(plugin.gateway ? { gateway: plugin.gateway } : {}),
          ...(plugin.gatewayEndpoint ? { gatewayEndpoint: plugin.gatewayEndpoint } : {}),
          ...(plugin.workspace ? { workspace: plugin.workspace } : {}),
        })
      : "unknown";
  const out: Record<string, RunReadiness> = {};
  for (const [id, f] of facts) {
    if (!f.sandboxed) {
      out[id] = { sandboxed: false };
      continue;
    }
    const image = dockerImage(f);
    const present = image ? answers.get(image) : undefined;
    out[id] = {
      sandboxed: true,
      backend: f.backend,
      ...(image ? { image } : {}),
      ...(present !== undefined ? { imagePresent: present } : {}),
      ...(f.backend === "docker" && f.refusedBind !== undefined ? { bindRefused: f.refusedBind } : {}),
      ...(f.backend === "openshell"
        ? {
            openshell: {
              enabled: plugin.enabled,
              state,
              binds: f.binds,
              ...(plugin.policy ? { policy: plugin.policy } : {}),
            },
          }
        : {}),
    };
  }
  return out;
}
