// Writes the memory-wiki vault the LIBRARY view reads, in the page format src/wiki-vault.ts parses.
import fs from "node:fs/promises";
import path from "node:path";

function page({ id, title, pageType, agents, sourceIds = [], updatedAt, provenance, body }) {
  const list = (key, items) => (items.length ? key + ":\n" + items.map((i) => "  - " + i).join("\n") : key + ": []");
  return [
    "---",
    "pageType: " + pageType,
    "id: " + id,
    'title: "' + title + '"',
    list("bridgeAgentIds", agents),
    list("sourceIds", sourceIds),
    "updatedAt: " + updatedAt,
    "status: active",
    ...(provenance ? ["provenanceLabel: " + provenance] : []),
    "---",
    body,
    "",
  ].join("\n");
}

async function put(vault, rel, text) {
  const file = path.join(vault, ...rel.split("/"));
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, text, "utf8");
}

const DREAM_LINES = [
  "Consolidated 14 short-term recalls into the daily log.",
  "Promoted nothing; every candidate scored below the threshold.",
  "Merged duplicate notes about the dev gateway restart.",
  "Light sleep pass: 6 snippets staged, 2 dropped as stale.",
  "REM pass: no new themes.",
];

/** 58 "Memory Bridge" source pages for one host agent: 56 dreaming days, the event journal and MEMORY. */
async function writeBridgePages(vault, agentId) {
  const first = Date.UTC(2026, 9, 1);
  for (let day = 0; day < 56; day += 1) {
    const stamp = new Date(first + day * 86_400_000).toISOString();
    const date = stamp.slice(0, 10);
    await put(
      vault,
      "sources/bridge-" + agentId + "-dreaming-" + date + ".md",
      page({
        id: "source.bridge." + agentId + ".dreaming-" + date,
        title: "Memory Bridge (" + agentId + "): dreaming / " + date,
        pageType: "source",
        agents: [agentId],
        updatedAt: stamp,
        provenance: "memory/dreaming/" + date + ".md",
        body: "# Dreaming " + date + "\n\n- " + DREAM_LINES[day % DREAM_LINES.length] + "\n- " + DREAM_LINES[(day + 2) % DREAM_LINES.length] + "\n",
      }),
    );
  }
  const base = { pageType: "source", agents: [agentId], updatedAt: "2026-12-18T09:00:00.000Z" };
  await put(vault, "sources/bridge-" + agentId + "-event-journal.md", page({ ...base, id: "source.bridge." + agentId + ".event-journal", title: "Memory Bridge (" + agentId + "): event journal", provenance: "memory/events.jsonl", body: "# Event journal\n\n- 212 events since the last compile.\n" }));
  await put(vault, "sources/bridge-" + agentId + "-memory.md", page({ ...base, id: "source.bridge." + agentId + ".memory", title: "Memory Bridge (" + agentId + "): MEMORY", provenance: "MEMORY.md", body: "# MEMORY\n\n- Prefers short answers.\n- Dev gateway runs on the second machine.\n" }));
}

/** A small, hand-linked slice for the Crew squad so its LIBRARY map has real shape. */
async function writeCrewPages(vault) {
  const at = (day) => "2026-12-" + String(day).padStart(2, "0") + "T10:00:00.000Z";
  const p = (rel, spec) => put(vault, rel, page(spec));
  await p("sources/launch-brief.md", { id: "source.launch-brief", title: "Launch brief", pageType: "source", agents: ["crew-atlas"], updatedAt: at(15), provenance: "shared/plan.md", body: "# Launch brief\n\nOne page, one promise, one button. See [[concepts/audience]] and [[concepts/tone-of-voice]].\n" });
  await p("concepts/audience.md", { id: "concept.audience", title: "Audience", pageType: "concept", agents: ["crew-scout"], updatedAt: at(16), body: "# Audience\n\nSolo founders who read the page once, on a phone.\n" });
  await p("concepts/tone-of-voice.md", { id: "concept.tone-of-voice", title: "Tone of voice", pageType: "concept", agents: ["crew-hawk", "crew-scout"], updatedAt: at(17), body: "# Tone of voice\n\nPlain, specific, no exclamation marks.\n" });
  await p("entities/reference-sites.md", { id: "entity.reference-sites", title: "Reference sites", pageType: "entity", agents: ["crew-scout"], updatedAt: at(17), sourceIds: ["source.launch-brief"], body: "# Reference sites\n\nThree launch pages with a single call to action. Feeds [[syntheses/launch-plan]].\n" });
  await p("syntheses/launch-plan.md", { id: "synthesis.launch-plan", title: "Launch plan", pageType: "synthesis", agents: ["crew-atlas", "crew-brick", "crew-hawk"], updatedAt: at(18), body: "# Launch plan\n\nPlan, build the hero, review the copy, ship. Built on [[sources/launch-brief]] and [[entities/reference-sites]].\n" });
}

export async function writeWiki(vault) {
  await fs.mkdir(vault, { recursive: true });
  await writeBridgePages(vault, "orion-lead");
  await writeCrewPages(vault);
}
