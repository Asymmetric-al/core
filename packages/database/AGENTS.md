# Database package (`@asym/database`)

**Scope:** Generated types, the server database clients, and the browser's data hooks and route-backed TanStack DB collections. Do not copy root `AGENTS.md`.

- Browser-visible data: `@asym/database/hooks` (route-backed collections under `packages/database/collections/*`) is the app-facing layer, and each hook calls the app's own `/api` through `ownApiFetch`.
- No product module makes a browser database client: no Data API, Auth API or Realtime from a page (`bun run verify:data-boundary` refuses one). Storage on the project's own host, by path, is the one named exception.
- Do not add feature-local table reads in apps; add or extend a route and its hook.
- Schema and RLS changes belong in `supabase/migrations` with `supabase/AGENTS.md` — not ad-hoc SQL in this package.
- Generated database types must stay aligned with migrations. Do not hand-edit generated output as the source of truth. Regenerate with `bun run db:types` (needs Docker); the required `local-supabase` job fails on a stale file (`bun run db:types --check`, #3298).
- TanStack DB + Supabase integration guidance: `docs/guides/development/tanstack-integration.md`. Inspect installed versions before coding, and do not add a TanStack package the workspace does not already use without an explicit request.

## Triggers

- Editing files under `packages/database/**`

## Workflow

1. Read this file and `docs/guides/architecture/data-access-boundary.md`.
2. Follow TDD for generated-type and hook changes.
3. Tests live in `tests/unit/packages/database/`; run them with `bunx vitest run tests/unit/packages/database`, then `bunx turbo run lint typecheck --filter=@asym/database`.

## Checklist

- [ ] Generated types remain owned here
- [ ] Browser data still comes through `@asym/database/hooks` over the app's own API, and no module makes a browser database client
