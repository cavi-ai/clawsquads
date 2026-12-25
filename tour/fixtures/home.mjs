// Builds the squads home the preview serves: real squad.json files written by the plugin's own
// createSquad / createSquadFromManifest, their folders, memory, wiki vault and ledger rows.
import fs from "node:fs/promises";
import path from "node:path";

import { CREW_SESSIONS } from "./cards.mjs";
import { GATEWAY_SANDBOX, OPENSHELL_PLUGIN } from "./host.mjs";
import { skillLedgerRows } from "./skills.mjs";
import { writeWiki } from "./wiki.mjs";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

const SHARED_FILES = {
  "plan.md": "# Launch page plan\n\n1. Hero: headline, subhead, one button\n2. Three proof points\n3. Pricing in one line\n4. Signup\n",
  "notes.md": "# Notes\n\n- The audience reads on a phone.\n- Reference sites keep the page under four screens.\n",
  "release-checklist.md": "# Release checklist\n\n- [ ] Signup link works\n- [ ] Copy reviewed\n- [ ] Announcement drafted\n",
};

const SQUAD_FACTS = [
  "The launch page ships on Friday.",
  "The audience is solo founders reading on a phone.",
  "One call to action per screen, never two.",
  "Hawk reviews every piece of copy before it goes live.",
];

const BUNDLED = {
  "crew-atlas": { model: "anthropic/claude-opus-5-5" },
  "crew-scout": { model: "anthropic/claude-sonnet-5-5" },
  "crew-brick": { model: "anthropic/claude-sonnet-5-5" },
  "crew-hawk": { model: "anthropic/claude-sonnet-5-5" },
};

const DEV_SPECIALISTS = {
  "frontend-lead": ["Frontend work: components, layout and styling", "🎤"],
  "devops-lead": ["Deploys, CI and infrastructure", "🛠️"],
  "long-form-writer": ["Long-form writing and editing", "✍️"],
  "chain-auditor": ["Smart contracts and chain tooling", "⛓️"],
  "deck-builder": ["Slide decks and presentations", "🎞️"],
  "docs-writer": ["Documentation and READMEs", "📖"],
  builder: ["General implementation tasks", "🧱"],
  "security-lead": ["Security review and hardening", "🛡️"],
  planner: ["Planning and prioritisation", "⭐"],
  integrator: ["Integrations between services", "🔌"],
  "backend-lead": ["Backend services and APIs", "🍳"],
  triage: ["Triage of incoming requests", "🚦"],
  "database-lead": ["Schemas, queries and migrations", "🗄️"],
};

function usageRuns(now) {
  const run = (id, member, sessionKey, ago, minutes, input, output, success = true) => ({
    runId: id,
    member,
    ...(sessionKey ? { sessionKey } : {}),
    model: (BUNDLED[member]?.model ?? "anthropic/claude-opus-5-5").replace(/^[^/]+\//, ""),
    provider: "anthropic",
    startedAt: now - ago,
    endedAt: now - ago + minutes * MIN,
    durationMs: minutes * MIN,
    success,
    inputTokens: input,
    outputTokens: output,
    tokens: input + output,
    calls: 6 + Math.round(minutes),
  });
  return [
    run("r-atlas-1", "crew-atlas", CREW_SESSIONS.plan, 25 * HOUR, 14, 98_400, 21_700),
    run("r-atlas-2", "crew-atlas", undefined, 9 * HOUR, 8, 41_200, 9_800),
    run("r-atlas-3", "crew-atlas", undefined, 2 * HOUR, 5, 10_900, 2_320),
    run("r-scout-1", "crew-scout", CREW_SESSIONS.refs, 24 * HOUR, 19, 71_300, 18_900),
    run("r-scout-2", "crew-scout", undefined, 7 * HOUR, 11, 28_600, 7_610),
    run("r-brick-1", "crew-brick", CREW_SESSIONS.signup, 2 * HOUR, 23, 133_800, 38_400, false),
    run("r-brick-2", "crew-brick", undefined, 20 * HOUR, 31, 118_500, 34_700),
    run("r-brick-3", "crew-brick", CREW_SESSIONS.hero, 6 * MIN, 6, 61_200, 15_480),
    run("r-brick-4", "crew-brick", undefined, 12 * HOUR, 17, 8_300, 2_500),
    run("r-hawk-1", "crew-hawk", CREW_SESSIONS.copy, 3 * HOUR, 12, 64_400, 13_160),
    run("r-hawk-2", "crew-hawk", undefined, 10 * HOUR, 6, 15_200, 4_800),
    run("r-orion-1", "orion-lead", undefined, 4 * DAY, 9, 38_100, 9_300),
    run("r-orion-2", "orion-lead", undefined, 1 * DAY, 7, 8_200, 2_600),
  ];
}

/** Writes both squads and everything they read; returns what the panel's deps need. */
export async function buildHome({ dist, homeDir, host, studio = false, now = Date.now }) {
  const { createSquadRegistry } = dist("src/squad/squad-registry.js");
  const { createSquad } = dist("src/squad/lifecycle/create-squad.js");
  const { createSquadFromManifest } = dist("src/squad/lifecycle/create-squad.js");
  const { resolveMemberWorkspace } = dist("src/squad/lifecycle/squad-plan.js");
  const { serializeFacts } = dist("src/memory/fact-format.js");
  const { openLedger } = dist("src/ledger/store.js");
  const { listFirstClassMembers } = dist("src/manifest/squad-manifest.js");

  const squadsDir = path.join(homeDir, "squads");
  await fs.mkdir(squadsDir, { recursive: true });
  const registry = createSquadRegistry({ squadsDir });
  const run = host.run;
  const hostAgents = host.state.roster;
  const orionWorkspace = path.join(homeDir, "hosts", "orion-lead");
  await fs.mkdir(orionWorkspace, { recursive: true });
  hostAgents.push({ id: "orion-lead", workspace: orionWorkspace, model: "anthropic/claude-opus-5-5", identityName: "Orion Lead", identityEmoji: "🎙️" });

  const crewHome = path.join(squadsDir, "crew");
  const created = await createSquad({ registry, run }, {
    preset: "starter-squad",
    id: "crew",
    name: "Crew",
    sharedDir: path.join(crewHome, "shared"),
    privateRoot: path.join(crewHome, "private"),
  });
  if (!created.ok) throw new Error("preview: could not create squad crew: " + created.errors.join("; "));
  const crew = created.manifest;
  const { createWorkflowProposalStore, validateWorkflowProposal } = dist("src/workflow/workflow-proposals.js");
  const proposal = structuredClone(crew.workflows[0]);
  const review = proposal.steps.find((step) => step.id === "review");
  review.check = "Compare the delivered work with the brief and record one test result.";
  const checked = validateWorkflowProposal(crew, proposal);
  if (!checked.ok) throw new Error(checked.errors.join("; "));
  const drafts = createWorkflowProposalStore(path.join(homeDir, "workflow-proposals"));
  const submitted = await drafts.put(crew.id, checked.workflow, review.runner);
  if (!submitted.ok) throw new Error(submitted.errors.join("; "));

  await fs.mkdir(crew.sharedDir, { recursive: true });
  for (const [name, text] of Object.entries(SHARED_FILES)) await fs.writeFile(path.join(crew.sharedDir, name), text, "utf8");
  const crewMembers = listFirstClassMembers(crew);
  for (const member of crewMembers) {
    const workspace = resolveMemberWorkspace(crew, member.id);
    await fs.mkdir(workspace, { recursive: true });
    hostAgents.push({
      id: member.id,
      workspace,
      model: BUNDLED[member.id]?.model ?? "anthropic/claude-sonnet-5-5",
      identityName: member.identity?.name ?? member.id,
      ...(member.identity?.emoji ? { identityEmoji: member.identity.emoji } : {}),
    });
  }
  const crewIds = crewMembers.map((m) => m.id);
  host.state.stores["squad-crew"] = { label: "Crew library", agents: crewIds };
  host.state.delegation[crewIds[0]] = { subagents: { allowAgents: crewIds.slice(1) } };

  const stamp = new Date(now() - 2 * DAY).toISOString();
  const memoryDir = path.join(crew.privateRoot, ".memory");
  await fs.mkdir(memoryDir, { recursive: true });
  await fs.writeFile(
    path.join(memoryDir, "shared.md"),
    serializeFacts(SQUAD_FACTS.map((text, i) => ({ id: "fact-" + (i + 1), text, tags: ["launch"], createdAt: stamp, updatedAt: stamp })), {}),
    "utf8",
  );

  const devHome = path.join(squadsDir, "dev");
  const devCreated = await createSquadFromManifest({ registry, run }, {
    schemaVersion: 1,
    id: "dev",
    name: "Dev",
    sharedDir: path.join(devHome, "shared"),
    privateRoot: path.join(devHome, "private"),
    sharedMount: "/squad",
    coordinator: { id: "orion-lead", source: "host", role: "planner" },
    specialists: [],
    ephemerals: Object.entries(DEV_SPECIALISTS).map(([id, [purpose, emoji]]) => ({ id, purpose, identity: { emoji } })),
    sandbox: { enabled: false },
  });
  if (!devCreated.ok) throw new Error("preview: could not create squad dev: " + devCreated.errors.join("; "));
  host.state.delegation["orion-lead"] = { subagents: { allowAgents: Object.keys(DEV_SPECIALISTS) } };

  if (studio) {
    const created = await createSquad({ registry, run }, {
      id: "studio", preset: "media-studio",
      roleModels: { audio: "anthropic/claude-sonnet-5-5", video: "anthropic/claude-opus-5-5" },
    });
    if (!created.ok) throw new Error(created.errors.join("; "));
    const team = created.manifest;
    await fs.mkdir(team.sharedDir, { recursive: true });
    for (const member of listFirstClassMembers(team)) {
      const workspace = resolveMemberWorkspace(team, member.id);
      await fs.mkdir(workspace, { recursive: true });
      hostAgents.push({
        id: member.id, workspace, model: member.model ?? "anthropic/claude-sonnet-5-5",
        identityName: member.identity.name, identityEmoji: member.identity.emoji,
      });
    }
  }

  const vault = path.join(homeDir, "wiki");
  await writeWiki(vault);
  const hostConfig = {
    agents: {
      defaults: { sandbox: GATEWAY_SANDBOX, workspace: orionWorkspace,
        ...(studio ? { subagents: { model: "anthropic/claude-sonnet-5-5" } } : {}) },
      list: hostAgents.map(({ id, workspace, model, identityName, identityEmoji }) => ({
        id, workspace, model,
        identity: { name: identityName, emoji: identityEmoji },
        ...host.state.delegation[id],
        ...(id === "orion-lead" ? { sandbox: { mode: "all", backend: "docker", docker: { image: "openclaw-sandbox-common:bookworm-slim" } } } : {}),
      })),
    },
    plugins: {
      entries: {
        "memory-wiki": { enabled: true, config: { vaultMode: "isolated", vault: { scope: "global", path: vault } } },
        clawsquads: { enabled: true, config: { squadsDir } },
        openshell: OPENSHELL_PLUGIN,
      },
    },
  };
  host.state.config = hostConfig;

  // What OpenShell blocked for the crew: one action inside Brick's running card, one inside Scout's finished one.
  const readGuard = async () => {
    const at = now();
    return {
      events: [
        { at: at - 4 * MIN, member: "crew-brick", sandbox: "crew-brick-sandbox", binary: "/usr/bin/curl", host: "pastebin.com", port: 443, reason: "endpoint pastebin.com:443 is not allowed by any policy" },
        { at: at - 21 * HOUR, member: "crew-scout", sandbox: "crew-scout-sandbox", binary: "/usr/bin/python3", host: "203.0.113.9", port: 22, reason: "endpoint 203.0.113.9:22 is not allowed by any policy" },
      ],
      sandboxes: 2,
    };
  };

  const ledger = openLedger(":memory:");
  for (const row of usageRuns(now())) ledger.recordAgentRun(row);
  for (const row of skillLedgerRows(now())) ledger.recordSkillChange(row);

  return { registry, ledger, hostConfig, readGuard, hostIdentity: (id) => { const a = hostAgents.find((x) => x.id === id); return a ? { name: a.identityName, emoji: a.identityEmoji } : undefined; } };
}
