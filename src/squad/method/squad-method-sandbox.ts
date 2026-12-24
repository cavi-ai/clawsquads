// The team method, part: models, the sandbox and the OpenShell policy.
import path from "node:path";

import { agentSandboxScope, hostDefaultBackend, hostSandboxFacts, OPEN_SHELL_SETUP, openshellPlugin, usesOpenShell } from "../../host/host-sandbox.js";
import { availableLocalModel, strictHostRoute } from "../../host/catalog/model-catalog.js";
import { listFirstClassMembers } from "../../manifest/squad-manifest.js";
import { backingAgentId, hasEphemeralBacking } from "../../profiles/ephemeral/ephemeral-backing.js";
import {
  allHost,
  memberPath,
  modelFindings,
  type MethodRule,
  type RuleFinding,
} from "./squad-method-kit.js";
import { workerToolGaps } from "../member-tool-policy.js";

const CREATION_POLICY_FIX = "Set plugins.entries.openshell.config.policy to an absolute path to a private YAML file with top-level network_policies: {}. Keep endpoint rules in member policies.";

export const SANDBOX_RULES: readonly MethodRule[] = [
  {
    code: "model-unknown",
    severity: "error",
    summary: "every model is one the host lists",
    check: (m, ctx) => {
      // An EMPTY catalog is unresolved, not proof that no model exists: `models list` serves a
      // local cache and says so ("Use --refresh to discover provider models"), and a host that has
      // never refreshed answers `{count: 0, models: []}`. Treating that as the truth would make
      // every model in every manifest an error and block provisioning outright. `buildDoctorContext`
      // records why the rules were skipped, so it is reported rather than silently passed.
      if (!ctx.models?.length) return [];
      const known = new Set(ctx.models.map((model) => model.key));
      const all = new Set<string>();
      listFirstClassMembers(m).forEach((member) => member.model && all.add(member.model));
      m.ephemerals.forEach((ephemeral) => ephemeral.model && all.add(ephemeral.model));
      const unknown = new Set([...all].filter((key) => !known.has(key)));
      return modelFindings(m, unknown, (model) => `model ${JSON.stringify(model)} is not in the host catalog`);
    },
  },
  {
    code: "model-unavailable",
    severity: "error",
    summary: "every model is available",
    check: (m, ctx) => {
      // Empty means unresolved, same as model-unknown above.
      if (!ctx.models?.length) return [];
      const off = new Set(ctx.models.filter((model) => model.available !== true).map((model) => model.key));
      return modelFindings(m, off, (model) => ctx.models?.find((row) => row.key === model)?.available === null
        ? `model ${JSON.stringify(model)} has unresolved availability. Refresh the host model catalog`
        : `model ${JSON.stringify(model)} is listed but not available`);
    },
  },
  {
    code: "local-routing",
    severity: "error",
    summary: "local-only squads require verified local primaries and restricted host routes",
    check: (m, ctx) => {
      if (m.modelRouting !== "local-only") return [];
      const local = new Set((ctx.modelsFull ?? []).filter(availableLocalModel).map((model) => model.key));
      const findings: RuleFinding[] = [];
      const required = (key: string | undefined, path: string) => {
        if (!key || ((ctx.modelsFull !== undefined || ctx.hostErrors !== undefined) && !local.has(key))) {
          findings.push({ path, message: "Local only requires an available local model. Set up llama.cpp in OpenClaw or choose a verified local model." });
        }
      };
      listFirstClassMembers(m).forEach((member, i) => {
        if (member.source !== "host") required(member.model, `${memberPath(i)}.model`);
        else if ((ctx.modelsFull !== undefined || ctx.hostErrors !== undefined) && !strictHostRoute(ctx.hostConfig, member.id, local)) {
          findings.push({ path: `${memberPath(i)}.model`, message: `The host settings for ${member.id} cannot guarantee local-only inference. Choose a managed member.` });
        }
      });
      m.ephemerals.forEach((profile, i) => {
        if (hasEphemeralBacking(profile) || profile.model) required(profile.model, `ephemerals.${i}.model`);
      });
      if (m.audit?.auditorModel) required(m.audit.auditorModel, "audit.auditorModel");
      return findings;
    },
  },
  {
    code: "sandbox-off",
    severity: "warn",
    summary: "the sandbox is on, skipped for an all-host squad",
    check: (m) =>
      // A host-built squad attaches agents that were never sandboxed to begin with; nagging
      // about a boundary this squad never had would just be noise on every squad this path makes.
      allHost(m) || m.sandbox.enabled
        ? []
        : [{ path: "sandbox.enabled", message: "sandbox disabled: the privacy boundary is not enforced" }],
  },
  {
    code: "openshell-shared-scope",
    severity: "error",
    summary: "attached OpenShell agents have an independent sandbox",
    check: (m, ctx) => {
      if (ctx.hostConfig === undefined) return [];
      return listFirstClassMembers(m).flatMap((member) => {
        if (member.source !== "host") return [];
        const facts = hostSandboxFacts(ctx.hostConfig, member.id);
        if (!facts.sandboxed || facts.backend !== "openshell" || agentSandboxScope(ctx.hostConfig, member.id) !== "shared") return [];
        return [{
          path: `members.${member.id}`,
          message: `${member.id} uses a shared OpenShell sandbox that cannot isolate its role policy.`,
          fix: "Select an agent with agent or session scope, or provision a new member.",
        }];
      });
    },
  },
  {
    code: "openshell-binds",
    severity: "error",
    summary: "a member that runs in OpenShell has no Docker binds on this gateway",
    check: (m, ctx) => {
      if (ctx.hostConfig === undefined) return [];
      return listFirstClassMembers(m).flatMap((member) => {
        const facts = hostSandboxFacts(ctx.hostConfig, member.id);
        if (member.source === "host" ? !facts.sandboxed : !m.sandbox.enabled) return [];
        const backend = member.source === "host" ? facts.backend : (m.sandbox.backend ?? hostDefaultBackend(ctx.hostConfig));
        if (backend !== "openshell" || facts.binds === 0) return [];
        return [
          {
            path: `members.${member.id}`,
            message: `${member.id} is set to run in OpenShell, and this gateway's sandbox settings give it ${facts.binds} Docker bind${facts.binds === 1 ? "" : "s"}. OpenShell refuses to start a sandbox that has binds.`,
            fix: "remove the binds from agents.defaults.sandbox.docker.binds and the member's own sandbox, or set sandbox.backend to docker",
          },
        ];
      });
    },
  },
  {
    code: "openshell-plugin-off",
    severity: "error",
    summary: "the gateway's OpenShell plugin is enabled when the squad runs in OpenShell",
    check: (m, ctx) =>
      ctx.hostConfig === undefined || !usesOpenShell(m, ctx.hostConfig) || openshellPlugin(ctx.hostConfig).enabled
        ? []
        : [
            {
              path: "sandbox.backend",
              message: "This squad is set to run in OpenShell, and the gateway's OpenShell plugin is not enabled.",
              fix: OPEN_SHELL_SETUP,
            },
          ],
  },
  {
    code: "openshell-image-unset",
    severity: "warn",
    summary: "the gateway's OpenShell image is set when the squad runs in OpenShell",
    check: (m, ctx) => {
      if (ctx.hostConfig === undefined || !usesOpenShell(m, ctx.hostConfig)) return [];
      const plugin = openshellPlugin(ctx.hostConfig);
      return !plugin.enabled || plugin.from !== undefined
        ? []
        : [
            {
              path: "sandbox.backend",
              message: "Provisioning will set a pinned NVIDIA OpenClaw image for new OpenShell sandboxes across this Gateway.",
              fix: "To choose another image, set plugins.entries.openshell.config.from before provisioning.",
            },
          ];
    },
  },
  {
    code: "openshell-docker-fields",
    severity: "error",
    summary: "an OpenShell squad sets no Docker image or network",
    check: (m) =>
      m.sandbox.backend !== "openshell"
        ? []
        : (["image", "network"] as const).flatMap((field) =>
            m.sandbox[field]
              ? [
                  {
                    path: `sandbox.${field}`,
                    message: "Sandbox image and network are Docker settings. OpenShell ignores them.",
                    fix: "remove the field, or set sandbox.backend to docker",
                  },
                ]
              : [],
          ),
  },
  {
    code: "openshell-policy-missing",
    severity: "warn",
    summary: "the configured OpenShell host policy file exists on disk",
    check: (m, ctx) => {
      if (ctx.hostConfig === undefined || !usesOpenShell(m, ctx.hostConfig)) return [];
      const policy = openshellPlugin(ctx.hostConfig).policy;
      if (!policy) return ctx.openshellPolicyExists === false ? [{
        path: "sandbox.backend",
        message: "No OpenShell creation policy is configured. Provisioning will generate a no-network baseline.",
        fix: CREATION_POLICY_FIX,
      }] : [];
      if (ctx.openshellPolicyUnreadable) {
        return [
          {
            path: "sandbox.backend",
            message: `OpenShell policy file ${policy} could not be read (${ctx.openshellPolicyUnreadable}).`,
            fix: "let the gateway's user read the configured policy file",
          },
        ];
      }
      if (ctx.openshellPolicyExists !== false) return [];
      return [
        {
          path: "sandbox.backend",
          message: `OpenShell policy file ${policy} does not exist on disk.`,
          fix: CREATION_POLICY_FIX,
        },
      ];
    },
  },
  {
    code: "openshell-policy-invalid",
    severity: "error",
    summary: "the OpenShell creation policy denies network access and passes offline lint",
    check: (m, ctx) => {
      if (ctx.hostConfig === undefined || !usesOpenShell(m, ctx.hostConfig)) return [];
      if (ctx.openshellCreationPolicyError) return [{
        path: "sandbox.backend",
        message: ctx.openshellCreationPolicyError,
        fix: CREATION_POLICY_FIX,
      }];
      const err = ctx.openshellPolicyLintError?.trim();
      if (!err) return [];
      return [
        {
          path: "sandbox.backend",
          message: `OpenShell policy failed lint: ${err}`,
          fix: "correct the configured policy file and validate it with openshell policy lint",
        },
      ];
    },
  },
  {
    code: "openshell-policy-not-baseline",
    severity: "warn",
    summary: "new OpenShell sandboxes start on the no-network baseline policy",
    check: (m, ctx) => {
      if (ctx.hostConfig === undefined || !usesOpenShell(m, ctx.hostConfig)) return [];
      const policy = openshellPlugin(ctx.hostConfig).policy;
      const baseline = ctx.openshellBaselinePath;
      if (ctx.openshellCreationPolicyError || !policy || !baseline || path.resolve(policy) === path.resolve(baseline)) return [];
      return [
        {
          path: "sandbox.backend",
          message: `New OpenShell sandboxes use the custom creation policy at ${policy}. It must deny network access until the member policy is applied.`,
          fix: `set plugins.entries.openshell.config.policy to ${baseline}`,
        },
      ];
    },
  },
  {
    code: "openshell-policy-unapplied",
    severity: "warn",
    summary: "every member's OpenShell policy is applied to its sandbox",
    check: (m, ctx) => {
      const failures = ctx.openshellUnapplied ?? [];
      if (!failures.length) return [];
      const agentIds = new Set([
        ...listFirstClassMembers(m).map((member) => member.id),
        ...m.ephemerals.map((ephemeral) => backingAgentId(m.id, ephemeral.id)),
      ]);
      return failures
        .filter((failure) => agentIds.has(failure.agentId))
        .map((failure) => ({
          path: "sandbox.backend",
          message: `${failure.agentId}'s OpenShell policy is not applied to ${failure.sessionKey}: ${failure.error}. Its sandboxed commands are blocked.`,
          fix: `openclaw clawsquads openshell-policy --squad ${m.id} --apply`,
        }));
    },
  },
  {
    code: "sandbox-worker-tools",
    severity: "warn",
    summary: "a sandboxed member's sandbox allows the Workboard worker tools",
    check: (m, ctx) => {
      if (ctx.hostConfig === undefined) return [];
      return listFirstClassMembers(m).flatMap((member) => {
        if (!hostSandboxFacts(ctx.hostConfig, member.id).sandboxed) return [];
        const { missing, denied } = workerToolGaps(ctx.hostConfig, member.id);
        if (!missing.length) return [];
        return [
          {
            path: `members.${member.id}`,
            message: `${member.id} runs in a sandbox on this gateway, and that sandbox is missing required Workboard worker tools (${missing.join(", ")}), so ${member.id} cannot finish its own cards.`,
            fix: denied.length ? `review the host deny rules for ${denied.join(", ")}; setup respects those rules` : "clawsquads up",
          },
        ];
      });
    },
  },
];
