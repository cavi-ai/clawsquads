// Workboard cards the preview's fake host answers with, as `workboard list --json` prints them.
// Times are offsets from "now", so "started 6 minutes ago" stays true however long the preview runs.
const MIN = 60_000;
const HOUR = 60 * MIN;

function card(now, spec) {
  const { id, title, status, agentId, labels, parent, priority = "normal", created, updated, started, completed, sessionKey, notes } = spec;
  return {
    id,
    title,
    status,
    priority,
    agentId,
    createdAt: now - created,
    updatedAt: now - updated,
    ...(started !== undefined ? { startedAt: now - started } : {}),
    ...(completed !== undefined ? { completedAt: now - completed } : {}),
    ...(labels ? { labels } : {}),
    ...(sessionKey ? { sessionKey, runId: "run-" + id } : {}),
    ...(notes ? { notes } : {}),
    metadata: {
      ...(parent ? { links: [{ type: "parent", targetCardId: parent }] } : {}),
      attempts: status === "todo" ? [] : [{ n: 1 }],
    },
    events: [
      { kind: "created", at: now - created },
      ...(started !== undefined ? [{ kind: "moved", at: now - started, fromStatus: "todo", toStatus: "running" }] : []),
      ...(status !== "todo" && status !== "running" ? [{ kind: "moved", at: now - updated, fromStatus: "running", toStatus: status }] : []),
    ],
  };
}

export const CREW_SESSIONS = {
  plan: "agent:crew-atlas:card-plan",
  refs: "agent:crew-scout:card-refs",
  hero: "agent:crew-brick:card-hero",
  copy: "agent:crew-hawk:card-copy",
  signup: "agent:crew-brick:card-signup",
};

// What each session said, as `chat.history` prints it; the review card's drawer shows the last answer.
export const CREW_HISTORIES = {
  [CREW_SESSIONS.copy]: [
    { role: "user", content: "Review the copy on the launch page." },
    { role: "assistant", content: [{ type: "toolCall", name: "read", arguments: { path: "launch/copy.md" } }] },
    { role: "toolResult", content: "launch/copy.md" },
    {
      role: "assistant",
      content: [{ type: "text", text: "The copy is clear and short. The headline promises one thing and the subhead backs it up. I fixed two typos and cut one sentence that repeated the call to action." }],
    },
  ],
};

export function crewCards(now) {
  return [
    card(now, { id: "card-plan", title: "Plan the launch page", status: "done", agentId: "crew-atlas", priority: "high", created: 26 * HOUR, updated: 20 * HOUR, started: 25 * HOUR, completed: 20 * HOUR, sessionKey: CREW_SESSIONS.plan, notes: "Outline, sections and the order they appear in." }),
    card(now, { id: "card-refs", title: "Find three reference sites", status: "done", agentId: "crew-scout", created: 25 * HOUR, updated: 19 * HOUR, started: 24 * HOUR, completed: 19 * HOUR, sessionKey: CREW_SESSIONS.refs, notes: "Three launch pages worth borrowing structure from." }),
    card(now, { id: "card-hero", title: "Build the hero section", status: "running", agentId: "crew-brick", priority: "high", created: 24 * HOUR, updated: 6 * MIN, started: 6 * MIN, sessionKey: CREW_SESSIONS.hero, notes: "Headline, subhead, one call to action." }),
    card(now, { id: "card-copy", title: "Review the copy", status: "review", agentId: "crew-hawk", created: 23 * HOUR, updated: 35 * MIN, started: 3 * HOUR, completed: 35 * MIN, sessionKey: CREW_SESSIONS.copy }),
    card(now, { id: "card-signup", title: "Fix the broken signup link", status: "blocked", agentId: "crew-brick", priority: "urgent", labels: ["bug"], created: 22 * HOUR, updated: 50 * MIN, started: 2 * HOUR, completed: 50 * MIN, sessionKey: CREW_SESSIONS.signup, notes: "The signup button points at a page that no longer exists." }),
    card(now, { id: "card-hero-review", title: "Review the hero section", status: "todo", agentId: "crew-hawk", parent: "card-hero", created: 5 * HOUR, updated: 5 * HOUR }),
    card(now, { id: "card-ship", title: "Ship the launch page", status: "todo", agentId: "crew-atlas", priority: "high", labels: ["feature"], created: 21 * HOUR, updated: 21 * HOUR }),
    card(now, { id: "card-announce", title: "Write the announcement", status: "todo", agentId: "crew-scout", parent: "card-ship", created: 4 * HOUR, updated: 4 * HOUR }),
  ];
}

export function devCards(now) {
  return [card(now, { id: "card-setup", title: "Make sure everyone is set up", status: "todo", agentId: "orion-lead", created: 3 * HOUR, updated: 3 * HOUR })];
}
