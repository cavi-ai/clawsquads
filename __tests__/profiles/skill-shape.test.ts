import { describe, expect, it } from "vitest";
import { classifySkillShape, extractSkillFrontmatter } from "../../src/profiles/skill-shape.js";

// Fixtures follow the shape of SKILL.md files in a workspace of named subagents: just enough body
// to carry the structural markers the classifier reads.

const CHAIN_AUDITOR = `---
name: chain-auditor
description: >
  Smart contract engineering for the ticketing platform — Solidity, Foundry, Base L2,
  diamond proxies, NFT tickets. Use for smart contracts, Solidity, Foundry.
---

# Chain Auditor — Smart Contract Specialist

> "Measure twice, deploy once." — Chain Auditor
> Scope: **contracts only.** Never touches backend/frontend files. The release lead handles git/PR mechanics.

## State

Read \`state/chain-state.yaml\` at session start for runtime context:
- Network configs (chain IDs, RPCs, deployed proxy addresses)
- Last audit, deploy, and test status

## Hard Rules (Non-Negotiable)

6. **NEVER commit** — the release lead owns git/PR mechanics; Chain Auditor produces artifacts only

## Use When
- The task maps to this skill's domain in $TEAM_ROSTER.
- The assigned agent needs execution guidance, constraints, and deterministic validation for this domain.

## Output Contract

See \`../../references/subagent-contract.md\` § Output Contract. JSON handoff: \`../../references/TEAM-HANDOFF-CONTRACT.md\` §2.

## Boundaries

See \`../../references/subagent-contract.md\` § Boundaries.

## Graph

Graph duties (R1–R5): \`../../references/GRAPH-AGENT-STANZA.md\`.
`;

const FRONTEND_LEAD = `---
name: frontend-lead
description: >
  Frontend engineering for the platform portals — React 19, Vite, TailwindCSS, shadcn/ui.
  Use for frontend, React, UI, portal, component, shadcn, Tailwind, Vite, demo mode tasks.
---

# Portal Frontend Engineering (Frontend Lead)

## Identity

**Frontend Lead** — Frontend specialist for the platform portals.
One portal per task. Never touches backend files. Never commits; the release lead owns git/PR mechanics.

## State

Read \`state/frontend-state.yaml\` at session start for runtime context.

## Use When
- The task maps to this skill's domain in $TEAM_ROSTER.

## Output Contract

See \`../../references/subagent-contract.md\` § Output Contract. JSON handoff: \`../../references/TEAM-HANDOFF-CONTRACT.md\` §2.

## Boundaries

See \`../../references/subagent-contract.md\` § Boundaries.
`;

const DEVOPS_LEAD = `---
name: devops-lead
description: >
  Kubernetes operations covering Kustomize overlays, kubectl commands,
  GitHub Actions + ArgoCD, NGINX ingress, container registry and secrets vault.
---

# Kubernetes + Kustomize Operations

## State

Read \`state/infra-state.yaml\` at session start for runtime context:
- Cluster health and last check timestamp
- Deployment status per environment (dev/staging/prod)

## Use When
- The task maps to this skill's domain in $TEAM_ROSTER.

## Output Contract

See \`../../references/subagent-contract.md\` § Output Contract. JSON handoff: \`../../references/TEAM-HANDOFF-CONTRACT.md\` §2.

## Boundaries

See \`../../references/subagent-contract.md\` § Boundaries.
`;

const SECURITY_LEAD = `---
name: security-lead
description: >
  Security auditing — Slither, oxlint, credential scanning, dependency CVE auditing,
  and OWASP Top 10. Covers smart contracts, backends, frontends, K8s, and supply chain.
---

# Security Lead — Platform Security Auditor

> Read-only analysis. Report findings with severity. Never modify production code.
> All git/PR mechanics go through the release lead — Security Lead flags, never fixes unilaterally.

## Core Principles

1. **Read-only always** — Report findings, recommend fixes. Never edit production code.
8. **Never commit** — the release lead owns git/PR mechanics. Security Lead produces reports only.

## Use When
- The task maps to this skill's domain in $TEAM_ROSTER.

## Output Contract

See \`../../references/subagent-contract.md\` § Output Contract. JSON handoff: \`../../references/TEAM-HANDOFF-CONTRACT.md\` §2.

## Boundaries

See \`../../references/subagent-contract.md\` § Boundaries.
`;

const REPO_DIAGNOSE = `---
name: repo-diagnose
description: Diagnose failing local repositories/services quickly and produce a structured root-cause report with actionable fixes. Use when a user reports errors, failing tests, broken builds.
---

# Repo Diagnose

Perform fast, repeatable triage for software repos with minimal back-and-forth.

## Workflow

1. Scope the problem
- Identify repo(s), expected behavior, actual behavior, and urgency.

2. Reproduce and capture evidence
- Run the minimal command that reproduces failure.

7. Report in standard format
Use this template exactly:

## Summary
- One-line diagnosis and impact.

## Operating rules
- Prefer non-destructive diagnostics first.
- Never invent logs or command output.
`;

const ENV_SYNC = `---
name: env-sync
description: Audit and sync environment variables across all platform services. Ensure .env.example is complete, no missing vars, no secrets in code.
---

# Env Sync

## Trigger
- Before deploy
- When a new service or env var is added

## Audit pattern
\`\`\`bash
grep -rh "process\\.env\\." "$APP_ROOT/<service>/src" --include="*.ts"
\`\`\`

## Hard rule
Secrets must NEVER be in .env.example — use placeholder like \`your-secret-here\`.

## Output
\`\`\`
=== Env Sync Audit: auth ===
In code but missing from .env.example:
  - REDIS_CACHE_TTL
RESULT: 1 missing var — update .env.example
\`\`\`
`;

const MIGRATION_ASSISTANT = `---
name: migration-assistant
description: Prisma migration assistant. Create, validate, and document database migrations safely.
---

# Migration Assistant

## Trigger
- Schema changes needed
- "create migration" request

## Migration workflow (mandatory order)
1. **Plan**: describe what's changing and why
2. **Validate current schema**: \`npx prisma validate\`

## Output
\`\`\`
=== Migration: add_ticket_metadata ===
Operation: ADD COLUMN tickets.metadata JSONB NULLABLE
\`\`\`
`;

const STUB = `---
name: my-stub
description: does a thing
---

# My Stub

Just a title, nothing else here yet.
`;

describe("classifySkillShape", () => {
  it.each([
    ["chain-auditor", CHAIN_AUDITOR],
    ["frontend-lead", FRONTEND_LEAD],
    ["devops-lead", DEVOPS_LEAD],
    ["security-lead", SECURITY_LEAD],
  ])("classifies the %s persona as agent, with evidence", (_name, markdown) => {
    const verdict = classifySkillShape(markdown);
    expect(verdict.shape).toBe("agent");
    expect(verdict.signals.length).toBeGreaterThan(0);
  });

  it.each([
    ["repo-diagnose", REPO_DIAGNOSE],
    ["env-sync", ENV_SYNC],
    ["migration-assistant", MIGRATION_ASSISTANT],
  ])("classifies the %s procedure as tool, with evidence", (_name, markdown) => {
    const verdict = classifySkillShape(markdown);
    expect(verdict.shape).toBe("tool");
    expect(verdict.signals.length).toBeGreaterThan(0);
  });

  it("classifies a title-only stub as unsure, never a guess", () => {
    const verdict = classifySkillShape(STUB);
    expect(verdict.shape).toBe("unsure");
  });

  it("classifies empty input as unsure and never throws", () => {
    expect(() => classifySkillShape("")).not.toThrow();
    const verdict = classifySkillShape("");
    expect(verdict.shape).toBe("unsure");
    expect(verdict.signals.length).toBeGreaterThan(0);
  });

  it("classifies whitespace-only input as unsure and never throws", () => {
    expect(() => classifySkillShape("   \n\n\t  ")).not.toThrow();
    expect(classifySkillShape("   \n\n\t  ").shape).toBe("unsure");
  });

  it("names the persona-contract evidence for a subagent skill", () => {
    const verdict = classifySkillShape(CHAIN_AUDITOR);
    expect(verdict.signals.some((s) => s.includes("subagent-contract.md"))).toBe(true);
    expect(verdict.signals.some((s) => s.includes("_ROSTER"))).toBe(true);
    expect(verdict.signals.some((s) => s.includes("HANDOFF-CONTRACT.md"))).toBe(true);
  });

  it("reads any team's roster variable and handoff contract name, not one team's", () => {
    const persona = "# Scout\n\n## Use When\n- Listed in $CREW_ROSTER.\n\n## Output Contract\nFollow CREW-HANDOFF-CONTRACT.\n";
    const verdict = classifySkillShape(persona);
    expect(verdict.shape).toBe("agent");
    expect(verdict.signals).toHaveLength(2);
  });

  it("keeps roster variables and handoff filenames in procedure steps from counting as persona evidence", () => {
    const procedure = "# Update on-call\n\n## Workflow\n1. Read $ON_CALL_ROSTER.\n2. Update ON-CALL-HANDOFF-CONTRACT.md.\n";
    expect(classifySkillShape(procedure).shape).toBe("tool");
  });

  it("names the procedure evidence for a tool skill", () => {
    const verdict = classifySkillShape(ENV_SYNC);
    expect(verdict.signals.some((s) => s.includes("Trigger"))).toBe(true);
    expect(verdict.signals.some((s) => s.includes("Output"))).toBe(true);
  });

  it("falls back to unsure when a file trips markers from both camps", () => {
    const mixed = `${CHAIN_AUDITOR}\n\n## Trigger\n- Before deploy\n\n## Workflow\n1. Do the thing\n`;
    const verdict = classifySkillShape(mixed);
    expect(verdict.shape).toBe("unsure");
    expect(verdict.signals.length).toBeGreaterThan(0);
  });

  it("does not mistake a persona's Output Contract heading for a procedure's Output template", () => {
    // CHAIN_AUDITOR has "## Output Contract" but no standalone "## Output" heading.
    const verdict = classifySkillShape(CHAIN_AUDITOR);
    expect(verdict.shape).toBe("agent");
  });
});

describe("extractSkillFrontmatter", () => {
  it("joins a folded (>) description into one line and keeps the declared name", () => {
    const fm = extractSkillFrontmatter(CHAIN_AUDITOR);
    expect(fm.name).toBe("chain-auditor");
    expect(fm.description).toBe(
      "Smart contract engineering for the ticketing platform — Solidity, Foundry, Base L2, " +
        "diamond proxies, NFT tickets. Use for smart contracts, Solidity, Foundry.",
    );
  });

  it("reads a single-line scalar description", () => {
    const fm = extractSkillFrontmatter(REPO_DIAGNOSE);
    expect(fm.name).toBe("repo-diagnose");
    expect(fm.description).toContain("Diagnose failing local repositories/services quickly");
  });

  it("returns the declared frontmatter name, distinct from the directory name", () => {
    // A "chain" directory declares name: chain-auditor — the caller wants the latter.
    expect(extractSkillFrontmatter(CHAIN_AUDITOR).name).not.toBe("chain");
  });

  it("returns {} for markdown with no frontmatter, without throwing", () => {
    expect(() => extractSkillFrontmatter("# Just a heading\n")).not.toThrow();
    expect(extractSkillFrontmatter("# Just a heading\n")).toEqual({});
  });

  it("returns {} for an unclosed frontmatter block, without throwing", () => {
    const unclosed = "---\nname: broken\ndescription: never closed\n\n# Heading\n";
    expect(() => extractSkillFrontmatter(unclosed)).not.toThrow();
    expect(extractSkillFrontmatter(unclosed)).toEqual({});
  });

  it("returns {} for empty input, without throwing", () => {
    expect(() => extractSkillFrontmatter("")).not.toThrow();
    expect(extractSkillFrontmatter("")).toEqual({});
  });
});
