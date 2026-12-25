// The memory contract, stated here rather than imported, so the store is a self-contained part of
// this plugin: a squad's memory has no dependency outside the manifest that describes the squad.
//
// Scope is the whole access model. There are three levels and nothing else:
//   {}                 the squad — every standing member reads and writes it
//   { domain }         one domain — the specialists that own it
//   { member }         one member — nobody else
// A `member` may carry a `domain` (that member's facts, filed under its domain) or stand alone
// (the coordinator, and any specialist that declares no domain).

export type MemoryScope = {
  domain?: string;
  member?: string;
};

export type MemoryFact = {
  /** Content-addressed over text + scope, so remembering the same thing twice is one fact. */
  id: string;
  text: string;
  scope: MemoryScope;
  tags?: readonly string[];
  /** Free-form provenance: which run, which teammate, which document. */
  source?: string;
  createdAt: string;
  updatedAt: string;
};

export type RememberInput = {
  text: string;
  scope?: MemoryScope;
  tags?: readonly string[];
  source?: string;
};

export type RecallQuery = {
  query: string;
  scope?: MemoryScope;
  /** Squad-wide facts only: a member's `shared` recall. The empty scope alone is the operator's view of every fact. */
  sharedOnly?: boolean;
  limit?: number;
};

export type RecallHit = {
  fact: MemoryFact;
  /** An external search result with no writable squad record. */
  readOnly?: true;
  /** Lower is a better match (FTS5 rank). Compare hits, do not read it as a percentage. */
  score: number;
};

export type ForgetOptions = {
  /**
   * Scopes the caller is allowed to delete from. Omitted means unrestricted, which is for the
   * operator; a squad member always passes its own writable scopes, because a fact id is derived
   * from its text and a member that guesses one must not be able to delete a teammate's fact.
   */
  allowedScopes?: readonly MemoryScope[];
};

export type MemoryStore = {
  remember(input: RememberInput): Promise<MemoryFact>;
  recall(query: RecallQuery): Promise<readonly RecallHit[]>;
  /** A single fact by id, regardless of scope — the caller checks scope itself. */
  get(id: string): Promise<MemoryFact | undefined>;
  forget(id: string, options?: ForgetOptions): Promise<boolean>;
  close(): void;
};
