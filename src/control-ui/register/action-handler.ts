import { formatErrorMessage } from "openclaw/plugin-sdk/error-runtime";
import fs from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { mutateConfigFile } from "openclaw/plugin-sdk/config-mutation";
import { trophiesWon } from "../data/stores/camp-store.js";
import { expireGuard } from "../data/live-data.js";
import { listWorkflows, type SquadManifest } from "../../manifest/squad-manifest.js";
import { compareWorkflowEngines, defaultWorkflowEngineRegistry } from "../../workflow/adapters/index.js";
import type { SquadEntry } from "../../squad/squad-registry.js";
import { runPanelAction } from "../panel/panel-actions.js";
import { isManifestHistoryAction } from "../panel/panel-actions/history-actions.js";
import { listConfiguredMcpServers, runMcpProfilePreview, runMcpServerProbe } from "../../actions/mcp-actions.js";
import { isVoiceAction, runVoiceAction } from "../voice/voice-actions.js";
import { liveSwapRefusal } from "../../host/gateway-active-work.js";
import { listHostModelsFull } from "../../squad/health/squad-doctor.js";
import { generateSquadOpenShellPolicies } from "../../host/openshell/openshell-policy.js";
import { ASYNC_PANEL_ACTIONS, MAX_EDIT_BODY_BYTES } from "./constants.js";
import { syncSquadMemberDocs } from "../../profiles/member/member-sync.js";
import { asRecord, fail, handlerError } from "../../values.js";
import { answerFailure, denyNonce, json, readPanelPost } from "./http-helpers.js";
import { answerSquadlessAction } from "./squadless-actions.js";
import type { PanelActionBody, PanelActionReply, PanelRouteContext, RouteHandler } from "./types.js";

const BOARD_WRITE_ACTIONS = new Set([
  "assign", "card-start", "card-approve", "card-retry", "card-return", "review-run", "review-discard", "dispatch",
  "workflow-start", "workflow-approve", "workflow-lobster-run", "workflow-lobster-resume",
  "workflow-engine-run", "workflow-engine-resume", "dashboard-design", "skin-design", "avatar-pack-design",
]);

export function createActionPostHandler(ctx: PanelRouteContext): RouteHandler {
  const { deps, registry, scope, nonces, camp, getLive } = ctx;

  return async (req, res) => {
    const post = await readPanelPost<PanelActionBody>(req, res, MAX_EDIT_BODY_BYTES);
    if (!post) return true;
    const { cors, body: parsed } = post;
    // Only the fixture server injects this profile. It has no authority to list host paths,
    // change settings, create jobs or start squads. Refuse before consuming the nonce.
    if (deps.runtimeProfile === "preview") {
      const plan = parsed?.action === "squad-up" && (parsed.args as { confirm?: unknown } | null)?.confirm === false;
      if (parsed?.async || (parsed?.action !== "inference-status" && !plan)) {
        if (parsed?.action === "browse-dir") {
          json(res, 200, cors, fail("Host folders are unavailable in preview."));
        } else {
          json(res, 422, cors, { ok: false, errors: ["Preview: nothing is changed."] });
        }
        return true;
      }
    }
    if (await answerSquadlessAction(ctx, parsed, res, cors)) return true;
    // The nonce is checked first, by peek (not spent yet): a request with no valid nonce learns
    // nothing about which squad ids this install serves. The squad lookup runs second, and still
    // does not spend the nonce on an unknown squad — the operator can retry with the same nonce
    // once the request names a real squad — so it is consumed only on the path that uses it.
    const bodyNonce = typeof parsed.nonce === "string" ? parsed.nonce : undefined;
    if (!bodyNonce || !nonces.peek(scope(), bodyNonce)) {
      return denyNonce(res, cors);
    }
    const entry = typeof parsed.squad === "string" ? registry.get(parsed.squad) : undefined;
    if (!entry?.manifest) {
      json(res, 409, cors, fail("unknown squad"));
      return true;
    }
    if (parsed.action === "mcp-profile-preview") {
      const args = parsed.args && typeof parsed.args === "object" ? parsed.args as Record<string, unknown> : {};
      const result = runMcpProfilePreview(args);
      json(res, result.ok ? 200 : 422, cors, result);
      return true;
    }
    if (parsed.action === "mcp-servers-list") {
      const hostConfig = (deps.readHostConfig ?? (() => deps.hostConfig))();
      const squadMemberIds = [entry.manifest.coordinator.id, ...entry.manifest.specialists.map((s) => s.id)];
      const servers = listConfiguredMcpServers(hostConfig, squadMemberIds);
      const pluginGroups: Array<{ id: string; label: string; toolCount: number; tools: string[] }> = [];
      if (ctx.directGateway) {
        const catalog = await ctx.directGateway<{ groups?: unknown }>(
          "tools.catalog",
          { agentId: entry.manifest.coordinator.id },
          { fallbackToCli: false, timeoutMs: 3000 },
        ).catch(() => null);
        const groups = Array.isArray(catalog?.groups) ? catalog.groups : [];
        for (const raw of groups) {
          const group = asRecord(raw);
          if (!group || group.source !== "plugin" || !Array.isArray(group.tools)) continue;
          const tools = group.tools
            .map((t) => (typeof asRecord(t)?.id === "string" ? String(asRecord(t)!.id) : ""))
            .filter(Boolean);
          if (tools.length < 8) continue;
          const id = typeof group.id === "string" ? group.id : "plugin";
          const label = typeof group.label === "string" ? group.label : id;
          pluginGroups.push({ id, label, toolCount: tools.length, tools });
        }
        pluginGroups.sort((a, b) => b.toolCount - a.toolCount || a.label.localeCompare(b.label));
      }
      json(res, 200, cors, { ok: true, servers, pluginGroups });
      return true;
    }
    if (parsed.action === "mcp-server-probe") {
      const args = parsed.args && typeof parsed.args === "object" ? parsed.args as Record<string, unknown> : {};
      const hostConfig = (deps.readHostConfig ?? (() => deps.hostConfig))();
      const result = await runMcpServerProbe(args, hostConfig);
      json(res, result.ok ? 200 : 422, cors, result);
      return true;
    }
    if (parsed.action === "workflow-engine-compare") {
      // Read-only engine comparison: verified by nonces.peek() above without consuming the write
      // nonce or rebuilding the full snapshot.
      const args = parsed.args && typeof parsed.args === "object" ? parsed.args as Record<string, unknown> : {};
      const workflowId = typeof args.workflowId === "string" ? args.workflowId.trim() : "";
      if (!workflowId) {
        json(res, 422, cors, fail("workflow-engine-compare needs workflowId"));
        return true;
      }
      const workflow = listWorkflows(entry.manifest).find((wf) => wf.id === workflowId);
      if (!workflow) {
        json(res, 422, cors, fail(`no workflow ${JSON.stringify(workflowId)} in squad ${entry.manifest.id}`));
        return true;
      }
      const hostConfig = (deps.readHostConfig ?? (() => deps.hostConfig))();
      const report = compareWorkflowEngines(entry.manifest, workflow, defaultWorkflowEngineRegistry, hostConfig);
      json(res, 200, cors, { ok: true, ...report });
      return true;
    }
    if (parsed.action === "camp-seen") {
      // The open tab's ping, at most once a minute: it saves the bosses beaten since the last one
      // and, from a tab in view, the squad's last-seen time. The page keeps its nonce.
      const seenArgs = parsed.args && typeof parsed.args === "object" ? parsed.args as Record<string, unknown> : {};
      if (seenArgs.inView === true) await camp.seen(entry.manifest.id, Date.now());
      const seenLive = await getLive(entry.manifest);
      if (seenLive.cards.ok) await camp.award(entry.manifest.id, trophiesWon(seenLive.cards.data.list));
      json(res, 200, cors, { ok: true });
      return true;
    }
    return answerSquadAction(ctx, parsed, entry, entry.manifest, bodyNonce, res, cors);
  };
}

type SquadAction = {
  parsed: PanelActionBody;
  entry: SquadEntry;
  current: SquadManifest;
  manifestPath: string;
  args: Record<string, unknown>;
  workflowRequest: string | undefined;
  getManifest: () => SquadManifest | null;
  inManifestOrder: <T>(write: () => Promise<T>) => Promise<T>;
};

function squadActionFor(ctx: PanelRouteContext, parsed: PanelActionBody, entry: SquadEntry, current: SquadManifest): SquadAction {
  const { registry, squadWriteMutex } = ctx;
  const manifestPath = entry.path;
  const getManifest = () => registry.get(entry.id)?.manifest ?? null;
  const args = parsed.args && typeof parsed.args === "object" ? parsed.args as Record<string, unknown> : {};
  const workflowId = typeof args.workflowId === "string" ? args.workflowId.trim() : "";
  const workflowAction = parsed.action === "workflow-start" || parsed.action === "workflow-approve" || parsed.action === "workflow-grade";
  // Engines supply their own inputs and approval handles. Join only identical requests,
  // independent of the order in which clients serialize object fields.
  const workflowRequest = workflowId && workflowAction
    ? JSON.stringify([entry.id, parsed.action, { ...args, workflowId }], (_key, value: unknown) => {
        const fields = asRecord(value);
        return fields ? Object.fromEntries(Object.keys(fields).sort().map(key => [key, fields[key]])) : value;
      })
    : undefined;
  // Separate tabs can edit different members of the same manifest. Each write runs exclusively
  // per squad (shared with the manifest route), so separate squads never block each other.
  const inManifestOrder = <T>(write: () => Promise<T>): Promise<T> =>
    squadWriteMutex.runExclusive(entry.id, write);
  return { parsed, entry, current, manifestPath, args, workflowRequest, getManifest, inManifestOrder };
}

async function performSquadAction(ctx: PanelRouteContext, action: SquadAction, boardWrite: boolean) {
  const { deps, run, registry, workflowProposals, workshop, readAgentSkills, squadUp, ledger, mkdir, identitySet, createCard, createLinkedCard, upsertBoardAction, getLive, writeManifest, nativeVoiceSetup, ownRootRequests, workflowRunFlight } = ctx;
  const { parsed, current, manifestPath, workflowRequest, getManifest, inManifestOrder } = action;
  const executeVoice = () =>
    inManifestOrder(async () => {
      const latest = getManifest();
      if (!latest) return { ok: false as const, errors: ["This squad is no longer available"] };
      const result = await runVoiceAction({ manifest: latest, manifestPath, writeManifest, native: nativeVoiceSetup }, parsed.action, parsed.args);
      if (result.ok && (parsed.action === "voice-set" || parsed.action === "voice-clear")) registry.invalidate();
      return result;
    });
  const getLiveCards = async () => {
    const live = await getLive(current);
    return live.cards.ok ? live.cards.data.list.map((c) => ({ id: c.id, title: c.title, status: c.status, ...(c.workspacePath ? { workspacePath: c.workspacePath } : {}) })) : [];
  };
  const executePanel = () =>
    runPanelAction(
      {
        run,
        callGateway: ctx.directGateway,
        resolveWorkflowPrompt: ctx.directGateway && (async (id, approved) => {
          await ctx.directGateway!("approval.resolve", { kind: "plugin", id, decision: approved ? "allow-once" : "deny" },
            { scopes: ["operator.approvals"], fallbackToCli: false });
        }),
        readAgentSkills,
        readModelCatalog: async (agentId) => {
          if (agentId) return listHostModelsFull(run, { agentId, callGateway: ctx.directGateway });
          const { models } = await ctx.getCatalog(getManifest());
          if (!models.ok) throw new Error(models.reason);
          return models.data;
        },
        getManifest,
        manifestPath,
        identitySet,
        upsertBoard: upsertBoardAction,
        createCard,
        createLinkedCard,
        memoryDir: deps.memoryDir,
        mkdir,
        writeNewFile: (p, content) => fs.writeFile(p, content, { encoding: "utf8", flag: "wx" }),
        getLiveCards,
        workflowProposals,
        workshop,
        squadUp,
        mutateConfig: deps.mutateConfig ?? mutateConfigFile,
        liveSwapRefusal: () => liveSwapRefusal(run, ownRootRequests()),
        registry,
        readHostConfig: deps.readHostConfig ?? (() => deps.hostConfig),
        queueGuardRetry: deps.queueGuardRetry,
        writeManifest,
        ledger,
      },
      parsed.action,
      parsed.args,
    );
  const executeAllow = () =>
    inManifestOrder(async () => {
      const allowed = await executePanel();
      if (allowed.ok && (parsed.action === "openshell-revoke" || allowed.scope === "always")) registry.invalidate();
      return allowed;
    });
  const executeIdentity = () =>
    inManifestOrder(async () => {
      const saved = await executePanel();
      if (saved.ok && parsed.action === "set-identity") {
        registry.invalidate();
        ctx.expireCatalog();
        const latest = getManifest() ?? current;
        const { failures } = await syncSquadMemberDocs(latest, () => ctx.deps.readHostConfig?.() ?? ctx.deps.hostConfig);
        if (failures.length) {
          for (const failure of failures) ctx.warn(`clawsquads: member docs not updated: ${failure}`);
          return { ...saved, warnings: failures.map((failure) => `Saved. Member docs not updated: ${failure}`) };
        }
      } else if (parsed.action === "model-suggest-apply") {
        registry.invalidate();
        ctx.expireCatalog();
        ctx.expireLive(current);
      } else if (saved.ok) {
        registry.invalidate();
      }
      return saved;
    });
  // Keep guide-card lookup and creation together across confirmations from separate tabs.
  if (parsed.action === "library-setup" && action.args.confirm === true) return inManifestOrder(executePanel);
  return isVoiceAction(parsed.action)
    ? await executeVoice()
    : parsed.action === "openshell-allow" || parsed.action === "openshell-revoke"
      ? await executeAllow()
      : parsed.action === "set-identity" || isManifestHistoryAction(parsed.action) || parsed.action === "workshop-item-apply" || parsed.action === "model-suggest-apply"
        ? await executeIdentity()
        : parsed.action === "remove-squad" || parsed.action === "workshop-item-discard"
          ? await inManifestOrder(executePanel)
          : workflowRequest
            ? (await workflowRunFlight.run(workflowRequest, () =>
                parsed.action === "workflow-grade" ? executePanel() : inManifestOrder(executePanel),
              )).value
            : boardWrite ? await inManifestOrder(executePanel) : await executePanel();
}

async function executeSquadAction(ctx: PanelRouteContext, action: SquadAction): Promise<PanelActionReply> {
  const { deps, registry, scope, expireWorkshop, expireAgentSkills, lastSquad, nonces, readTokens, expireLive, expireLibrary, stamp, snapshotFor } = ctx;
  const { parsed, current, manifestPath, args, getManifest } = action;
  const boardWrite = typeof parsed.action === "string" && BOARD_WRITE_ACTIONS.has(parsed.action);
  const result = await performSquadAction(ctx, action, boardWrite).finally(() => {
    if (boardWrite) {
      ctx.expireBoard(current);
      deps.checkBoard?.(current.id);
    }
  });
  if (!result.ok && isManifestHistoryAction(parsed.action)) {
    // A refused undo, restore or version raise answers like a refused save: with the squad as it is.
    registry.invalidate();
    const asItIs = getManifest() ?? current;
    const snapshot = stamp(await snapshotFor({ manifest: asItIs, manifestPath }));
    return { status: 409, body: { ok: false, code: "conflict", errors: result.errors, nonce: snapshot.nonce, snapshot } };
  }
  if (!result.ok) {
    // A refused action does not spend the page's capability: mint a fresh nonce so the same
    // page can retry without a reload, same as the manifest-edit route.
    const again = nonces.mint(scope());
    return { status: 422, body: {
      ok: false, errors: result.errors, nonce: again,
      ...(result.sessionKey ? { sessionKey: result.sessionKey } : {}),
      ...(result.reviewRequired ? { reviewRequired: true } : {}),
    } };
  }
  if (typeof result.reviewError === "string") {
    ctx.warn(`clawsquads: could not record the Workboard review: ${result.reviewError}`);
    delete result.reviewError;
  }
  // The action changed the squad (cards, members, config): the next live read must be built after it.
  if (!boardWrite) expireLive(current);
  if (parsed.action === "clip-create" || parsed.action === "library-setup" || parsed.action === "memory-forget") expireLibrary(current);
  const guardEdit = parsed.action === "openshell-allow" || parsed.action === "openshell-revoke";
  if (guardEdit && deps.readGuard) expireGuard(deps.readGuard, current.id);
  if ((parsed.action === "openshell-allow" && result.scope === "always") || parsed.action === "openshell-revoke" || parsed.action === "openshell-policies-apply") {
    const member = guardEdit ? (parsed.args as { member?: string })?.member : undefined;
    const agents = generateSquadOpenShellPolicies(current)
      .filter((policy) => member === undefined || policy.memberId === member)
      .map((policy) => policy.agentId);
    deps.enforcement?.invalidateAgents?.(agents);
  }
  if (parsed.action === "remove-squad") {
    expireWorkshop(current.id);
    const nextEntry = registry.list().find((e) => e.manifest !== null);
    const nextManifest = nextEntry?.manifest ?? null;
    if (nextEntry) await lastSquad.write(nextEntry.id);
    const snapshot = stamp(await snapshotFor({ manifest: nextManifest, manifestPath: nextEntry?.path }));
    return { status: 200, body: { ...result, nonce: snapshot.nonce, snapshot } };
  }
  if (parsed.action === "workshop-teach") {
    const member = typeof args.member === "string" ? args.member.trim() : "";
    if (member) expireAgentSkills(member);
  } else if (parsed.action === "grade-suggestion") {
    if (result.kind === "skill_patch" && typeof result.member === "string" && result.member.trim()) {
      expireAgentSkills(result.member.trim());
    }
    expireWorkshop(current.id);
  } else if (
    isManifestHistoryAction(parsed.action) ||
    parsed.action === "workflow-reject" ||
    parsed.action === "workflow-grade"
  ) {
    expireWorkshop(current.id);
  }
  // Even read-only actions can outlast a save from another tab.
  const snapshot = await snapshotFor({ manifest: getManifest() ?? current, manifestPath });
  const nonce = nonces.mint(scope());
  if (snapshot.configured) {
    snapshot.nonce = nonce;
    snapshot.readToken = readTokens.mint(scope());
  }
  return { status: 200, body: { ...result, nonce, snapshot } };
}

async function answerSquadAction(ctx: PanelRouteContext, parsed: PanelActionBody, entry: SquadEntry, current: SquadManifest, bodyNonce: string, res: ServerResponse, cors: Record<string, string>): Promise<true> {
  const { scope, nonces, jobs } = ctx;
  nonces.consume(scope(), bodyNonce);
  const action = squadActionFor(ctx, parsed, entry, current);
  const { args, workflowRequest } = action;
  try {
    if (parsed.async === true && typeof parsed.action === "string" && ASYNC_PANEL_ACTIONS.has(parsed.action)) {
      // A long action the page asked to run as a job (`async: true`) answers `{ jobId }` at once; the page polls `?job=<id>` and the finished
      // job carries exactly what the synchronous reply would have (result, fresh nonce, snapshot).
      const workshop = parsed.action === "workshop-item-apply" || parsed.action === "workshop-item-discard";
      const jobKey = workflowRequest ?? JSON.stringify([entry.id, parsed.action, workshop ? [args.id, args.digest] : args]);
      let jobArgs = parsed.args;
      if (parsed.action === "grade-suggestion") {
        const gradeId = typeof args.gradeId === "string" ? args.gradeId.trim() : "";
        const grade = gradeId ? ctx.ledger.getWorkflowGrade(gradeId) : undefined;
        jobArgs = { ...args, workflowId: grade?.squad === entry.id ? grade.workflow : undefined };
      }
      const started = jobs.start(scope(), jobKey, parsed.action, jobArgs, async () => {
        try {
          const { status, body } = await executeSquadAction(ctx, action);
          if (status === 200) return { ok: true, result: body };
          const errors = Array.isArray(body.errors) ? (body.errors as unknown[]).map(String) : [];
          return { ok: false, errors: errors.length ? errors : ["refused"], result: body };
        } catch (error) {
          ctx.warn(`clawsquads: The action did not finish: ${formatErrorMessage(error)}`);
          return { ok: false, errors: [handlerError("The action did not finish", error)], result: { nonce: nonces.mint(scope()) } };
        }
      }, entry.id);
      json(res, 202, cors, { ok: true, jobId: started.job.id, existing: started.existing, startedAt: started.job.startedAt, nonce: nonces.mint(scope()) });
      return true;
    }
    const { status, body } = await executeSquadAction(ctx, action);
    json(res, status, cors, body);
    return true;
  } catch (error) {
    // Handlers never throw a stack at the caller: a 500 carries one plain sentence, and the log the message.
    return answerFailure(res, cors, ctx.warn, "The action did not finish", error, { nonce: nonces.mint(scope()) });
  }
}
