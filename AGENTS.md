# Repository Standards

This repository enforces a single canonical contract for every runtime path, schema, notice format, and UI surface.

## Hard rules

- **Zero legacy or compatibility shims:** Do not add fallback branches, deprecated aliases, optional old-format adapters, or comments claiming backwards compatibility unless explicitly requested.
- **Zero SQLite schema migrations:** Define the full current schema directly in `CREATE TABLE IF NOT EXISTS` / `CREATE INDEX IF NOT EXISTS`. Do not add `ALTER TABLE` or `pragma_table_info` probes in `src/` or `index.ts`.
- **Function and file size limits:** Keep every file at 700 lines or fewer and every function in `src/` at 200 lines or fewer.
- **Tests earn their place:** Every test must prove real behavior, a failure mode, or a cross-boundary contract. Delete tests that exist only to guard removed paths.
- **Canonical Control UI notices:** Emit `squad-notice@1` (`SQUAD_NOTICE_TYPE` / `SQUAD_NOTICE_VIEW_VERSION`) with structured `data` and `presentation`, render via the native Control UI `noticeView`, and route low-signal noise through `enqueueSystemEvent`.

## Verification

Run before pushing:

```sh
pnpm typecheck
pnpm lint
pnpm build
pnpm test --pool=threads --maxWorkers=4 --no-isolate
```

`__tests__/file-size.test.ts` enforces the file limit, the 200-line function limit, and the zero-legacy / zero-migration source guard.
