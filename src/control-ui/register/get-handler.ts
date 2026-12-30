import { buildControlUiSessionPath } from "openclaw/plugin-sdk/session-discussion";
import { trophiesWon, type Trophy } from "../data/stores/camp-store.js";
import { createDefaultReadSkillFile } from "../data/catalog.js";
import { scanAgentEphemerals, scanAllWorkspaceEphemerals } from "../data/ephemeral-scan.js";
import type { AvatarResolution } from "../identity/identity-avatar.js";
import { cardActivity, liveCardRecord, type LiveData } from "../data/live-data.js";
import { readRecordView, readRecordsView, readRunReport } from "../data/views/records-data.js";
import { readSwarmOverview, readSwarmScreenshot } from "../data/views/swarm-data.js";
import { renderWorkshopView } from "../data/views/workshop-view.js";
import { readSharedFile } from "../library/library-data.js";
import { resolveDashboard, selectEnabledDashboards, type ResolvedDashboard } from "../panel/dashboards.js";
import type { PanelSnapshot } from "../panel/panel-data.js";
import { renderPanelHtml } from "../panel/panel-html.js";
import { viewSquadProposals } from "../../squad/proposals/squad-proposals.js";
import type { PendingWorkflowView } from "../../workflow/workflow-proposals.js";
import { cardDetail, lastAssistantAnswer } from "./card-detail.js";
import { manifestHistoryView } from "../data/views/manifest-history-view.js";
import { skillChangeView } from "../data/views/skill-change-view.js";
import { guardRead } from "./panel-request.js";
import { cliGitPort } from "../../host/git-port.js";
import { computeMemberCardStats, readMemberCardStats } from "../../ledger/member-card-stats.js";
import { listFirstClassMembers } from "../../manifest/squad-manifest.js";
import { manifestReadDigest } from "../../manifest/squad-manifest-file.js";
import { authorizedSharedIds } from "../../squad/squad-registry.js";
import { backingAgentId, hasEphemeralBacking } from "../../profiles/ephemeral/ephemeral-backing.js";
import { readBranchDiff } from "../../workboard/branch-diff.js";
import { asRecord, asString, fail } from "../../values.js";
import type { PanelRouteContext, RouteHandler } from "./types.js";
import { LIVE_TTL_MS } from "./constants.js";

type AnswerEntry = { sessionKey: string; stamp: string; read: Promise<string | undefined> };
type PickedSquad = ReturnType<PanelRouteContext["select"]>;
type ReadGuard = NonNullable<ReturnType<typeof guardRead>>;
type PanelGetReq = Parameters<RouteHandler>[0];
type PanelGetRes = Parameters<RouteHandler>[1];

const ANSWERS_KEPT = 200;

async function withSeen(ctx: PanelRouteContext, snapshot: PanelSnapshot, squadId: string | undefined): Promise<PanelSnapshot> {
  if (!squadId || snapshot.configured === false) return snapshot;
  const { seenAt } = await ctx.camp.read(squadId);
  if (seenAt !== undefined) snapshot.seenAt = seenAt;
  return snapshot;
}

async function handleLibraryGet(ctx: PanelRouteContext, read: ReadGuard, url: URL, picked: PickedSquad): Promise<true> {
  const manifest = picked.entry?.manifest ?? null;
  if (!manifest) return read.json(200, { configured: false, reason: ctx.reasonFor(picked) ?? "no squad", squads: ctx.items() });
  const fileName = url.searchParams.get("file");
  if (fileName !== null) {
    const result = await readSharedFile(manifest.sharedDir, fileName, manifest);
    return read.json(result.ok ? 200 : 400, result);
  }
  const pagePath = url.searchParams.get("page");
  if (pagePath !== null) {
    const result = await ctx.readPage(manifest, pagePath);
    return read.json(result.ok ? 200 : 400, result);
  }
  return read.json(200, await ctx.getLibrary(manifest));
}

async function handleCardGet(ctx: PanelRouteContext, answers: Map<string, AnswerEntry>, read: ReadGuard, cardId: string, picked: PickedSquad): Promise<true> {
  const manifest = picked.entry?.manifest ?? null;
  if (!manifest) return read.json(200, fail(ctx.reasonFor(picked) ?? "no squad"));
  const live = await ctx.getLive(manifest);
  const card = liveCardRecord(live, cardId);
  if (!live.cards.ok || live.cards.data.boardId !== manifest.id || !card) {
    return read.json(404, fail(`card ${cardId} is not on board ${manifest.id}`));
  }
  const detail = cardDetail(card);
  if (typeof detail.sessionKey === "string") {
    const config = asRecord(ctx.deps.readHostConfig?.() ?? ctx.deps.hostConfig);
    const controlUi = asRecord(asRecord(config?.gateway)?.controlUi);
    const sessionPath = buildControlUiSessionPath({
      namespace: "chat", sessionKey: detail.sessionKey, fallbackAgentId: asString(detail.agentId), exactKey: true,
      basePath: asString(controlUi?.basePath), mainKey: asString(asRecord(config?.session)?.mainKey),
    });
    if (sessionPath) detail.sessionPath = sessionPath;
  }
  if (typeof detail.sessionKey === "string" && (detail.status === "review" || detail.status === "done" || detail.status === "blocked")) {
    const startedAt = typeof detail.startedAt === "number" ? detail.startedAt : undefined;
    const stamp = `${detail.sessionKey}\0${String(detail.status)}\0${String(detail.updatedAt ?? "")}\0${startedAt ?? ""}`;
    const key = JSON.stringify([manifest.id, cardId]);
    let kept = answers.get(key);
    if (kept?.stamp !== stamp) {
      const answer = ctx.callGateway("chat.history", { sessionKey: detail.sessionKey, limit: 30 })
        .then((history) => lastAssistantAnswer(history, startedAt));
      kept = { sessionKey: detail.sessionKey, stamp, read: answer };
      answers.delete(key);
      answers.set(key, kept);
      if (answers.size > ANSWERS_KEPT) answers.delete(answers.keys().next().value!);
    }
    try {
      const answer = await kept.read;
      if (answer) detail.answer = answer;
      else if (answers.get(key) === kept) answers.delete(key);
    } catch {
      if (answers.get(key) === kept) answers.delete(key);
      detail.answerUnavailable = true;
    }
  }
  return read.json(200, { ok: true, card: detail });
}

async function handleMemberStatsGet(ctx: PanelRouteContext, read: ReadGuard, statsMemberId: string, picked: PickedSquad): Promise<true> {
  const manifest = picked.entry?.manifest ?? null;
  if (!manifest) return read.json(200, fail(ctx.reasonFor(picked) ?? "no squad"));
  const id = statsMemberId.trim();
  const isFirstClass = listFirstClassMembers(manifest).some((m) => m.id === id);
  const eph = manifest.ephemerals.find((e) => e.id === id);
  if (!isFirstClass && !eph) return read.json(404, fail(`member ${id} is not on squad ${manifest.id}`));
  const backingId = eph && hasEphemeralBacking(eph) ? backingAgentId(manifest.id, eph.id) : undefined;
  const cardMemberId = eph ? backingId : id;
  let recentCards: Array<{ id: string; title: string; status: string; updatedAt: number }> = [];
  if (cardMemberId) {
    try {
      const live = await ctx.getLive(manifest);
      if (live.cards.ok) {
        recentCards = live.cards.data.list
          .filter((c) => c.agentId === cardMemberId)
          .slice(0, 5)
          .map((c) => ({ id: c.id, title: c.title, status: c.status, updatedAt: c.updatedAt }));
      }
    } catch {
      // Best-effort recent cards; ledger stats still return cleanly.
    }
  }
  const input = { memberId: id, squadId: manifest.id, ...(backingId ? { backingId } : {}), ...(eph ? { isEphemeral: true } : {}), recentCards };
  if (ctx.ledger.unavailable) {
    const stats = computeMemberCardStats({ ...input, runs: [], agentRuns: [], reviews: [], denials: [] });
    return read.json(200, { ok: true, stats, ledgerUnavailable: ctx.ledger.unavailable });
  }
  return read.json(200, { ok: true, stats: readMemberCardStats(ctx.ledger, input) });
}

async function handleLiveGet(ctx: PanelRouteContext, read: ReadGuard, url: URL, picked: PickedSquad): Promise<true> {
  const manifest = picked.entry?.manifest ?? null;
  let body: (LiveData & { servedAt: number; refreshAfterMs: number; dashboards: ResolvedDashboard[]; workflowProposals: PendingWorkflowView[];
    authorizedSharedMembers: string[]; voices: Awaited<ReturnType<PanelRouteContext["getVoices"]>>; trophies: Trophy[] }) |
    { configured: false; reason: string; squads: ReturnType<PanelRouteContext["items"]> };
  if (manifest) {
    const [live, extras] = await Promise.all([ctx.getLive(manifest, url.searchParams.get("refresh") === "1"), ctx.getLiveExtras(manifest)]);
    const dashboards: ResolvedDashboard[] = selectEnabledDashboards(manifest, extras.defs).map((d) =>
      resolveDashboard(d, extras.dashboardSnapshot, live),
    );
    const trophies = live.cards.ok ? await ctx.camp.shelf(manifest.id, trophiesWon(live.cards.data.list)) : (await ctx.camp.read(manifest.id)).trophies;
    const servedAt = Date.now();
    const refreshAfterMs = Math.max(0, LIVE_TTL_MS - (servedAt - live.at));
    body = {
      ...live, servedAt, refreshAfterMs,
      ...(ctx.deps.runActivity ? { activity: cardActivity(live, ctx.deps.runActivity()) } : {}),
      dashboards, voices: extras.voices,
      workflowProposals: await ctx.workflowProposalsFor(manifest),
      authorizedSharedMembers: authorizedSharedIds(ctx.registry, manifest),
      trophies,
    };
  } else {
    body = { configured: false, reason: ctx.reasonFor(picked) ?? "no squad", squads: ctx.items() };
  }
  return read.json(200, body);
}

async function handleRecordsGet(ctx: PanelRouteContext, read: ReadGuard, url: URL, picked: PickedSquad): Promise<true> {
  const manifest = picked.entry?.manifest ?? null;
  if (!manifest) return read.json(200, fail(ctx.reasonFor(picked) ?? "no squad"));
  if (ctx.ledger.unavailable) return read.json(200, fail(`The ledger is not available: ${ctx.ledger.unavailable}`));
  const sources = {
    ledger: ctx.ledger,
    run: ctx.run,
    callGateway: ctx.directGateway,
    readHostConfig: () => ctx.deps.readHostConfig?.() ?? ctx.deps.hostConfig,
    openclawWorkboard: ctx.deps.host?.workboard,
    now: Date.now,
    nameOf: (member: string) => ctx.hostIdentity(member)?.name ?? member,
  };
  const reportWorkflow = url.searchParams.get("report");
  if (reportWorkflow !== null) {
    const report = await readRunReport(sources, manifest, reportWorkflow, Number(url.searchParams.get("run")));
    return read.json(report.ok ? 200 : 404, report);
  }
  const recordId = url.searchParams.get("record");
  if (recordId === null) return read.json(200, await readRecordsView({ ...sources, modelLocality: ctx.modelLocality() }, manifest));
  const view = await readRecordView(sources, manifest, recordId);
  return read.json(view.ok ? 200 : 404, view);
}

async function handleScanGet(ctx: PanelRouteContext, read: ReadGuard, url: URL, picked: PickedSquad): Promise<true> {
  const manifest = picked.entry?.manifest ?? null;
  if (!manifest) return read.json(200, { configured: false, reason: ctx.reasonFor(picked) ?? "no squad", squads: ctx.items() });
  const agentId = url.searchParams.get("agent");
  const scanDeps = { run: ctx.run, readAgentSkills: ctx.readAgentSkills, readFile: createDefaultReadSkillFile() };
  if (url.searchParams.get("async") === "1" && (agentId === null || agentId === "")) {
    const started = ctx.jobs.start(ctx.scope(), `${manifest.id}\0scan-ephemerals`, "scan-ephemerals", undefined, async (progress) => ({
      ok: true,
      result: await scanAllWorkspaceEphemerals(manifest, { ...scanDeps, progress }),
    }), manifest.id);
    return read.json(202, { ok: true, jobId: started.job.id, existing: started.existing, startedAt: started.job.startedAt });
  }
  const scan = agentId !== null && agentId !== ""
    ? await scanAgentEphemerals(manifest, agentId, scanDeps)
    : await scanAllWorkspaceEphemerals(manifest, scanDeps);
  return read.json(200, scan);
}

async function handleAvatarGet(ctx: PanelRouteContext, res: PanelGetRes, read: ReadGuard, avatarMemberId: string, picked: PickedSquad): Promise<true> {
  const manifest = picked.entry?.manifest ?? null;
  const manifestPath = picked.entry?.path;
  if (manifest === null || manifestPath === undefined) return read.json(400, fail("member"));
  let resolution: AvatarResolution;
  try {
    resolution = await ctx.resolveAvatar({ manifest, manifestPath, memberId: avatarMemberId });
  } catch {
    return read.json(400, fail("member"));
  }
  if (resolution.kind === "bytes") {
    const isSvg = resolution.mime.toLowerCase().includes("svg");
    res.writeHead(200, {
      ...read.cors,
      "content-type": resolution.mime,
      "x-content-type-options": "nosniff",
      ...(isSvg
        ? {
            "content-security-policy": "sandbox; default-src 'none'",
            "content-disposition": "attachment",
          }
        : {}),
      "content-length": String(resolution.body.length),
      "cache-control": "private, max-age=60",
    });
    res.end(resolution.body);
    return true;
  }
  if (resolution.kind === "url") return read.json(200, { url: resolution.url });
  return read.json(404, fail(resolution.reason));
}

async function dispatchPanelQuery(
  ctx: PanelRouteContext,
  git: ReturnType<typeof cliGitPort>,
  answers: Map<string, AnswerEntry>,
  req: PanelGetReq,
  res: PanelGetRes,
  url: URL,
  picked: PickedSquad,
): Promise<boolean> {
  const manifest = picked.entry?.manifest ?? null;
  const manifestPath = picked.entry?.path;
  const guard = () => guardRead(ctx, req, res, url);

  if (url.searchParams.get("library") === "1") {
    const read = guard(); return !read || handleLibraryGet(ctx, read, url, picked);
  }
  const cardId = url.searchParams.get("card");
  if (cardId !== null) {
    const read = guard(); return !read || handleCardGet(ctx, answers, read, cardId, picked);
  }
  const statsMemberId = url.searchParams.get("member-stats");
  if (statsMemberId !== null) {
    const read = guard(); return !read || handleMemberStatsGet(ctx, read, statsMemberId, picked);
  }
  const diffCardId = url.searchParams.get("diff");
  if (diffCardId !== null) {
    const read = guard(); if (!read) return true;
    if (!manifest) return read.json(200, fail(ctx.reasonFor(picked) ?? "no squad"));
    if (ctx.ledger.unavailable) return read.json(200, fail(`The ledger is not available: ${ctx.ledger.unavailable}`));
    const row = ctx.ledger.listCardBranches({ squad: manifest.id, cardId: diffCardId })[0];
    if (!row || row.state === "merged" || row.state === "discarded" || row.state === "discarding") {
      return read.json(404, fail(`card ${diffCardId} has no branch waiting on squad ${manifest.id}`));
    }
    const diff = await readBranchDiff(git, row);
    return diff.ok ? read.json(200, { ok: true, diff: diff.value }) : read.json(502, fail(...diff.errors));
  }
  if (url.searchParams.get("live") === "1") {
    const read = guard(); return !read || handleLiveGet(ctx, read, url, picked);
  }
  if (url.searchParams.get("catalog") === "1") {
    const read = guard(); if (!read) return true;
    const catalog = await ctx.getCatalog(manifest);
    const squadProposals = await viewSquadProposals(ctx.squadProposalStore, {
      registry: ctx.registry, run: ctx.run, hostConfig: ctx.deps.readHostConfig ? ctx.deps.readHostConfig() : ctx.deps.hostConfig,
    });
    return read.json(200, { ...catalog, squadProposals });
  }
  if (url.searchParams.get("record") !== null || url.searchParams.get("report") !== null || url.searchParams.get("records") === "1") {
    const read = guard(); return !read || handleRecordsGet(ctx, read, url, picked);
  }
  if (url.searchParams.get("workshop") === "1") {
    const read = guard(); if (!read) return true;
    if (!manifest) return read.json(200, fail(ctx.reasonFor(picked) ?? "no squad"));
    return read.json(200, renderWorkshopView(await ctx.getWorkshop(manifest, url.searchParams.get("refresh") === "1"), ctx.workshopMode));
  }
  if (url.searchParams.get("swarm") === "1") {
    const read = guard(); if (!read) return true;
    if (!manifest) return read.json(200, fail(ctx.reasonFor(picked) ?? "no squad"));
    const overview = await readSwarmOverview(manifest, url.searchParams.get("run"));
    res.writeHead(200, { ...read.cors, "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store" });
    res.end(JSON.stringify(overview));
    return true;
  }
  const swarmShot = url.searchParams.get("swarmShot");
  if (swarmShot !== null) {
    const read = guard(); if (!read) return true;
    if (!manifest) return read.json(400, fail(ctx.reasonFor(picked) ?? "no squad"));
    const shot = await readSwarmScreenshot(manifest.sharedDir, swarmShot);
    if (!shot.ok) return read.json(shot.status, fail(...shot.errors));
    res.writeHead(200, { ...read.cors, "content-type": shot.mime, "x-content-type-options": "nosniff", "content-length": String(shot.body.length), "cache-control": "private, max-age=60" });
    res.end(shot.body);
    return true;
  }
  if (url.searchParams.get("doctor") === "1") {
    const read = guard();
    if (!read) return true;
    return read.json(200, {
      manifestDigest: manifest ? manifestReadDigest(manifest) : undefined,
      doctor: manifest ? await ctx.doctorFor(manifest, { withSync: true }) : [],
    });
  }
  if (url.searchParams.get("skillChanges") === "1") {
    const read = guard(); if (!read) return true;
    const view = manifest
      ? await skillChangeView(ctx.callGateway, manifest, url.searchParams.get("member") ?? "", url.searchParams.get("skill") ?? "", url.searchParams.get("change"))
      : fail(ctx.reasonFor(picked) ?? "no squad");
    return read.json(view.ok ? 200 : 404, view);
  }
  if (url.searchParams.get("history") === "1") {
    const read = guard(); if (!read) return true;
    const view = manifestPath ? await manifestHistoryView(manifestPath, url.searchParams.get("rev")) : fail("no squad");
    return read.json(view.ok ? 200 : 404, view);
  }
  const jobId = url.searchParams.get("job");
  if (jobId !== null) {
    const read = guard(); if (!read) return true;
    const job = ctx.jobs.get(ctx.scope(), jobId, manifest?.id);
    return read.json(job ? 200 : 404, job ? { ok: true, ...job } : { ...fail("that job is gone (the gateway restarted or it expired)"), state: "failed" });
  }
  if (url.searchParams.get("scan") === "ephemerals") {
    const read = guard(); return !read || handleScanGet(ctx, read, url, picked);
  }
  const avatarMemberId = url.searchParams.get("avatar");
  if (avatarMemberId !== null) {
    const read = guard(); return !read || handleAvatarGet(ctx, res, read, avatarMemberId, picked);
  }
  if (url.searchParams.get("snapshot") === "1") {
    const read = guard(); if (!read) return true;
    const snapshot = ctx.stamp(await ctx.snapshotFor({ manifest, manifestPath, reason: ctx.reasonFor(picked), unknownSquad: picked.unknown }));
    await withSeen(ctx, snapshot, manifest?.id);
    if (picked.entry && url.searchParams.get("squad")) await ctx.lastSquad.write(picked.entry.id);
    return read.json(200, snapshot);
  }
  return false;
}

export function createPanelGetHandler(ctx: PanelRouteContext) {
  const git = cliGitPort();
  const answers = new Map<string, AnswerEntry>();
  const invalidateAnswers = (sessionKey?: string) => {
    for (const [key, answer] of answers) {
      if (!sessionKey || answer.sessionKey === sessionKey) answers.delete(key);
    }
  };
  const handler: RouteHandler = async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const picked = ctx.select(url.searchParams.get("squad"));
    if (await dispatchPanelQuery(ctx, git, answers, req, res, url, picked)) return true;
    const asked = url.searchParams.get("squad");
    const showProblems = url.searchParams.get("squad-problems") === "1";
    const remembered = !showProblems && !asked ? ctx.select(await ctx.lastSquad.read()) : undefined;
    const page = remembered?.entry ? remembered : picked;
    const pageManifest = showProblems ? null : page.entry?.manifest ?? null;
    const snapshot = ctx.stamp(await ctx.snapshotFor(showProblems
      ? { manifest: null, manifestPath: undefined }
      : { manifest: pageManifest, manifestPath: page.entry?.path, reason: ctx.reasonFor(page), unknownSquad: page.unknown }));
    await withSeen(ctx, snapshot, pageManifest?.id);
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(renderPanelHtml(snapshot));
    return true;
  };
  return Object.assign(handler, { invalidateAnswers });
}
