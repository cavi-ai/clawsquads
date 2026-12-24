import path from "node:path";
import { resolveAgentWorkspaceDir } from "openclaw/plugin-sdk/agent-runtime";
import type { OpenClawPluginApi } from "../../api.js";
import { agentEntry } from "../host/host-sandbox.js";
import { configuredModel } from "../host/catalog/model-catalog.js";
import { listFirstClassMembers, type SquadFirstClassMember, type SquadManifest } from "../manifest/squad-manifest.js";
import { asRecord, trimmedString } from "../values.js";
import type { DoctorFinding } from "./method/squad-method-kit.js";

/** ACP uses the agent's explicit primary, never the native utility or fallback model. */
export function acpMemberRoute(member: SquadFirstClassMember, hostConfig: unknown, prefix = "") {
  const desired = member.runtime?.acp;
  if (member.runtime?.type !== "acp" || !desired) return;
  const cfg = hostConfig as OpenClawPluginApi["config"] | undefined;
  const entry = agentEntry(hostConfig, member.id);
  const runtime = asRecord(entry?.runtime);
  const acp = asRecord(runtime?.acp);
  const agent = runtime?.type === "acp" ? trimmedString(acp?.agent) ?? member.id : undefined;
  const backend = trimmedString(acp?.backend) ?? trimmedString(cfg?.acp?.backend);
  const model = configuredModel(entry?.model);
  const findings: DoctorFinding[] = [];
  function issue(code: string, field: string, message: string, fix: string, severity: DoctorFinding["severity"] = "warn") {
    findings.push({ code, severity, path: prefix + "runtime." + field, message: member.id + ": " + message, fix });
  }
  const key = "agents.entries." + member.id;
  if (cfg?.acp?.enabled === false) {
    issue("acp-disabled", "type", "ACP is disabled" + (backend ? " (" + backend + ")" : "") + ".", "Enable acp.enabled in OpenClaw.", "error");
  }
  if (cfg?.acp?.dispatch?.enabled === false) {
    issue("acp-dispatch-disabled", "type", "ACP dispatch is disabled.", "Enable acp.dispatch.enabled in OpenClaw.", "error");
  }
  if (agent !== desired.agent) {
    const current = !entry ? "no configured agent" : agent ? "ACP " + agent : "the native runtime";
    issue("acp-member-runtime-mismatch", "acp.agent", `Requested ACP ${desired.agent}, OpenClaw has ${current}.`,
      `Match ${key}.runtime to the requested ACP settings.`);
  }
  if (desired.backend && desired.backend !== backend) {
    issue("acp-backend-mismatch", "acp.backend", `Requested ACP backend ${desired.backend}, OpenClaw uses ${backend ?? "automatic selection"}.`,
      `Set ${key}.runtime.acp.backend or clear the requested backend to inherit.`);
  }
  if (desired.model && desired.model !== model) {
    issue("acp-model-mismatch", "acp.model", `Requested ACP model ${desired.model}, OpenClaw uses ${model ?? "the harness default"}.`,
      `Set ${key}.model.primary or clear the requested model to inherit.`);
  }
  if (desired.cwd && cfg && entry) {
    const cwd = trimmedString(acp?.cwd) ?? trimmedString(entry.cwd) ?? trimmedString(cfg.agents?.defaults?.cwd)
      ?? resolveAgentWorkspaceDir(cfg, member.id);
    if (path.resolve(cwd) !== path.resolve(desired.cwd)) {
      issue("acp-cwd-mismatch", "acp.cwd", "The ACP working directory differs from OpenClaw.",
        `Match ${key}.runtime.acp.cwd to the requested working directory.`);
    }
  }
  return { desired, agent, backend, model, findings };
}

export function needsDispatchCheck(manifest: SquadManifest): boolean {
  return manifest.modelRouting === "local-only" || listFirstClassMembers(manifest).some(m => m.runtime?.type === "acp");
}

/** A CLI can compare configuration, but only the Gateway has the live backend registry. */
export async function acpDispatchIssue(manifest: SquadManifest, ids: readonly unknown[], hostConfig: unknown, check: "gateway" | "config" = "gateway") {
  const targets = new Set(ids);
  for (const member of listFirstClassMembers(manifest)) {
    if (!targets.has(member.id)) continue;
    const route = acpMemberRoute(member, hostConfig);
    if (!route) continue;
    const issue = route.findings[0];
    if (issue) return issue.message + " " + issue.fix;
    if (check === "gateway") {
      const { resolveAcpSessionAvailability } = await import("openclaw/plugin-sdk/acp-runtime");
      const status = resolveAcpSessionAvailability({
        config: hostConfig as OpenClawPluginApi["config"], agentId: route.desired.agent, backendId: route.backend,
      });
      if (!status.available) return member.id + ": " + (status.message ?? "ACP runtime unavailable.");
    }
  }
}
