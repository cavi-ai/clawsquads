// Squad memory: canonical markdown, plus a derived SQLite/FTS5 index for recall.
//
// Markdown is the source of truth and the index is disposable — delete `.index.sqlite` and the next
// recall rebuilds it from the files. That split is deliberate: a squad's memory should survive this
// plugin, and an operator should be able to read and edit it with nothing but a text editor.
//
// Uses `node:sqlite`, which is why the package requires Node >= 22. No native dependency, no build
// step, nothing for an operator to install.

import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { readFile, readdir, stat, mkdir } from "node:fs/promises";
import { join } from "node:path";

import { factId, atomicWrite, withWriteLock } from "./fact-file.js";
import { withImmediateTx } from "../ledger/sqlite-tx.js";
import { parseFacts, serializeFacts, detectDrift, normalizeFactText, type SquadFact } from "./fact-format.js";
import { factsFilePath, indexPath } from "./paths.js";
import type {
  ForgetOptions,
  MemoryFact,
  MemoryScope,
  MemoryStore,
  RecallHit,
  RecallQuery,
  RememberInput,
} from "./types.js";

/** Raised instead of overwriting a file something else wrote outside this format. */
export class MemoryDriftError extends Error {
  constructor(
    public readonly filePath: string,
    public readonly backupPath: string | undefined,
  ) {
    super(
      `external drift detected in ${filePath}; backed up to ${backupPath ?? "(backup failed)"}. ` +
        `The write was refused rather than clobber content written outside the fact format.`,
    );
    this.name = "MemoryDriftError";
  }
}

/** Raised when a caller asks to forget a fact that sits outside the scopes it may write. */
export class MemoryScopeDeniedError extends Error {
  constructor(
    public readonly factId: string,
    public readonly scope: MemoryScope,
  ) {
    super(`fact ${factId} belongs to another scope and was not removed`);
    this.name = "MemoryScopeDeniedError";
  }
}

type ScopeFile = { file: string; domain?: string; member?: string };

type FactRow = {
  id: string;
  domain: string | null;
  member: string | null;
  text: string;
  tags: string | null;
  source: string | null;
  created_at: string;
  updated_at: string;
  source_file: string;
};

export type SquadMemoryStoreOptions = {
  /** Absolute directory holding the squad's memory tree. Resolved by the caller, never guessed. */
  baseDir: string;
};

export class SquadMemoryStore implements MemoryStore {
  private readonly baseDir: string;
  private db: DatabaseSync | undefined;

  constructor(options: SquadMemoryStoreOptions) {
    if (!options.baseDir || !options.baseDir.trim()) {
      throw new Error("SquadMemoryStore: baseDir is required");
    }
    this.baseDir = options.baseDir;
  }

  async remember(input: RememberInput): Promise<MemoryFact> {
    const text = normalizeFactText(input.text);
    if (!text) {
      throw new Error("remember(): text is empty");
    }
    const scope = normalizeScope(input.scope);
    const file = factsFilePath(this.baseDir, scope); // validates the scope segments too
    const id = factId(text, scope);

    return withWriteLock(file, async () => {
      const raw = await readRawOrEmpty(file);
      const drift = await detectDrift(file, raw);
      if (drift.drifted) {
        throw new MemoryDriftError(file, drift.backupPath);
      }
      const parsed = parseFacts(raw);
      const now = new Date().toISOString();

      const existingIndex = parsed.findIndex((fact) => fact.text === text);
      const prior = existingIndex >= 0 ? parsed[existingIndex] : undefined;
      const createdAt =
        existingIndex >= 0 ? (prior!.createdAt ?? this.factById(id)?.createdAt ?? now) : now;
      const tags = input.tags ?? prior?.tags;
      const source = input.source ?? prior?.source;

      const fact: MemoryFact = { id, text, scope, tags, source, createdAt, updatedAt: now };

      const rewritten: SquadFact[] = parsed.map((entry) =>
        entry.text === text
          ? { id, text, tags, source, createdAt, updatedAt: now }
          : {
              id: entry.id ?? factId(entry.text, scope),
              text: entry.text,
              tags: entry.tags,
              source: entry.source,
              createdAt: entry.createdAt ?? now,
              updatedAt: entry.updatedAt ?? now,
            },
      );
      if (existingIndex < 0) {
        rewritten.push({ id, text, tags, source, createdAt, updatedAt: now });
      }
      await atomicWrite(file, serializeFacts(rewritten, scope));

      await this.refreshFile({ file, ...scope });
      return fact;
    });
  }

  async recall(query: RecallQuery): Promise<readonly RecallHit[]> {
    const text = query.query.trim();
    if (!text) {
      return [];
    }
    const scope = normalizeScope(query.scope);
    const limit = query.limit && query.limit > 0 ? Math.floor(query.limit) : 20;

    if (query.sharedOnly) await this.refreshFile({ file: factsFilePath(this.baseDir, {}) });
    else await this.refreshScope(scope);
    const db = this.ensureDb();

    const match = escapeFts5(text);
    if (!match) {
      // The query was nothing but FTS5 operators or empties; there is no term to match.
      return [];
    }

    const { clause, params } = query.sharedOnly ? { clause: `AND ${SQUAD_SHARED}`, params: [] } : scopeFilter(scope);
    const rows = db
      .prepare(
        `SELECT f.id, f.domain, f.member, f.text, f.tags, f.source, f.created_at, f.updated_at, ` +
          `f.source_file, facts_fts.rank AS score ` +
          `FROM facts_fts JOIN facts f ON f.id = facts_fts.id ` +
          `WHERE facts_fts MATCH ? ${clause} ORDER BY facts_fts.rank LIMIT ?`,
      )
      .all(match, ...params, limit) as Array<FactRow & { score: number }>;

    return rows.map((row) => ({ fact: rowToFact(row), score: row.score }));
  }

  async get(id: string): Promise<MemoryFact | undefined> {
    const cached = this.factRowById(id);
    if (cached) {
      await this.refreshFile({ file: cached.source_file, ...rowScope(cached) });
      const fresh = this.factById(id);
      if (fresh) return fresh;
    }
    await this.refreshAll();
    return this.factById(id);
  }

  async forget(id: string, options: ForgetOptions = {}): Promise<boolean> {
    await this.refreshAll();
    const row = this.factRowById(id);
    if (!row) {
      return false;
    }
    const file = row.source_file;
    const scope = rowScope(row);
    if (options.allowedScopes && !options.allowedScopes.some((allowed) => sameScope(allowed, scope))) {
      throw new MemoryScopeDeniedError(id, scope);
    }

    return withWriteLock(file, async () => {
      const raw = await readRawOrEmpty(file);
      const drift = await detectDrift(file, raw);
      if (drift.drifted) {
        throw new MemoryDriftError(file, drift.backupPath);
      }
      const parsed = parseFacts(raw);
      const kept = parsed.filter((fact) => (fact.id ?? factId(fact.text, scope)) !== id);
      if (kept.length === parsed.length) {
        await this.refreshFile({ file, ...scope });
        return false;
      }
      const now = new Date().toISOString();
      await atomicWrite(
        file,
        serializeFacts(
          kept.map((fact) => ({
            id: fact.id ?? factId(fact.text, scope),
            text: fact.text,
            tags: fact.tags,
            source: fact.source,
            createdAt: fact.createdAt ?? now,
            updatedAt: fact.updatedAt ?? now,
          })),
          scope,
        ),
      );
      await this.refreshFile({ file, ...scope });
      return true;
    });
  }

  close(): void {
    this.db?.close();
    this.db = undefined;
  }

  // ---- derived index --------------------------------------------------------

  private ensureDb(): DatabaseSync {
    if (this.db) {
      return this.db;
    }
    // A recall can be the very first thing a squad does, so the tree may not exist yet; SQLite
    // will not create a database in a directory that is not there.
    mkdirSync(this.baseDir, { recursive: true });
    const db = new DatabaseSync(indexPath(this.baseDir));
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    db.exec(`
      CREATE TABLE IF NOT EXISTS facts (
        id TEXT PRIMARY KEY,
        domain TEXT,
        member TEXT,
        text TEXT NOT NULL,
        tags TEXT,
        source TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        source_file TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS index_meta (
        source_file TEXT PRIMARY KEY,
        source_mtime REAL NOT NULL,
        source_identity TEXT
      );
      CREATE INDEX IF NOT EXISTS facts_source_file ON facts(source_file);
      CREATE VIRTUAL TABLE IF NOT EXISTS facts_fts USING fts5(
        text, id UNINDEXED, domain UNINDEXED, member UNINDEXED
      );
    `);
    // Old rows lack a file identity and will be reconciled on first use.
    const hasIdentity = () => db.prepare("SELECT 1 FROM pragma_table_info('index_meta') WHERE name = 'source_identity'").get();
    if (!hasIdentity()) withImmediateTx(db, () => {
      if (!hasIdentity()) db.exec("ALTER TABLE index_meta ADD COLUMN source_identity TEXT");
    });
    this.db = db;
    return db;
  }

  private factRowById(id: string): FactRow | undefined {
    return this.ensureDb().prepare("SELECT * FROM facts WHERE id = ?").get(id) as
      | FactRow
      | undefined;
  }

  private factById(id: string): MemoryFact | undefined {
    const row = this.factRowById(id);
    return row ? rowToFact(row) : undefined;
  }

  // ---- staleness / rebuild --------------------------------------------------

  /** Reindex exactly the files a scope can read, so one member's recall never walks the whole tree. */
  private async refreshScope(scope: MemoryScope): Promise<void> {
    if (scope.domain === undefined && scope.member === undefined) {
      await this.refreshAll();
      return;
    }
    await this.refreshFile({ file: factsFilePath(this.baseDir, {}) });
    if (scope.domain !== undefined) {
      await this.refreshFile({
        file: factsFilePath(this.baseDir, { domain: scope.domain }),
        domain: scope.domain,
      });
    }
    if (scope.member !== undefined) {
      await this.refreshFile({
        file: factsFilePath(this.baseDir, scope),
        ...(scope.domain !== undefined ? { domain: scope.domain } : {}),
        member: scope.member,
      });
    }
  }

  private async refreshAll(): Promise<void> {
    const files = await this.scopeFiles();
    const known = new Set(files.map(({ file }) => file));
    // A deleted member file or entire domain disappears from the directory listing.
    const indexed = this.ensureDb().prepare("SELECT source_file FROM index_meta").all() as { source_file: string }[];
    for (const { source_file } of indexed) {
      if (!known.has(source_file)) await this.refreshFile({ file: source_file }, true);
    }
    for (const scopeFile of files) {
      await this.refreshFile(scopeFile);
    }
  }

  private async refreshFile(scopeFile: ScopeFile, removeMissingOnly = false): Promise<void> {
    const { file } = scopeFile;
    const db = this.ensureDb();
    const version = db.prepare("SELECT source_identity FROM index_meta WHERE source_file = ?");
    // Never let a slow read publish an older snapshot over a concurrent writer.
    for (let attempt = 0; attempt < 3; attempt++) {
      const before = version.get(file)?.source_identity;
      const disk = await sourceVersion(file);
      if (disk?.identity === before || (disk && removeMissingOnly)) return;
      const raw = disk ? await readRawOrEmpty(file) : "";
      if (disk && (await sourceVersion(file))?.identity !== disk.identity) continue;
      const parsed = parseFacts(raw);
      const committed = withImmediateTx(db, () => {
        if (version.get(file)?.source_identity !== before) return false;
        this.reconcile(scopeFile, parsed);
        if (disk) {
          db.prepare(
            "INSERT INTO index_meta (source_file, source_mtime, source_identity) VALUES (?, ?, ?) " +
            "ON CONFLICT(source_file) DO UPDATE SET source_mtime=excluded.source_mtime, source_identity=excluded.source_identity",
          ).run(file, disk.mtime, disk.identity);
        } else {
          db.prepare("DELETE FROM index_meta WHERE source_file = ?").run(file);
        }
        return true;
      });
      if (committed) return;
    }
    throw new Error(`Memory changed during indexing: ${file}`);
  }

  /** The caller commits the rows, search entries and file version together. */
  private reconcile({ file, ...scope }: ScopeFile, parsed: ReturnType<typeof parseFacts>): void {
    const db = this.ensureDb();
    // Carry forward metadata for facts a human added by hand, so adopting a bullet does not
    // silently reset its provenance on every reindex.
    const prior = new Map<string, FactRow>();
    for (const row of db
      .prepare("SELECT * FROM facts WHERE source_file = ?")
      .all(file) as FactRow[]) {
      prior.set(row.id, row);
    }
    const write = db.prepare(
      `INSERT INTO facts (id, domain, member, text, tags, source, created_at, updated_at, source_file)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET text=excluded.text, tags=excluded.tags, source=excluded.source,
       created_at=excluded.created_at, updated_at=excluded.updated_at WHERE facts.source_file=excluded.source_file`,
    );
    const removeSearch = db.prepare("DELETE FROM facts_fts WHERE id = ?");
    const addSearch = db.prepare("INSERT INTO facts_fts (text, id, domain, member) VALUES (?, ?, ?, ?)");
    const now = new Date().toISOString();
    for (const fact of parsed) {
      const id = fact.id ?? factId(fact.text, scope);
      const carried = prior.get(id);
      prior.delete(id);
      const tags = fact.tags?.length ? JSON.stringify(fact.tags) : fact.adopted ? carried?.tags ?? null : null;
      const source = fact.source ?? (fact.adopted ? carried?.source : undefined) ?? null;
      const created = fact.createdAt ?? carried?.created_at ?? now;
      const updated = fact.updatedAt ?? (carried?.text === fact.text ? carried.updated_at : now);
      if (carried && carried.text === fact.text && carried.tags === tags && carried.source === source &&
          carried.created_at === created && carried.updated_at === updated) continue;
      const result = write.run(id, scope.domain ?? null, scope.member ?? null, fact.text, tags, source, created, updated, file);
      if (!result.changes) throw new Error(`Fact id ${id} belongs to another source file`);
      if (carried?.text !== fact.text) {
        if (carried) removeSearch.run(id);
        addSearch.run(fact.text, id, scope.domain ?? null, scope.member ?? null);
      }
    }
    const remove = db.prepare("DELETE FROM facts WHERE id = ?");
    for (const id of prior.keys()) {
      removeSearch.run(id);
      remove.run(id);
    }
  }

  /** Every fact file that exists on disk, whether or not the manifest still names its scope. */
  private async scopeFiles(): Promise<ScopeFile[]> {
    await mkdir(this.baseDir, { recursive: true });
    const out: ScopeFile[] = [{ file: factsFilePath(this.baseDir, {}) }];

    for (const name of await listFileNames(join(this.baseDir, "members"))) {
      if (name.endsWith(".md")) {
        out.push({ file: join(this.baseDir, "members", name), member: name.slice(0, -3) });
      }
    }

    const domainsDir = join(this.baseDir, "domains");
    for (const domain of await listDirNames(domainsDir)) {
      const domainDir = join(domainsDir, domain);
      out.push({ file: join(domainDir, "shared.md"), domain });
      for (const name of await listFileNames(join(domainDir, "members"))) {
        if (name.endsWith(".md")) {
          out.push({
            file: join(domainDir, "members", name),
            domain,
            member: name.slice(0, -3),
          });
        }
      }
    }
    return out;
  }
}

// ---- helpers ----------------------------------------------------------------

const FTS5_OPERATORS = new Set(["AND", "OR", "NOT", "NEAR"]);

/**
 * Make an agent-supplied query safe for FTS5 MATCH. Every real word becomes a quoted phrase, which
 * neutralises the column and prefix operators an unescaped query would otherwise trip over; a boolean
 * operator is kept only when it sits between two real terms, so a deliberate `a OR b` still works.
 *
 * A bare operator (`OR`, `NEAR`), a leading/trailing operator, or a run of operators has no operands
 * and is a MATCH syntax error, so any operator without a term on both sides is dropped. A query that
 * is nothing but operators escapes to the empty string; the caller treats that as no match.
 */
function escapeFts5(query: string): string {
  const tokens = query
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => {
      const upper = token.toUpperCase();
      if (FTS5_OPERATORS.has(upper)) {
        return { operator: true, text: upper };
      }
      // Quotes are dropped, not doubled. Doubling built a phrase searching for a literal quote
      // character, so one stray quote matched nothing — and because terms are ANDed, it silently
      // killed every other word the caller typed.
      return { operator: false, text: token.replace(/"/g, "") };
    })
    .filter((token) => token.operator || token.text !== "");

  const out: string[] = [];
  let termsAhead = tokens.filter((token) => !token.operator).length;
  let lastWasTerm = false;
  for (const token of tokens) {
    if (!token.operator) {
      out.push(`"${token.text}"`);
      lastWasTerm = true;
      termsAhead--;
      continue;
    }
    // An operator survives only with a term already emitted and another still to come.
    if (lastWasTerm && termsAhead > 0) {
      out.push(token.text);
      lastWasTerm = false;
    }
  }
  return out.join(" ");
}

function normalizeScope(scope: MemoryScope | undefined): MemoryScope {
  return {
    ...(scope?.domain !== undefined ? { domain: scope.domain } : {}),
    ...(scope?.member !== undefined ? { member: scope.member } : {}),
  };
}

function sameScope(a: MemoryScope, b: MemoryScope): boolean {
  return a.domain === b.domain && a.member === b.member;
}

function rowScope(row: FactRow): MemoryScope {
  return {
    ...(row.domain !== null ? { domain: row.domain } : {}),
    ...(row.member !== null ? { member: row.member } : {}),
  };
}

const SQUAD_SHARED = "(f.domain IS NULL AND f.member IS NULL)";

/**
 * What a scope may read. Every scope sees squad-shared facts; a domain adds that domain's shared
 * facts; a member adds its own. A member never sees another member, and a bare domain never sees
 * the members filed under it — the file layout is the boundary, and this clause is what enforces it
 * on the query side.
 *
 * The empty scope is the exception and reads everything: it is the operator's view of the tree, not
 * a member's.
 */
function scopeFilter(scope: MemoryScope): { clause: string; params: string[] } {
  if (scope.domain === undefined && scope.member === undefined) {
    return { clause: "", params: [] };
  }
  if (scope.domain === undefined) {
    return {
      clause: `AND (${SQUAD_SHARED} OR (f.domain IS NULL AND f.member = ?))`,
      params: [scope.member!],
    };
  }
  if (scope.member === undefined) {
    return {
      clause: `AND (${SQUAD_SHARED} OR (f.domain = ? AND f.member IS NULL))`,
      params: [scope.domain],
    };
  }
  return {
    clause:
      `AND (${SQUAD_SHARED} OR (f.domain = ? AND f.member IS NULL) ` +
      `OR (f.domain = ? AND f.member = ?))`,
    params: [scope.domain, scope.domain, scope.member],
  };
}

async function listDirNames(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    // No such folder.
    return [];
  }
}

async function listFileNames(dir: string): Promise<string[]> {
  try {
    return await readdir(dir);
  } catch {
    // No such folder.
    return [];
  }
}

async function readRawOrEmpty(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return "";
    }
    throw error;
  }
}

async function sourceVersion(path: string) {
  try {
    const info = await stat(path, { bigint: true });
    return { mtime: Number(info.mtimeMs), identity: `${info.ino}:${info.size}:${info.ctimeNs}:${info.mtimeNs}` };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function rowToFact(row: FactRow): MemoryFact {
  return {
    id: row.id,
    text: row.text,
    scope: rowScope(row),
    tags: row.tags ? (JSON.parse(row.tags) as string[]) : undefined,
    source: row.source ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}
