import { describe, expect, it } from "vitest";

import { createSquadMemoryCorpusSupplement } from "../../src/memory/corpus-supplement.js";
import { parseSquadManifest, type SquadManifest } from "../../src/manifest/squad-manifest.js";
import type {
  ForgetOptions,
  MemoryFact,
  MemoryScope,
  MemoryStore,
  RecallHit,
  RecallQuery,
  RememberInput,
} from "../../src/memory/types.js";

function manifest(): SquadManifest {
  const result = parseSquadManifest({
    schemaVersion: 1,
    id: "squad-alpha",
    sharedDir: "/srv/squads/alpha/shared",
    privateRoot: "/srv/squads/alpha/private",
    coordinator: { id: "member-one", role: "planner" },
    specialists: [{ id: "member-two", role: "builder", domain: "delivery" }],
  });
  if (!result.ok) {
    throw new Error(`fixture manifest invalid: ${result.errors.join("; ")}`);
  }
  return result.manifest;
}

/** Squad-shared visible to any caller; domain-shared visible by domain; a member fact by exact match. */
function visibleTo(factScope: MemoryScope, callerScope: MemoryScope): boolean {
  if (factScope.domain === undefined && factScope.member === undefined) {
    return true;
  }
  if (factScope.member !== undefined) {
    return factScope.domain === callerScope.domain && factScope.member === callerScope.member;
  }
  return factScope.domain === callerScope.domain;
}

/** In-memory MemoryStore double. `recall` ignores `limit` and returns every scope-visible, matching
 * fact unsorted, so the supplement's own cap/sort logic is what a "caps and sorts" test exercises. */
class FakeMemoryStore implements MemoryStore {
  readonly facts: MemoryFact[] = [];
  readonly scores = new Map<string, number>();

  seed(scope: MemoryScope, text: string, score = 0): MemoryFact {
    const id = `${scope.domain ?? "-"}:${scope.member ?? "-"}:${text}`;
    const now = new Date().toISOString();
    const fact: MemoryFact = { id, text, scope, createdAt: now, updatedAt: now };
    this.facts.push(fact);
    this.scores.set(id, score);
    return fact;
  }

  async remember(input: RememberInput): Promise<MemoryFact> {
    return this.seed(input.scope ?? {}, input.text);
  }

  async recall(query: RecallQuery): Promise<readonly RecallHit[]> {
    const scope = query.scope ?? {};
    const q = query.query.toLowerCase();
    return this.facts
      .filter((fact) => visibleTo(fact.scope, scope) && fact.text.toLowerCase().includes(q))
      .map((fact) => ({ fact, score: this.scores.get(fact.id) ?? 0 }));
  }

  async get(id: string): Promise<MemoryFact | undefined> {
    return this.facts.find((fact) => fact.id === id);
  }

  async forget(_id: string, _options?: ForgetOptions): Promise<boolean> {
    return true;
  }

  close(): void {}
}

function deps(squad: SquadManifest | null, store: FakeMemoryStore) {
  return {
    squadForMember: (agentId: string) =>
      squad && (squad.coordinator.id === agentId || squad.specialists.some((s) => s.id === agentId))
        ? squad
        : null,
    storeFor: () => store,
  };
}

describe("createSquadMemoryCorpusSupplement: search", () => {
  it("returns squad + own domain + own facts for a member, never a teammate's", async () => {
    const squad = manifest();
    const store = new FakeMemoryStore();
    store.seed({}, "squad wide fact");
    store.seed({ domain: "delivery" }, "delivery domain fact");
    store.seed({ domain: "delivery", member: "member-two" }, "member two private fact");
    store.seed({ member: "member-one" }, "member one private fact");
    const supplement = createSquadMemoryCorpusSupplement(deps(squad, store));

    const hits = await supplement.search({ query: "fact", agentId: "member-two" });

    expect(hits).toHaveLength(3);
    expect(hits.map((hit) => hit.snippet)).toEqual(
      expect.arrayContaining(["squad wide fact", "delivery domain fact", "member two private fact"]),
    );
    expect(hits.some((hit) => hit.snippet === "member one private fact")).toBe(false);
  });

  it("unknown agent gets nothing", async () => {
    const store = new FakeMemoryStore();
    const supplement = createSquadMemoryCorpusSupplement(deps(manifest(), store));
    expect(await supplement.search({ query: "x", agentId: "stranger" })).toEqual([]);
  });

  it("no agentId gets nothing", async () => {
    const store = new FakeMemoryStore();
    const supplement = createSquadMemoryCorpusSupplement(deps(manifest(), store));
    expect(await supplement.search({ query: "x" })).toEqual([]);
  });

  it("caps at maxResults and sorts by score, best match first", async () => {
    const squad = manifest();
    const store = new FakeMemoryStore();
    // Raw scores are an FTS5 rank: lower is the better match. Seeded out of rank order.
    store.seed({ member: "member-one" }, "note five", 5);
    store.seed({ member: "member-one" }, "note one", 1);
    store.seed({ member: "member-one" }, "note three", 3);
    store.seed({ member: "member-one" }, "note two", 2);
    store.seed({ member: "member-one" }, "note four", 4);
    const supplement = createSquadMemoryCorpusSupplement(deps(squad, store));

    const hits = await supplement.search({ query: "note", agentId: "member-one", maxResults: 3 });

    expect(hits.map((hit) => hit.snippet)).toEqual(["note one", "note two", "note three"]);
    // The exposed score is negated from the raw FTS rank, so higher is better here.
    expect(hits.map((hit) => hit.score)).toEqual([-1, -2, -3]);
  });

  it("maps to the host result shape", async () => {
    const squad = manifest();
    const store = new FakeMemoryStore();
    const fact = store.seed({ member: "member-one" }, "a fact worth finding");
    const supplement = createSquadMemoryCorpusSupplement(deps(squad, store));

    const [hit] = await supplement.search({ query: "worth", agentId: "member-one" });

    expect(hit).toMatchObject({
      corpus: "clawsquads",
      path: `squad/squad-alpha/${fact.id}`,
      kind: "fact",
      score: expect.any(Number),
      snippet: "a fact worth finding",
      id: fact.id,
      provenanceLabel: "squad memory (member-one)",
    });
  });
});

describe("createSquadMemoryCorpusSupplement: get", () => {
  it("returns the fact when in scope and null when not", async () => {
    const squad = manifest();
    const store = new FakeMemoryStore();
    const own = store.seed({ domain: "delivery", member: "member-two" }, "member two's own fact");
    const teammates = store.seed({ member: "member-one" }, "member one's own fact");
    const supplement = createSquadMemoryCorpusSupplement(deps(squad, store));

    const inScope = await supplement.get({ lookup: own.id, agentId: "member-two" });
    expect(inScope).toMatchObject({ corpus: "clawsquads", content: "member two's own fact", id: own.id });

    expect(await supplement.get({ lookup: teammates.id, agentId: "member-two" })).toBeNull();
  });

  it("resolves the supplement's own squad/<id>/<factId> path", async () => {
    const squad = manifest();
    const store = new FakeMemoryStore();
    const fact = store.seed({}, "squad wide fact");
    const supplement = createSquadMemoryCorpusSupplement(deps(squad, store));

    const result = await supplement.get({ lookup: `squad/squad-alpha/${fact.id}`, agentId: "member-one" });
    expect(result).toMatchObject({ content: "squad wide fact" });
  });

  it("unknown agent and missing fact both get null", async () => {
    const squad = manifest();
    const store = new FakeMemoryStore();
    const fact = store.seed({}, "squad wide fact");
    const supplement = createSquadMemoryCorpusSupplement(deps(squad, store));

    expect(await supplement.get({ lookup: fact.id, agentId: "stranger" })).toBeNull();
    expect(await supplement.get({ lookup: "missing", agentId: "member-one" })).toBeNull();
  });
});
