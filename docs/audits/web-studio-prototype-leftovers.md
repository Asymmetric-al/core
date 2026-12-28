# Web Studio prototype inventory

Checked `aca2153d456b59a4c151b4de59af36db2a2ec726` on 28 December 2026 for [#1342](https://github.com/Asymmetric-al/core/issues/1342). **Remove** means [#1422](https://github.com/Asymmetric-al/core/issues/1422) can retire the item and its wiring. **Keep** names the current user and any condition for removal.

This inventory covers tracked files only. See the [hosted census](./core-crm-cms-database-census.md) for the earlier data review. Nothing here authorizes a reset. Stop if a new consumer or retained data turns up.

The [first-release amendment](../prds/sitestacker-parity/phase-23-web-studio-cms-decision-log.md#crm-cms-and-database-foundation-first-release-amendment--2026-11-17) governs. Payload registers five collections in `apps/admin/payload.config.ts` (principal links, site presentations, pages, navigation and media). The old profile, giving, project, update, template, user and tenant collections, admin public routes and GraphQL route are gone.

## Switches

| Item and location                                                                                                                                          | Decision   | Reason or dependency                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | -------------------------------------------------------------------------------------------------- |
| `CMS_WEB_STUDIO_NATIVE_PAGES`, `_MEDIA`, `_NAVIGATION` in `cms-ui/web-studio/feature-flags.ts`, collection registration, rail, dashboard and route helpers | **remove** | Pages, Media and Navigation each have one editor, so drop the three stock list and edit fallbacks. |
| `PUBLIC_RELEASES_ENABLED` in `packages/auth/release-admission.ts` and donor                                                                                | **keep**   | Public release admission still depends on the rollout decision at Gate 18.                         |

## Code

Paths below start at `apps/admin/src` for Studio and `packages/api/src/cms/public` for the reader.

| Item and location                                                                                                                                            | Decision   | Reason or dependency                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- | ------------------------------------------------------------------------------------------------------------------------- |
| `cms-ui/root/{Header,Nav}.tsx` and both motion helpers                                                                                                       | **remove** | Only a cleanup fixture mounts this second header and navigation.                                                          |
| `cms-ui/web-studio/collections/config.ts` → `editDescription`                                                                                                | **remove** | No editor reads the three strings.                                                                                        |
| `cms/tenancy/page-rules.ts` refusal saying publishing is unavailable                                                                                         | **remove** | Keep the draft safeguard and direct staff to Publish.                                                                     |
| `cms-ui/web-studio/shell`, stock-view styles, document workspace and `styles/payloadStyles.css`                                                              | **keep**   | Versions awaits D12 history, API and inspector details await D30 diagnostics, and Account awaits replacement preferences. |
| Stock subview routing in `shell/native-routes.ts`, branding, dashboard and Payload translations                                                              | **keep**   | The active shell still handles Payload routes and forms pending native replacements.                                      |
| `cms/hooks/audit.ts` including the status flag                                                                                                               | **keep**   | Tenant hooks log collection changes and any log contract change needs review.                                             |
| `apps/donor/lib/cms/client.ts` and the read descriptors, results, path and cache policy in `packages/lib/cms/public-page.ts`                                 | **remove** | Only tests call the empty HTTP client or build the retired API paths.                                                     |
| Slugs, route policy, page shape and giving links in `public-page.ts`                                                                                         | **keep**   | Publishing, preview, checkout and donor routing still use these contracts.                                                |
| `reader.ts`, `serializer.ts`, `serialized.ts`, `context.ts` and their barrel exports                                                                         | **remove** | Release reads replaced mutable documents, so move the media type into preview and narrow checkout to its site input.      |
| `cache-tags.ts` tenant, collection, document, site and locale tags, tag list and lifetime profile                                                            | **remove** | No live read builds these tags.                                                                                           |
| `release.ts`, `site.ts`, `frames.ts`, generation tag and validation in `cache-tags.ts`                                                                       | **keep**   | The donor catch-all and site chrome read admitted releases and test their cache keys.                                     |
| `checkout-handoff.ts`                                                                                                                                        | **keep**   | Giving must confirm the replacement covers attribution and party rules before retiring this contract.                     |
| `packages/lib/cms/public-media.ts`, `packages/ui/components/public/cms-media.tsx`, their package exports and `apps/donor/components/cms/public-page-media*`  | **remove** | Only the old renderer resolves Payload file and Blob URLs.                                                                |
| `cms/preview/serialize-published-page.ts`, authenticated preview, `packages/lib/cms/{release-image,published-image,public-page-renderer}*` and shared blocks | **keep**   | Staff preview and published pages use Core media at `/api/media/<id>`, with whole-site preview deferred to D25.           |
| `apps/missionary/lib/legacy-redirects.ts`                                                                                                                    | **keep**   | The missionary proxy still redirects old ministry update links to the feed.                                               |

## Scripts and configuration

| Item and location                                                                                                                                       | Decision   | Reason or dependency                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | -------------------------------------------------------------------------------------------- |
| `scripts/cms/public-media-remote-pattern.mjs` and donor Next and Turbo entries                                                                          | **remove** | Neither retired image origin serves released assets.                                         |
| Retired settings in app builds, root smoke command, CI workflows, `scripts/e2e`, `scripts/cms/lib` and `scripts/verify/vercel-production-readiness.mjs` | **remove** | Builds and readiness checks no longer need prototype switches or a donor-to-admin address.   |
| `scripts/cms/verify-local.mjs`, local seed and `scripts/verify/cms-public-sole-entry.mjs`                                                               | **keep**   | Use the test admin address for local checks and keep the retired-route and HTTP read guards. |
| `docs/qa/admin-workspaces-hillclimb/seed-cms-extra.mjs`                                                                                                 | **remove** | The old QA seed imports missing template keys.                                               |
| Two root wrapper exceptions in `tooling/eslint-config/design-system-exceptions.mjs`                                                                     | **remove** | The old header and navigation no longer need lint exceptions.                                |

## Tests and fixtures

| Item and location                                                                                                                                                                | Decision   | Reason or dependency                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ----------------------------------------------------------------------------------------- |
| `tests/e2e/site-studio-video-tour.spec.ts`, Playwright and manual registrations, old login text in `cms-skip-if-no-payload.ts`                                                   | **remove** | The tour visits deleted collections and the login label is gone.                          |
| Root mounts in `tests/e2e/fixtures/react-cleanup-contributions.tsx`, rollout skips, `tests/unit/cms/web-studio-{feature-flags,rollout-build}.test.ts` and conditional rail cases | **remove** | None describes the single Studio shell.                                                   |
| Client cases in `public-content`, `public-media`, `public-page-media`, `scripts/cms-media-remote-pattern` and `packages/api/tests/unit/cms-public-serializer`                    | **remove** | These cases exercise only retired adapters.                                               |
| Old reader cases in CMS contract, media variant, preview, Give button, page path and image preservation tests                                                                    | **remove** | The old document and URL comparisons have no public caller.                               |
| Release 404s, preview and publishing, checkout, release images, stock views, tenant and native browser tests                                                                     | **keep**   | These protect active behavior through later editor and reader changes.                    |
| API client-boundary fixture, lint, CI, sandbox and sole-entry checks                                                                                                             | **keep**   | Point real-file examples at live modules and retain negative examples of forbidden reads. |
| Four-template claim in `scripts/cms/lib/local-data.mjs`                                                                                                                          | **remove** | The starter catalog has standard, missionary giving and project pages.                    |
| `scripts/cms/lib/cms-fixtures.mjs` and local layouts                                                                                                                             | **keep**   | The local harness uses these drafts and tests both layout variants.                       |

## Environment names

| Name and location                                                                            | Decision   | Reason or dependency                                                                              |
| -------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------- |
| `CMS_BASE_URL` in `.env.example`, `packages/env/src/schema.ts`, checks, builds and runners   | **remove** | Only the old media and client chain needs it, while the sole-entry verifier must still reject it. |
| `CMS_LOCAL_DEFAULT_TENANT_SLUG` in the example and local runners                             | **remove** | No application resolves a tenant from this fallback.                                              |
| `BLOB_READ_WRITE_TOKEN` in qualification and test stubs                                      | **remove** | The Blob adapter is gone.                                                                         |
| Payload database, secret, mail and schema settings and donor origins in `apps/admin/src/cms` | **keep**   | Migrations, runtime configuration and public links require them.                                  |

## Database remains

| Item and location                                                                                                         | Decision | Reason or dependency                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------ |
| Five migrations before `20261125_120829_clean_baseline` in `apps/admin/src/migrations/index.ts` and their snapshots       | **keep** | Replay and existing ledgers need those names until a coordinated rebuild.                              |
| Clean baseline and its 94 prototype table names and 57 sequence names                                                     | **keep** | The migration checks the old schema before replacing it.                                               |
| `pages.legacy_content_fallback`, `_pages_v.version_legacy_content_fallback` and `legacyContentFallback`                   | **keep** | Publishing still consults the flag, so retire application reads and writes before a later column drop. |
| `Pages.content` and `cms/rich-text-document-schema.ts`                                                                    | **keep** | Pages without sections still use body text pending D7 and D11.                                         |
| `Pages.family`, `missionaryId`, `fundId`, `templateKey`, Studio creation flows and donor `release-frames.tsx`             | **keep** | Creation and release rendering depend on these until Phase 22 and D6 replace worker and project pages. |
| `Navigation.items[].href` and `Media.folder` in `cms/collections`                                                         | **keep** | Editors still need external links and folder labels pending D5 and D27 changes.                        |
| Core sites, release heads, releases, publish intents, media uses, assets and private `cms-media` in `supabase/migrations` | **keep** | These serve the current publishing and media contracts.                                                |
| Closed `profiles` and `document-uploads` buckets in migrations and `scripts/ops/stored-file-copy/kinds.mts`               | **keep** | Replay and the storage inventory still account for these closed buckets.                               |

## Documents

| Item and location                                                                                                                                                                                                   | Decision   | Reason or dependency                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | -------------------------------------------------------------------------------- |
| Obsolete instructions in `docs/guides` (Site Studio guides, phases 1–3, living spec, runtime, overview, handoff and runbook), Studio and public API READMEs, handoff notes, donor guidance, CI and environment docs | **remove** | Correct active guidance and mark linked historical accounts with a dated notice. |
| Dated audits, QA notes, phase evidence, decision records and D35 research                                                                                                                                           | **keep**   | These record what was reviewed and remain evidence for later decisions.          |
