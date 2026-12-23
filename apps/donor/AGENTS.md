<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Donor app (`@asym/donor`)

**Scope:** `apps/donor` hosts two product surfaces. Do not copy root `AGENTS.md`.

- **Donor portal** (`app/(dashboard)`): authenticated donor self-service for giving history, recurring gifts, payment methods, receipts and statements.
- **Public ministry website** (`app/(public)`): the tenant's public face for discovery, stories, CMS pages and public giving. Keep staff or operational depth in Mission Control.
- Both surfaces project the shared operational records owned in `packages/api`; a gift made here is the same fact staff and missionaries see. Public CMS content is owned separately behind the provider-neutral contract in `packages/api/src/cms/public` (the public catch-all `app/(public)/(solid)/[[...cmsSlug]]` renders the live release through `readPublicRelease`; `apps/donor/lib/cms/client.ts` is a retired empty reader no route imports; see `docs/guides/architecture/overview.md`). Do not add a second content, giving or donor-record authority here. Intent: `openspec/specs/platform-surfaces/spec.md`.

- A new route file goes into `DONOR_CODE_ROUTE_PATHS` (or under a listed prefix) in `lib/route-policy.ts`, so the proxy can distinguish it from a missing page. On Core's names a missing page is rewritten to `/help/not-found` for GET and HEAD. On an organization's name, an admitted Site's missing page, and an address no page may hold such as `/workers` or `/login`, is rewritten to `/help/site-not-found` (explicit `instant = false` Block decision, documented in `apps/donor/docs/adr/0001-not-found-response-status.md`), while a refused host keeps the proxy's empty 404; `tests/unit/front/donor-admission/code-routes.test.ts` ties the list to the route files.
- Default port **3000**. Start: `bun run dev:donor`. Cloud: `node scripts/run-with-ci-env.mjs -- bun run dev:donor` after `bun run setup:mission-control:cloud` (see `docs/guides/development/cursor-cloud.md`).
- Instant Navigation is on (`cacheComponents` + `partialPrefetching`). Follow `docs/ai/rules/frontend.md` § Instant Navigation. Stream request-time data. If `instant = false` is necessary, record the reason in this app's `docs/adr/`.
- Read nearest `node_modules/next/dist/docs/` before Next.js API work. Use Next.js MCP against a running dev server for live errors and routes.
- **UI/UX:** consume `@asym/ui`. Follow `packages/ui/AGENTS.md`. Do not define a local visual system, app-local shadcn primitives, or another style/preset/base.
- Data: thin `app/api` re-exports only. Business DB logic lives in `packages/api`. Page code reaches data only through this app's own API (`@asym/database/hooks` and route-backed collections over `ownApiFetch`); no module makes a browser database client, and the one exception is Storage on the project's own host, by path: a public object, or an upload to a signed address the app's own route issued (`docs/guides/architecture/data-access-boundary.md`).
- Payments and donate APIs: keep idempotency and auth checks inside the server path (`packages/api`, `docs/ai/skills/idempotency-handling/SKILL.md`). Do not change payment behavior from UI-only work.

## Triggers

- Editing files under `apps/donor/**`

## Workflow

1. Read this file and `packages/ui/AGENTS.md` for any UI work.
2. Confirm Instant Navigation: Stream, Cache, or explicit Block.
3. Follow TDD for substantive behavior (`docs/ai/skills/tdd/SKILL.md`).
4. Run `bunx turbo run lint typecheck --filter=@asym/donor`, the focused unit tests (`bunx vitest run tests/unit/apps/donor/<area>`; most unit tests for this app live under the root `tests/unit/apps/donor/`), and `bun run verify:data-boundary` when routes or data access change.
   Before a handback run the local checks sized by the change (`docs/ai/rules/general.md`, CI gate). `bun run check` is the whole-suite gate that CI runs once, in the merge queue: not on a machine you share.
5. For route or UI changes, verify at runtime with the `next-dev-loop` skill. Reuse the dev server named in `apps/donor/.next/dev/lock` (when `next dev` says another server is running, use its URL; don't delete the lock), check compilation with `get_compilation_issues` or `compile_route` and errors with `get_errors` through the Next.js MCP, then check the page with `agent-browser`. Don't run `next build` to check compilation while editing.

## Checklist

- [ ] Port 3000 and donor-only scope respected
- [ ] UI still uses exact `base-maia` via `packages/ui`
- [ ] Payment and donate paths stay in `packages/api`

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
