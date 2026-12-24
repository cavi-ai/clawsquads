// Classifies a SKILL.md body as a named-subagent persona or a plain procedure.
//
// The skills-list JSON the host exposes cannot answer this: modelVisible/blockedByAgentFilter are
// identical across every `source: openclaw-workspace` skill in a specialist's workspace regardless of
// kind. The split only shows up in the SKILL.md text itself — in a workspace of named subagents, every
// persona skill (chain-auditor, frontend-lead, devops-lead, security-lead, ...) transcludes the same
// shared subagent-contract.md footer (Use When tied to a $..._ROSTER variable, Output Contract via a
// ...-HANDOFF-CONTRACT.md file, Boundaries), because it IS one member of a named team with a roster,
// a handoff format, and cross-session state. A procedure skill (repo-diagnose, env-sync,
// migration-assistant, ...) never does: it has a
// "## Trigger" and/or "## Workflow" section and ends in a literal "## Output" example template,
// because it is a checklist for whichever agent happens to run it, not an agent with an identity.
//
// Pure: takes the file text, never touches disk (same seam as ephemeral-profile.ts) — the caller
// reads the SKILL.md and passes the string in, so this stays unit-testable without a filesystem.
// "unsure" is a first-class result, not a fallback dressed as a guess: a stub file, an empty file,
// or a file that trips signals from both camps at once all come back unsure rather than a coin flip.

export type SkillShape = "agent" | "tool" | "unsure";

export type SkillShapeVerdict = {
  shape: SkillShape;
  signals: string[];
};

type SignalRule = {
  /** Shown to the operator in `signals` when this rule fires. */
  label: string;
  test: (markdown: string) => boolean;
};

function hasSectionSignal(markdown: string, heading: string, signal: RegExp): boolean {
  return markdown.split(/(?=^#{1,2}[ \t]+)/m).some((section) => {
    if (!/^##[ \t]+/.test(section)) return false;
    const newline = section.indexOf("\n");
    return newline >= 0 && section.slice(2, newline).trim() === heading && signal.test(section.slice(newline + 1));
  });
}

// Every persona file in a named-subagent workspace carries at least one of these. None of the
// procedure files read while building this classifier (repo-diagnose, env-sync,
// migration-assistant) carry any of them.
const AGENT_SIGNALS: SignalRule[] = [
  {
    label: 'transcludes the shared persona footer ("../../references/subagent-contract.md")',
    test: (md) => /references\/subagent-contract\.md/.test(md),
  },
  {
    label: "ties itself to a named-agent roster ($..._ROSTER) instead of standing alone",
    test: (md) => hasSectionSignal(md, "Use When", /\$[A-Z][A-Z0-9_]*_ROSTER\b/),
  },
  {
    label: "hands off work through a persistent-identity contract (...-HANDOFF-CONTRACT.md)",
    test: (md) => hasSectionSignal(md, "Output Contract", /\b[A-Z][A-Z0-9-]*-HANDOFF-CONTRACT\b/),
  },
  {
    label: 'carries its own "## Graph" duties section (GRAPH-AGENT-STANZA.md) — a standing role',
    test: (md) => /GRAPH-AGENT-STANZA/.test(md),
  },
  {
    label: 'declares an explicit "## Identity" section',
    test: (md) => /^##\s*Identity\s*$/m.test(md),
  },
  {
    label: "reads and updates a persistent state/*.yaml file across sessions — memory, not a one-shot run",
    test: (md) => /^##\s*State\s*$/m.test(md) && /\bstate\/[\w.-]+\.ya?ml\b/.test(md),
  },
  {
    label: "opens with a blockquote directly under the title, framing a character rather than a task",
    test: (md) => opensWithBlockquote(md),
  },
  {
    label: "delegates git/PR mechanics to another named specialist instead of doing it itself",
    test: (md) => /\bNever commit\b/i.test(md) && /\bowns git\/PR mechanics\b/i.test(md),
  },
];

// Every procedure file read while building this classifier carries at least one of these. No
// persona file does — "## Output Contract" is deliberately excluded by requiring the heading to
// end the line, so it never collides with a persona's "## Output Contract" section.
const TOOL_SIGNALS: SignalRule[] = [
  {
    label: 'has a "## Trigger" section naming when to invoke it',
    test: (md) => /^##\s*Trigger\s*$/m.test(md),
  },
  {
    label: 'has a "## Workflow" section of ordered steps',
    test: (md) => /^##\s*Workflow\s*$/m.test(md),
  },
  {
    label: 'ends in a literal "## Output" example template rather than a persistent-state contract',
    test: (md) => /^##\s*Output\s*$/m.test(md),
  },
];

function matchSignals(markdown: string, rules: SignalRule[]): string[] {
  return rules.filter((rule) => rule.test(markdown)).map((rule) => rule.label);
}

/** True when the first non-blank line after the H1 title is a blockquote — the epigraph pattern
 * persona skills open with, immediately under their title. */
function opensWithBlockquote(markdown: string): boolean {
  const lines = markdown.split("\n");
  const h1Index = lines.findIndex((line) => /^#\s+\S/.test(line));
  if (h1Index === -1) return false;
  for (let i = h1Index + 1; i < Math.min(lines.length, h1Index + 6); i++) {
    const line = lines[i] ?? "";
    if (line.trim() === "") continue;
    return line.trimStart().startsWith(">");
  }
  return false;
}

/** Classifies a SKILL.md body as a named-subagent persona ("agent"), a plain procedure ("tool"),
 * or "unsure" — returned for empty input, a stub with no structural markers, and the rare file
 * that trips signals from both camps at once (conflicting evidence is never resolved by guessing).
 * `signals` names the evidence for every branch, including "unsure", so the caller can show the
 * operator why. */
export function classifySkillShape(markdown: string): SkillShapeVerdict {
  if (markdown.trim() === "") {
    return { shape: "unsure", signals: ["input is empty"] };
  }

  const agentSignals = matchSignals(markdown, AGENT_SIGNALS);
  const toolSignals = matchSignals(markdown, TOOL_SIGNALS);

  if (agentSignals.length > 0 && toolSignals.length === 0) {
    return { shape: "agent", signals: agentSignals };
  }
  if (toolSignals.length > 0 && agentSignals.length === 0) {
    return { shape: "tool", signals: toolSignals };
  }
  if (agentSignals.length > 0 && toolSignals.length > 0) {
    return { shape: "unsure", signals: [...agentSignals, ...toolSignals] };
  }
  return { shape: "unsure", signals: ["no persona markers and no procedure markers found in the body"] };
}

/** Strips a leading YAML frontmatter block and returns its declared `name`/`description`, so a
 * caller can show the name the skill author chose rather than the directory it lives in (the two
 * can differ: a "chain" directory may declare `name: chain-auditor`). Handles a plain scalar
 * (`description: text`) and a folded block scalar (`description: >` followed by indented lines,
 * joined with spaces per YAML folding) — workspace SKILL.md files use both. Missing or
 * unclosed frontmatter returns `{}` rather than throwing; this never blocks classifySkillShape,
 * which works from the raw markdown regardless. */
export function extractSkillFrontmatter(markdown: string): { name?: string; description?: string } {
  if (!markdown.startsWith("---\n")) return {};
  const lines = markdown.split("\n");
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i] === "---") {
      end = i;
      break;
    }
  }
  if (end === -1) return {};

  const result: { name?: string; description?: string } = {};
  const fmLines = lines.slice(1, end);
  for (let i = 0; i < fmLines.length; i++) {
    const line = fmLines[i] ?? "";
    const match = /^(name|description):\s?(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1] as "name" | "description";
    const rest = (match[2] ?? "").trim();

    if (rest === ">" || rest === "|") {
      const folded = rest === ">";
      const block: string[] = [];
      let j = i + 1;
      while (j < fmLines.length && /^\s+\S/.test(fmLines[j] ?? "")) {
        block.push((fmLines[j] ?? "").trim());
        j++;
      }
      result[key] = folded ? block.filter(Boolean).join(" ") : block.join("\n");
      i = j - 1;
      continue;
    }

    result[key] = stripQuotes(rest);
  }
  return result;
}

function stripQuotes(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1);
    }
  }
  return value;
}
