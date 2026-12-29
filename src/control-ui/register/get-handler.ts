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
import { authorizedSharedIds } from "../../squad/squad-registry.js";
import { backingAgentId, hasEphemeralBacking } from "../../profiles/ephemeral/ephemeral-backing.js";
import { readBranchDiff } from "../../workboard/branch-diff.js";
import { fail } from "../../values.js";
import type { PanelRouteContext, RouteHandler } from "./types.js";
import { LIVE_TTL_MS } from "./constants.js";

export function createPanelGetHandler(ctx: PanelRouteContext) {
  const {
    deps,
    run,
    registry,
    scope,
    items,
    squadProposalStore,
    lastSquad,
    camp,
    jobs,
    resolveAvatar,
    getLive,
    getLiveExtras,
    callGateway,
    getCatalog,
    getLibrary,
    readPage,
    doctorFor,
    workflowProposalsFor,
    workshopMode,
    getWorkshop,
    readAgentSkills,
    directGateway,
    select,
    reasonFor,
    stamp,
    ledger,
    hostIdentity,
    getVoices,
    snapshotFor,
  } = ctx;

  /** Stamps a squad's snapshot with when its tab was last in view; the page's own polls move that time on. */
  const withSeen = async (snapshot: PanelSnapshot, squadId: string | undefined): Promise<PanelSnapshot> => {
    if (!squadId || snapshot.configured === false) return snapshot;
    const { seenAt } = await camp.read(squadId);
    if (seenAt !== undefined) snapshot.seenAt = seenAt;
    return snapshot;
  };

  const git = cliGitPort();
  const answers = new Map<string, { sessionKey: string; stamp: string; read: Promise<string | undefined> }>();
  const ANSWERS_KEPT = 200;
  const invalidateAnswers = (sessionKey?: string) => {
    for (const [key, answer] of answers) {
      if (!sessionKey || answer.sessionKey === sessionKey) answers.delete(key);
    }
  };

  const handler: RouteHandler = async (req, res) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      const picked = select(url.searchParams.get("squad"));
      const manifest = picked.entry?.manifest ?? null;
      const manifestPath = picked.entry?.path;

      if (url.searchParams.get("library") === "1") {
        // Same cross-site proof as `?live=1`: a request carrying an Origin header must present the
        // page's own read token, or it gets nothing — including no CORS headers.
        const read = guardRead(ctx, req, res, url);
        if (!read) return true;
        if (!manifest) return read.json(200, { configured: false, reason: reasonFor(picked) ?? "no squad", squads: items() });
        const fileName = url.searchParams.get("file");
        if (fileName !== null) {
          const result = await readSharedFile(manifest.sharedDir, fileName, manifest);
          return read.json(result.ok ? 200 : 400, result);
        }
        const pagePath = url.searchParams.get("page");
        if (pagePath !== null) {
          const result = await readPage(manifest, pagePath);
          return read.json(result.ok ? 200 : 400, result);
        }
        return read.json(200, await getLibrary(manifest));
      }

      const cardId = url.searchParams.get("card");
      if (cardId !== null) {
        // One card's detail for the BOARD drawer, from the record the live board read already holds:
        // opening a card asks the host nothing. Only a card on this squad's own board resolves.
        const read = guardRead(ctx, req, res, url);
        if (!read) return true;
        const reply = read.json;
        if (!manifest) return reply(200, fail(reasonFor(picked) ?? "no squad"));
        const live = await getLive(manifest);
        // Workflow links can point beyond the latest 200 rows. The scoped record map excludes archived cards.
        const card = liveCardRecord(live, cardId);
        if (!live.cards.ok || live.cards.data.boardId !== manifest.id || !card) {
          return reply(404, fail(`card ${cardId} is not on board ${manifest.id}`));
        }
        const detail = cardDetail(card);
        if (typeof detail.sessionKey === "string" && (detail.status === "review" || detail.status === "done" || detail.status === "blocked")) {
          // A transcript can advance independently of its card.
          const startedAt = typeof detail.startedAt === "number" ? detail.startedAt : undefined;
          const stamp = `${detail.sessionKey}\0${String(detail.status)}\0${String(detail.updatedAt ?? "")}\0${startedAt ?? ""}`;
          const key = JSON.stringify([manifest.id, cardId]);
          let kept = answers.get(key);
          if (kept?.stamp !== stamp) {
            const read = callGateway("chat.history", { sessionKey: detail.sessionKey, limit: 30 })
              .then((history) => lastAssistantAnswer(history, startedAt));
            kept = { sessionKey: detail.sessionKey, stamp, read };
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
        return reply(200, { ok: true, card: detail });
      }

      const statsMemberId = url.searchParams.get("member-stats");
      if (statsMemberId !== null) {
        const read = guardRead(ctx, req, res, url);
        if (!read) return true;
        if (!manifest) return read.json(200, fail(reasonFor(picked) ?? "no squad"));
        const id = statsMemberId.trim();
        const members = listFirstClassMembers(manifest);
        const isFirstClass = members.some((m) => m.id === id);
        const eph = manifest.ephemerals.find((e) => e.id === id);
        if (!isFirstClass && !eph) return read.json(404, fail(`member ${id} is not on squad ${manifest.id}`));
        const backingId = eph && hasEphemeralBacking(eph) ? backingAgentId(manifest.id, eph.id) : undefined;
        const cardMemberId = eph ? backingId : id;
        let recentCards: Array<{ id: string; title: string; status: string; updatedAt: number }> = [];
        if (cardMemberId) {
          try {
            const live = await getLive(manifest);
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
        if (ledger.unavailable) {
          const stats = computeMemberCardStats({
            memberId: id,
            squadId: manifest.id,
            ...(backingId ? { backingId } : {}),
            ...(eph ? { isEphemeral: true } : {}),
            runs: [],
            agentRuns: [],
            reviews: [],
            denials: [],
            recentCards,
          });
          return read.json(200, { ok: true, stats, ledgerUnavailable: ledger.unavailable });
        }
        const stats = readMemberCardStats(ledger, {
          memberId: id,
          squadId: manifest.id,
          ...(backingId ? { backingId } : {}),
          ...(eph ? {
            isEphemeral: true,
            legacyMemberIds: members.filter((member) =>
              (!eph.owner || member.id === eph.owner) && ctx.registry.byMember(member.id)?.id === manifest.id
            ).map((member) => member.id),
          } : {}),
          recentCards,
        });
        return read.json(200, { ok: true, stats });
      }

      const diffCardId = url.searchParams.get("diff");
      if (diffCardId !== null) {
        // What one card's branch changed, read when the operator opens it in the review queue.
        const read = guardRead(ctx, req, res, url);
        if (!read) return true;
        if (!manifest) return read.json(200, fail(reasonFor(picked) ?? "no squad"));
        if (ledger.unavailable) return read.json(200, fail(`The ledger is not available: ${ledger.unavailable}`));
        const row = ledger.listCardBranches({ squad: manifest.id, cardId: diffCardId })[0];
        if (!row || row.state === "merged" || row.state === "discarded" || row.state === "discarding") return read.json(404, fail(`card ${diffCardId} has no branch waiting on squad ${manifest.id}`));
        const diff = await readBranchDiff(git, row);
        return diff.ok ? read.json(200, { ok: true, diff: diff.value }) : read.json(502, fail(...diff.errors));
      }

      if (url.searchParams.get("live") === "1") {
        // Any Origin header means this is a cross-site fetch (the plugin frame's opaque origin, or
        // any other page) — the plugin-frame cookie alone is not proof the request came from a page
        // the operator loaded here, so require the read token minted into that page's own snapshot.
        // No Origin header at all (curl, the rig stages, same-origin navigation) keeps today's
        // ungated behaviour: the gateway auth on this route is the only check.
        const read = guardRead(ctx, req, res, url);
        if (!read) return true;
        let body: (LiveData & { servedAt: number; refreshAfterMs: number; dashboards: ResolvedDashboard[]; workflowProposals: PendingWorkflowView[];
          authorizedSharedMembers: string[]; voices: Awaited<ReturnType<typeof getVoices>>; trophies: Trophy[] }) |
          { configured: false; reason: string; squads: ReturnType<typeof items> };
        if (manifest) {
          // First paint can use a stale snapshot. A visible board can wait for the same
          // in-flight refresh as the native panel instead of polling for its completion.
          const [live, extras] = await Promise.all([getLive(manifest, url.searchParams.get("refresh") === "1"), getLiveExtras(manifest)]);
          const { defs, dashboardSnapshot, voices } = extras;
          const dashboards: ResolvedDashboard[] = selectEnabledDashboards(manifest, defs).map((d) =>
            resolveDashboard(d, dashboardSnapshot, live),
          );
          // Pending workflow proposals are read fresh here (never from the live cache): an agent can
          // submit one while the tab is open, and the next poll shows it.
          // A read writes nothing: the shelf is what is saved plus the bosses beaten since. The page's camp-seen action saves them.
          const trophies = live.cards.ok ? await camp.shelf(manifest.id, trophiesWon(live.cards.data.list)) : (await camp.read(manifest.id)).trophies;
          const servedAt = Date.now();
          const refreshAfterMs = Math.max(0, LIVE_TTL_MS - (servedAt - live.at));
          body = { ...live, servedAt, refreshAfterMs, ...(deps.runActivity ? { activity: cardActivity(live, deps.runActivity()) } : {}), dashboards, voices,
            workflowProposals: await workflowProposalsFor(manifest), authorizedSharedMembers: authorizedSharedIds(registry, manifest), trophies };
        } else {
          body = { configured: false, reason: reasonFor(picked) ?? "no squad", squads: items() };
        }
        return read.json(200, body);
      }

      if (url.searchParams.get("catalog") === "1") {
        // Same cross-site proof as ?live=1, but the catalog answers even with no manifest at all —
        // the ADD wizard's host agents/models/skills exist before any squad does.
        const read = guardRead(ctx, req, res, url);
        if (!read) return true;
        const catalog = await getCatalog(manifest);
        const squadProposals = await viewSquadProposals(squadProposalStore, {
          registry,
          run,
          hostConfig: deps.readHostConfig ? deps.readHostConfig() : deps.hostConfig,
        });
        return read.json(200, { ...catalog, squadProposals });
      }

      const recordId = url.searchParams.get("record");
      const reportWorkflow = url.searchParams.get("report");
      if (recordId !== null || reportWorkflow !== null || url.searchParams.get("records") === "1") {
        // The Records view, read when it opens: task records and their charts from the ledger and one board read.
        const read = guardRead(ctx, req, res, url);
        if (!read) return true;
        if (!manifest) return read.json(200, fail(reasonFor(picked) ?? "no squad"));
        if (ledger.unavailable) return read.json(200, fail(`The ledger is not available: ${ledger.unavailable}`));
        const sources = {
          ledger,
          run,
          callGateway: directGateway,
          readHostConfig: () => deps.readHostConfig?.() ?? deps.hostConfig,
          openclawWorkboard: deps.host?.workboard,
          now: Date.now,
          nameOf: (member: string) => hostIdentity(member)?.name ?? member,
        };
        if (reportWorkflow !== null) {
          // One workflow run as a page of its own, which the tab saves as a file.
          const report = await readRunReport(sources, manifest, reportWorkflow, Number(url.searchParams.get("run")));
          return read.json(report.ok ? 200 : 404, report);
        }
        if (recordId === null) return read.json(200, await readRecordsView({ ...sources, modelLocality: ctx.modelLocality() }, manifest));
        const view = await readRecordView(sources, manifest, recordId);
        return read.json(view.ok ? 200 : 404, view);
      }

      if (url.searchParams.get("workshop") === "1") {
        // The Workshop view, served from the 30s SWR cache unless `&refresh=1` asks for a fresh build.
        const read = guardRead(ctx, req, res, url);
        if (!read) return true;
        if (!manifest) return read.json(200, fail(reasonFor(picked) ?? "no squad"));
        const view = renderWorkshopView(await getWorkshop(manifest, url.searchParams.get("refresh") === "1"), workshopMode);
        return read.json(200, view);
      }

      if (url.searchParams.get("swarm") === "1") {
        const read = guardRead(ctx, req, res, url);
        if (!read) return true;
        if (!manifest) return read.json(200, fail(reasonFor(picked) ?? "no squad"));
        const overview = await readSwarmOverview(manifest, url.searchParams.get("run"));
        res.writeHead(200, { ...read.cors, "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store" });
        res.end(JSON.stringify(overview));
        return true;
      }

      const swarmShot = url.searchParams.get("swarmShot");
      if (swarmShot !== null) {
        const read = guardRead(ctx, req, res, url);
        if (!read) return true;
        if (!manifest) return read.json(400, fail(reasonFor(picked) ?? "no squad"));
        const shot = await readSwarmScreenshot(manifest.sharedDir, swarmShot);
        if (!shot.ok) return read.json(shot.status, fail(...shot.errors));
        res.writeHead(200, {
          ...read.cors,
          "content-type": shot.mime,
          "x-content-type-options": "nosniff",
          "content-length": String(shot.body.length),
          "cache-control": "private, max-age=60",
        });
        res.end(shot.body);
        return true;
      }

      if (url.searchParams.get("doctor") === "1") {
        // The full doctor, sync facts included: what the page load skips so it renders at once.
        const read = guardRead(ctx, req, res, url);
        if (!read) return true;
        return read.json(200, { doctor: manifest ? await doctorFor(manifest, { withSync: true }) : [] });
      }

      if (url.searchParams.get("skillChanges") === "1") {
        // What the host recorded for one skill of a member; with &change=<id>, the lines that change changed. Same proof as ?catalog=1.
        const read = guardRead(ctx, req, res, url);
        if (!read) return true;
        const view = manifest
          ? await skillChangeView(callGateway, manifest, url.searchParams.get("member") ?? "", url.searchParams.get("skill") ?? "", url.searchParams.get("change"))
          : fail(reasonFor(picked) ?? "no squad");
        return read.json(view.ok ? 200 : 404, view);
      }

      if (url.searchParams.get("history") === "1") {
        // The changes kept for the squad's manifest; with &rev=N, what that one changed. Same proof as ?catalog=1.
        const read = guardRead(ctx, req, res, url);
        if (!read) return true;
        const view = manifestPath ? await manifestHistoryView(manifestPath, url.searchParams.get("rev")) : fail("no squad");
        return read.json(view.ok ? 200 : 404, view);
      }

      const jobId = url.searchParams.get("job");
      if (jobId !== null) {
        // Same cross-site proof as ?catalog=1; the id is a 144-bit random, bound to this scope.
        const read = guardRead(ctx, req, res, url);
        if (!read) return true;
        const job = jobs.get(scope(), jobId, manifest?.id);
        return read.json(job ? 200 : 404, job ? { ok: true, ...job } : { ...fail("that job is gone (the gateway restarted or it expired)"), state: "failed" });
      }

      if (url.searchParams.get("scan") === "ephemerals") {
        // Same cross-site proof as ?catalog=1.
        const read = guardRead(ctx, req, res, url);
        if (!read) return true;
        if (!manifest) return read.json(200, { configured: false, reason: reasonFor(picked) ?? "no squad", squads: items() });
        // `&agent=<id>`: one host agent the ADD wizard is about to bring in, scanned before it joins.
        const agentId = url.searchParams.get("agent");
        const scanDeps = { run, readAgentSkills, readFile: createDefaultReadSkillFile() };
        if (url.searchParams.get("async") === "1" && (agentId === null || agentId === "")) {
          // The all-workspaces scan walks every member's host workspace: it runs as a job that
          // reports members scanned / total, and the page polls `?job=<id>` for it.
          const started = jobs.start(scope(), `${manifest.id}\0scan-ephemerals`, "scan-ephemerals", undefined, async (progress) => ({
            ok: true,
            result: await scanAllWorkspaceEphemerals(manifest, { ...scanDeps, progress }),
          }), manifest.id);
          return read.json(202, { ok: true, jobId: started.job.id, existing: started.existing, startedAt: started.job.startedAt });
        }
        const scan =
          agentId !== null && agentId !== ""
            ? await scanAgentEphemerals(manifest, agentId, scanDeps)
            : await scanAllWorkspaceEphemerals(manifest, scanDeps);
        return read.json(200, scan);
      }

      const avatarMemberId = url.searchParams.get("avatar");
      if (avatarMemberId !== null) {
        // Same cross-site proof as `?live=1`: a request carrying an Origin header must present the
        // page's own read token, or it gets nothing — including no CORS headers, so the browser
        // can't even see a body to leak.
        const read = guardRead(ctx, req, res, url);
        if (!read) return true;
        if (manifest === null || manifestPath === undefined) return read.json(400, fail("member"));
        let resolution: AvatarResolution;
        try {
          resolution = await resolveAvatar({ manifest, manifestPath, memberId: avatarMemberId });
        } catch {
          // An id that names no member of this squad.
          return read.json(400, fail("member"));
        }
        if (resolution.kind === "bytes") {
          res.writeHead(200, {
            ...read.cors,
            "content-type": resolution.mime,
            "content-length": String(resolution.body.length),
            "cache-control": "private, max-age=60",
          });
          res.end(resolution.body);
          return true;
        }
        if (resolution.kind === "url") return read.json(200, { url: resolution.url });
        return read.json(404, fail(resolution.reason));
      }

      if (url.searchParams.get("snapshot") === "1") {
        // Serves the same snapshot the HTML branch embeds, as plain JSON: the in-page runtime
        // fetches this to switch squads without a reload, so it is gated the same way ?live=1 is.
        const read = guardRead(ctx, req, res, url);
        if (!read) return true;
        const snapshot = stamp(await snapshotFor({ manifest, manifestPath, reason: reasonFor(picked), unknownSquad: picked.unknown }));
        await withSeen(snapshot, manifest?.id);
        if (picked.entry && url.searchParams.get("squad")) await lastSquad.write(picked.entry.id);
        return read.json(200, snapshot);
      }

      // Minting a nonce here — inside a gateway-authenticated GET — is what proves the POST below
      // came from a page the operator actually loaded, without giving the route ambient auth. The
      // read token is the same proof for the cross-site ?live=1 and ?snapshot=1 fetches above.
      // The host loads the frame with no `?squad=`, so the page opens on the squad last picked in the
      // switcher when that one still parses; any request that names a squad is served as asked.
      const asked = url.searchParams.get("squad");
      const showProblems = url.searchParams.get("squad-problems") === "1";
      const remembered = !showProblems && !asked ? select(await lastSquad.read()) : undefined;
      const page = remembered?.entry ? remembered : picked;
      const pageManifest = showProblems ? null : page.entry?.manifest ?? null;
      // The Workboard half of SYNC is host CLI calls, seconds each on a real gateway; the page never
      // waits on it. The tab fetches `?doctor=1` once it has rendered (`syncPending`).
      const snapshot = stamp(await snapshotFor(showProblems
        ? { manifest: null, manifestPath: undefined }
        : { manifest: pageManifest, manifestPath: page.entry?.path, reason: reasonFor(page), unknownSquad: page.unknown }));
      await withSeen(snapshot, pageManifest?.id);
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(renderPanelHtml(snapshot));
      return true;
  };
  return Object.assign(handler, { invalidateAnswers });
}
