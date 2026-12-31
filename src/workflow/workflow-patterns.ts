// Curated multi-agent workflow pattern recommender + Mermaid graph renderer.
// Recommends reusable, validated workflow DAGs matched to the squad's actual roles.
import {
  listFirstClassMembers,
  type SquadManifest,
  type SquadWorkflow,
  type SquadWorkflowStep,
} from "../manifest/squad-manifest.js";
import { computeWaves } from "../squad/squad-workflow.js";

export type RoleSlot = "coordinator" | "builder" | "reviewer" | "researcher" | "librarian";

type PatternStepTemplate = {
  id: string;
  title: string;
  slot: RoleSlot;
  needs?: string[];
  notes?: string;
  priority?: "low" | "normal" | "high" | "urgent";
  inputs?: string[];
  outputs?: string[];
  check?: string;
};

export type PatternDomain = "engineering" | "creative" | "media" | "library" | "marketing" | "research";

type WorkflowPatternDef = {
  id: string;
  name: string;
  goal: string;
  why: string;
  domains: readonly PatternDomain[];
  requiredSlots: RoleSlot[];
  steps: PatternStepTemplate[];
};

/** Skill names by member id. */
export type SkillsByMember = Readonly<Record<string, readonly string[]>>;

/** Who fills a role slot; `skill` is set when a skill, not role text, bound the member; `ephemeral` is set when an ephemeral lane fills the slot. */
export type SlotBinding = { member: string; skill?: string; ephemeral?: string };

export type SkillSlot = { slot: RoleSlot; member: string; skill: string };

export type RecommendedWorkflow = {
  patternId: string;
  name: string;
  score: number;
  matchedRoles: RoleSlot[];
  why: string;
  workflow: SquadWorkflow;
  /** The pattern's slots a member fills through a skill because no role text names them. */
  skillSlots?: SkillSlot[];
};

const ROLE_MATCHERS: Record<SpecialistSlot, RegExp> = {
  builder: /\b(builder|developer|software engineer|engineering|programmer|coder|coding|implementer|frontend|backend|fullstack)\b|^(dev|eng|engineer|code|build)$/i,
  reviewer: /\b(review|reviewer|qa|critic|audit|auditor|verifier|quality assurance)\b/i,
  researcher: /\b(research|researcher|scout|investigator)\b/i,
  librarian: /\b(library|librarian|archivist|curator|wiki|knowledge)\b/i,
};

const SPECIALIST_SLOTS = ["builder", "reviewer", "researcher", "librarian"] as const;

/** Matched against skill names only, on a word start, so `code-review` fills the reviewer slot. */
const SKILL_MATCHERS: Record<(typeof SPECIALIST_SLOTS)[number], RegExp> = {
  builder: /\b(build|implement|implementation|coding|scaffold|refactor|refactoring)\b/i,
  reviewer: /\b(review|reviewer|audit|critic|verify|verification|lint|qa)\b/i,
  researcher: /(^|[^a-z])(research|investigat|analy[sz]|scout)/i,
  librarian: /(^|[^a-z])(librar|archiv|curat|wiki|knowledge)/i,
};

/** Plugin meta-skills shipped to every agent must never masquerade as specialist role skills. */
const DENIED_ROLE_SKILLS = new Set(["build-a-team", "design-a-workflow", "squad-library", "clawsquads-member", "journal-run"]);

export type SpecialistSlot = (typeof SPECIALIST_SLOTS)[number];

/** The first of `names` that reads as a skill for `slot`, excluding plugin meta-skills. */
export const skillForSlot = (slot: SpecialistSlot, names: readonly string[]): string | undefined =>
  names.find((name) => !DENIED_ROLE_SKILLS.has(name.toLowerCase()) && SKILL_MATCHERS[slot].test(name));

const DOMAIN_MATCHERS: Record<PatternDomain, RegExp> = {
  marketing: /\b(marketing|growth|campaign|seo|copywrit|copy|ad-variant|ads|funnel|conversion|brand|social)\b/i,
  engineering: /\b(eng|engineer|engineering|dev|developer|build|builder|code|coding|software|frontend|backend|fullstack|infra|api|bug|repo|delivery|ops|qa|refactor|scaffold)\b/i,
  media: /\b(media|video|audio|music|sound|film|shot|caption|comedy|meme|score|voice|stems|podcast|broadcast)\b/i,
  creative: /\b(creative|design|art|studio|game|daw|production|visual)\b/i,
  library: /\b(librar|archiv|curat|wiki|knowledge|clip|ingest|reading|book|shelves)\b/i,
  research: /\b(research|scout|investigat|literature)\b/i,
};

/** Infers high-level domains from a squad's metadata, members, ephemerals, and workflows. */
export function inferSquadDomains(manifest: SquadManifest): Set<PatternDomain> {
  const members = listFirstClassMembers(manifest);
  const parts: string[] = [
    manifest.id,
    manifest.name ?? "",
    ...members.flatMap((m) => [m.role ?? "", m.domain ?? ""]),
    ...manifest.ephemerals.flatMap((e) => [e.role ?? "", e.domain ?? "", e.purpose ?? ""]),
    ...(manifest.workflows ?? []).flatMap((w) => [w.id, w.name ?? "", w.goal ?? ""]),
  ];
  const text = parts.join(" ");
  const matched = new Set<PatternDomain>();
  for (const [domain, re] of Object.entries(DOMAIN_MATCHERS) as [PatternDomain, RegExp][]) {
    if (re.test(text)) matched.add(domain);
  }
  return matched;
}

function patternMatchesDomains(pattern: WorkflowPatternDef, squadDomains: ReadonlySet<PatternDomain>): boolean {
  if (squadDomains.size === 0) return true;
  if (squadDomains.has("marketing") && !squadDomains.has("engineering")) {
    return pattern.domains.includes("marketing");
  }
  return pattern.domains.some((domain) => squadDomains.has(domain));
}

const WORKFLOW_PATTERNS: readonly WorkflowPatternDef[] = [
  {
    id: "plan-build-review",
    name: "Plan, build, review",
    goal: "Deliver one request with an independent review against its acceptance criteria.",
    why: "Best default delivery loop when you have a coordinator, builder, and reviewer.",
    domains: ["engineering"],
    requiredSlots: ["coordinator", "builder", "reviewer"],
    steps: [
      { id: "plan", title: "Plan the work", slot: "coordinator", notes: "Write scope and acceptance criteria in the shared folder." },
      { id: "research", title: "Gather context and references", slot: "researcher" },
      { id: "build", title: "Implement the work", slot: "builder", needs: ["plan", "research"], check: "Exercise the changed behavior against each acceptance criterion and record the results." },
      { id: "review", title: "Review against acceptance criteria", slot: "reviewer", needs: ["build"], check: "Compare the change and test evidence with the requested behavior. Cite any discrepancies." },
      { id: "sign-off", title: "Report the verified result and any unresolved findings", slot: "coordinator", needs: ["review"], check: "Confirm the reported result matches the reviewed version and cite the evidence for each criterion." },
    ],
  },
  {
    id: "clip-ingest-synthesize",
    name: "Clip, ingest, synthesize",
    goal: "Turn clipped web pages and media into verified team library knowledge and a brief.",
    why: "Recommended for squads with a librarian collecting research or ClawClip feeds.",
    domains: ["library", "research", "media"],
    requiredSlots: ["coordinator", "librarian"],
    steps: [
      { id: "ingest", title: "Ingest clip with source check", slot: "librarian", notes: "Verify source URL, deduplicate, and record exact passages." },
      { id: "cross-check", title: "Cross-check claims and gaps", slot: "researcher", needs: ["ingest"] },
      { id: "synthesize", title: "Synthesize and verify the squad brief", slot: "coordinator", needs: ["ingest", "cross-check"], check: "Trace each conclusion to the cited passage. Flag conflicting evidence and unresolved claims." },
    ],
  },
  {
    id: "mcp-creative-pipeline",
    name: "MCP creative production pipeline",
    goal: "Coordinate multi-stage audio, video, or game-engine work using scoped MCP profiles.",
    why: "Separate reference gathering, production, technical review and final export.",
    domains: ["creative", "media", "engineering"],
    requiredSlots: ["coordinator", "librarian", "builder", "reviewer"],
    steps: [
      {
        id: "brief",
        title: "Define creative brief and constraints",
        slot: "coordinator",
        priority: "high",
        outputs: ["/squad/creative/brief.json"],
        check: "Brief defines target format, duration, tone, and delivery specs.",
      },
      {
        id: "refs",
        title: "Pull project references and presets",
        slot: "librarian",
        needs: ["brief"],
        inputs: ["/squad/creative/brief.json"],
        outputs: ["/squad/creative/references.md"],
        check: "All cited references and presets exist and match brief constraints.",
      },
      {
        id: "produce",
        title: "Execute scoped MCP tool passes",
        slot: "builder",
        needs: ["brief", "refs"],
        inputs: ["/squad/creative/brief.json", "/squad/creative/references.md"],
        outputs: ["/squad/creative/render/"],
        check: "Each scoped pass saves output under /squad/creative/render/ with clean readback.",
      },
      {
        id: "qa",
        title: "Inspect output and verify limits",
        slot: "reviewer",
        needs: ["brief", "produce"],
        inputs: ["/squad/creative/brief.json", "/squad/creative/render/"],
        outputs: ["/squad/creative/qa-report.md"],
        check: "Rendered artifacts pass technical specs and match the creative brief.",
      },
      {
        id: "bounce",
        title: "Verify the final export",
        slot: "coordinator",
        needs: ["produce", "qa"],
        inputs: ["/squad/creative/render/", "/squad/creative/qa-report.md"],
        outputs: ["/squad/creative/final/"],
        check: "Reopen the export and compare its format, duration and content with the QA report.",
      },
    ],
  },
  {
    id: "multimodal-media-production",
    name: "Multimodal media production",
    goal: "Run overlapping audio, visual, and comedy/copy lanes toward one cohesive final delivery verified by a multimodal coordinator.",
    why: "Best for media teams where music, video, and captions share one brief and ship as one coordinated package.",
    domains: ["media", "creative", "engineering"],
    requiredSlots: ["coordinator", "researcher", "librarian", "builder", "reviewer"],
    steps: [
      {
        id: "brief",
        title: "Lock creative brief and shared beats",
        slot: "coordinator",
        priority: "high",
        outputs: ["/squad/media/brief.json"],
        check: "Brief sets angle, hook, tempo/duration, aspect ratio, and delivery formats.",
      },
      {
        id: "audio-score",
        title: "Produce score, stems, or voiceover",
        slot: "builder",
        needs: ["brief"],
        inputs: ["/squad/media/brief.json"],
        outputs: ["/squad/media/audio/score.wav"],
        check: "Audio matches target duration, tempo, and loudness without clipping.",
      },
      {
        id: "visual-cut",
        title: "Generate shots and motion assets",
        slot: "researcher",
        needs: ["brief"],
        inputs: ["/squad/media/brief.json"],
        outputs: ["/squad/media/video/shots/"],
        check: "All required shots exist at target resolution and visual continuity holds.",
      },
      {
        id: "copy-comedy",
        title: "Draft captions, hooks, and punchlines",
        slot: "librarian",
        needs: ["brief"],
        inputs: ["/squad/media/brief.json"],
        outputs: ["/squad/media/copy/lines.json"],
        check: "Captions fit on-screen limits and match the brief's voice and claims.",
      },
      {
        id: "assemble-master",
        title: "Assemble master edit",
        slot: "builder",
        needs: ["audio-score", "visual-cut", "copy-comedy"],
        inputs: ["/squad/media/audio/score.wav", "/squad/media/video/shots/", "/squad/media/copy/lines.json"],
        outputs: ["/squad/media/deliveries/master.mp4"],
        check: "Master cut syncs audio, video, and captions cleanly at target duration and aspect ratio.",
      },
      {
        id: "meme-cutdowns",
        title: "Render derivative meme cutdowns",
        slot: "librarian",
        needs: ["visual-cut", "copy-comedy"],
        inputs: ["/squad/media/video/shots/", "/squad/media/copy/lines.json"],
        outputs: ["/squad/media/deliveries/cutdowns/"],
        check: "Each derivative cutdown renders cleanly with legible captions matching the brief.",
      },
      {
        id: "technical-qa",
        title: "Run audio, video, and caption QA",
        slot: "reviewer",
        needs: ["brief", "assemble-master", "meme-cutdowns"],
        inputs: ["/squad/media/brief.json", "/squad/media/deliveries/master.mp4", "/squad/media/deliveries/cutdowns/"],
        outputs: ["/squad/media/review/qa-report.md"],
        check: "Audio loudness/clipping, A/V sync, captions, and resolution meet delivery specs with zero defects.",
      },
      {
        id: "review-master",
        title: "Review the master and cutdowns against the brief",
        slot: "coordinator",
        needs: ["brief", "assemble-master", "meme-cutdowns", "technical-qa"],
        inputs: ["/squad/media/brief.json", "/squad/media/deliveries/master.mp4", "/squad/media/deliveries/cutdowns/", "/squad/media/review/qa-report.md"],
        outputs: ["/squad/media/review/signoff.json"],
        check: "Record the tested versions, deviations from the brief and any checks the available tools could not perform.",
      },
      {
        id: "release-pack",
        title: "Package the reviewed files",
        slot: "reviewer",
        needs: ["assemble-master", "meme-cutdowns", "review-master"],
        inputs: ["/squad/media/deliveries/master.mp4", "/squad/media/deliveries/cutdowns/", "/squad/media/review/signoff.json"],
        outputs: ["/squad/media/release/manifest.json"],
        check: "Release folder includes final media, captions, provenance notes, and checksums.",
      },
    ],
  },
  {
    id: "research-spec-implement-verify",
    name: "Research, spec, implement, verify",
    goal: "De-risk an unfamiliar problem by researching and writing a spec before building.",
    why: "Fits exploratory features where requirements or APIs need verification first.",
    domains: ["engineering"],
    requiredSlots: ["coordinator", "builder", "reviewer"],
    steps: [
      { id: "explore", title: "Explore options and constraints", slot: "researcher" },
      { id: "spec", title: "Define the required behavior and acceptance criteria", slot: "coordinator", needs: ["explore"] },
      { id: "implement", title: "Confirm API behavior and implement the spec", slot: "builder", needs: ["spec"], check: "Record the API version and test the integration with valid and invalid inputs." },
      { id: "verify", title: "Verify results against spec", slot: "reviewer", needs: ["implement"], check: "Match the observed behavior to each acceptance criterion." },
    ],
  },
  {
    id: "bug-triage-bisect-fix",
    name: "Bug triage, bisect, fix",
    goal: "Isolate a bug with a minimal repro before applying and verifying a targeted fix.",
    why: "Prevents speculative patches by enforcing repro -> fix -> independent review.",
    domains: ["engineering"],
    requiredSlots: ["coordinator", "builder", "reviewer"],
    steps: [
      { id: "triage", title: "Triage severity and scope", slot: "coordinator", priority: "high" },
      { id: "fix", title: "Reproduce, isolate and fix the defect", slot: "builder", needs: ["triage"], check: "Record the failing reproduction. Run it unchanged after the fix and keep a regression test." },
      { id: "verify", title: "Verify fix closes repro", slot: "reviewer", needs: ["fix"], check: "Reproduce the original scenario and check adjacent behavior for regressions." },
    ],
  },
];

/**
 * Who fills each role slot: the coordinator, then any standing member (including the coordinator)
 * whose role or domain text names the slot, then any ephemeral lane whose role, domain, purpose, or
 * skills match, then (when `skills` is given) a member with a skill named for it without ever
 * double-binding the same member to two different skill-inferred slots.
 */
export function bindRoleSlots(manifest: SquadManifest, skills: SkillsByMember = {}): Map<RoleSlot, SlotBinding> {
  const members = listFirstClassMembers(manifest);
  const coordinator = members[0]!;
  const specialists = members.slice(1);
  const roleCandidates = [...specialists, coordinator];
  const map = new Map<RoleSlot, SlotBinding>();
  map.set("coordinator", { member: coordinator.id });
  for (const slot of SPECIALIST_SLOTS) {
    const match = roleCandidates.find((m) => ROLE_MATCHERS[slot].test(m.role ?? "") || ROLE_MATCHERS[slot].test(m.domain ?? ""));
    if (match) {
      map.set(slot, { member: match.id });
      continue;
    }
    const eph = manifest.ephemerals.find(
      (e) =>
        ROLE_MATCHERS[slot].test(e.role ?? "") ||
        ROLE_MATCHERS[slot].test(e.domain ?? "") ||
        (!e.role && !e.domain && ROLE_MATCHERS[slot].test(e.purpose.split(/[:.\s]/, 1)[0] ?? "")),
    );
    if (eph) {
      map.set(slot, { member: eph.owner ?? coordinator.id, ephemeral: eph.id });
    }
  }
  for (const slot of SPECIALIST_SLOTS) {
    if (map.has(slot)) continue;
    const taken = new Set([...map.values()].map((binding) => binding.member));
    const skilled = roleCandidates.flatMap((m) => {
      const skill = skillForSlot(slot, skills[m.id] ?? m.skills ?? []);
      return skill ? [{ member: m.id, skill }] : [];
    });
    const match = skilled.find((entry) => !taken.has(entry.member));
    if (match) {
      map.set(slot, match);
      continue;
    }
    const skilledEph = manifest.ephemerals.flatMap((e) => {
      const skill = skillForSlot(slot, e.skills ?? []);
      return skill ? [{ member: e.owner ?? coordinator.id, skill, ephemeral: e.id }] : [];
    });
    if (skilledEph[0]) map.set(slot, skilledEph[0]);
  }
  return map;
}

/**
 * Recommends curated multi-agent workflows bound to `manifest`'s standing members, sorted by fit
 * score descending. Every returned workflow is validated acyclic via `computeWaves`. With `skills`,
 * a slot no role text names is bound through a member's skill and reported in `skillSlots`.
 */
export function recommendWorkflowPatterns(manifest: SquadManifest, skills?: SkillsByMember): RecommendedWorkflow[] {
  const bindings = bindRoleSlots(manifest, skills);
  const squadDomains = inferSquadDomains(manifest);
  const recommendations: RecommendedWorkflow[] = [];
  const sharedRoot = manifest.sandbox.enabled ? manifest.sharedMount : manifest.sharedDir;
  const artifactPath = (template: string) =>
    template.replaceAll("/squad/", () => sharedRoot.endsWith("/") ? sharedRoot : `${sharedRoot}/`);

  for (const pattern of WORKFLOW_PATTERNS) {
    if (!patternMatchesDomains(pattern, squadDomains)) continue;
    if (!pattern.requiredSlots.every((slot) => bindings.has(slot))) continue;

    const matchedRoles = [...new Set(pattern.steps.map((s) => s.slot))].filter((slot) => bindings.has(slot));
    const totalSlots = new Set(pattern.steps.map((s) => s.slot)).size;
    const score = Math.round((matchedRoles.length / totalSlots) * 100);

    // Only optional context gathering can drop out. Producers of required inputs must be present.
    const assigned = pattern.steps.filter(step => bindings.has(step.slot));
    const ids = new Set(assigned.map(step => step.id));
    const steps: SquadWorkflowStep[] = assigned.map((step) => {
      const target = bindings.get(step.slot)!;
      const needs = step.needs?.filter(id => ids.has(id));
      return {
        id: step.id,
        title: step.title,
        runner: target.member,
        ...(target.ephemeral ? { ephemeral: target.ephemeral } : {}),
        ...(needs?.length ? { needs } : {}),
        ...(step.notes ? { notes: step.notes } : {}),
        ...(step.priority ? { priority: step.priority } : {}),
        ...(step.inputs?.length ? { inputs: step.inputs.map(artifactPath) } : {}),
        ...(step.outputs?.length ? { outputs: step.outputs.map(artifactPath) } : {}),
        ...(step.check ? { check: artifactPath(step.check) } : {}),
      };
    });

    const workflow: SquadWorkflow = {
      id: pattern.id,
      name: pattern.name,
      goal: pattern.goal,
      steps,
    };
    // Throws only if a built-in pattern ever introduced a cycle.
    computeWaves(workflow.steps);

    const skillSlots = [...new Set(pattern.steps.map((s) => s.slot))].flatMap((slot): SkillSlot[] => {
      const binding = bindings.get(slot);
      return binding?.skill ? [{ slot, member: binding.member, skill: binding.skill }] : [];
    });

    recommendations.push({
      patternId: pattern.id,
      name: pattern.name,
      score,
      matchedRoles,
      why: pattern.why,
      workflow,
      ...(skillSlots.length ? { skillSlots } : {}),
    });
  }

  return recommendations.sort((a, b) => b.score - a.score || a.patternId.localeCompare(b.patternId));
}

export type OpenRoleSlot = { slot: SpecialistSlot; workflows: { id: string; name: string; required: boolean }[] };

/**
 * Unfilled roles and the workflow patterns that could use them.
 */
export function openRoleSlots(manifest: SquadManifest, skills: SkillsByMember = {}): OpenRoleSlot[] {
  const bindings = bindRoleSlots(manifest, skills);
  const squadDomains = inferSquadDomains(manifest);
  const matchingPatterns = WORKFLOW_PATTERNS.filter((pattern) => patternMatchesDomains(pattern, squadDomains));
  return SPECIALIST_SLOTS.filter((slot) => !bindings.has(slot)).flatMap((slot) => {
    const workflows = matchingPatterns.filter((pattern) => pattern.steps.some((step) => step.slot === slot)).map((pattern) => ({
      id: pattern.id,
      name: pattern.name,
      required: pattern.requiredSlots.includes(slot),
    }));
    return workflows.length ? [{ slot, workflows }] : [];
  });
}

function mermaidLabel(text: string): string {
  return text.replace(/"/g, "'").replace(/[\r\n]+/g, " ");
}

/** Renders a `SquadWorkflow` as a Mermaid `flowchart LR` diagram with approval gate diamonds. */
export function renderWorkflowMermaid(workflow: SquadWorkflow): string {
  const lines: string[] = ["flowchart LR"];
  for (const step of workflow.steps) {
    const label = mermaidLabel(`${step.title} (${step.runner})`);
    if (step.approval) {
      const gateId = `approve_${step.id}`;
      lines.push(`  ${gateId}{"${mermaidLabel(step.approval.prompt)}"}`);
      lines.push(`  ${step.id}["${label}"]`);
      lines.push(`  ${gateId} --> ${step.id}`);
    } else {
      lines.push(`  ${step.id}["${label}"]`);
    }
  }
  for (const step of workflow.steps) {
    for (const need of step.needs ?? []) {
      const target = step.approval ? `approve_${step.id}` : step.id;
      lines.push(`  ${need} --> ${target}`);
    }
  }
  return lines.join("\n") + "\n";
}
