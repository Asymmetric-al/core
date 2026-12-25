# Public-content contract package

The one owner of the public tenant website's content rules (Phase 5 (Public
Website Runtime Contract); PRD
`docs/prds/sitestacker-parity/phase-05-public-website-runtime-contract.md`,
the five Phase 5 ADRs from the #521 docs ticket — allocated ADR-0026–0030 in
PR #962 — and epic #520).

## What lives here

| Module                | Owns                                                                                                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `context.ts`          | `PublicRequestContext` (operational tenant id + CMS tenant id + reserved `siteId`), fail-closed resolution shape                                                                                             |
| `reader.ts`           | `PublishedContentReader` interface, page-type config registry, result unions, updates-limit clamp                                                                                                            |
| `serialized.ts`       | The serialized public types (page, layout blocks, media, navigation, updates, tenant summary)                                                                                                                |
| `serializer.ts`       | The allowlist serializer — named public-safe fields only; unknown fields/blocks are excluded by default                                                                                                      |
| `cache-tags.ts`       | Site generation tag for a release and the original tenant/document tag helpers                                                                                                                               |
| `checkout-handoff.ts` | Checkout-handoff types, reserved attribution fields, Phase 7 pass-through seams, wire parameter names                                                                                                        |
| `release.ts`          | `readPublicRelease`: a live release's page by host, path and release ID through `read_public_release`; `use cache`, kept for good because a release is never changed, nothing kept for no answer or an error |
| `frames.ts`           | `readPublicWorkerFrame`, `readPublicProjectFrame`: the admitted release's worker or project frame, read on every request and never cached; an update's text as plain paragraphs; nothing for a failure       |
| `site.ts`             | Public site identity, navigation, generation and authorized host lookups                                                                                                                                     |

`site.ts` takes the menu limits (12 links, 60 characters in a label) from
`@asym/lib/cms/public-menu`. Web Studio refuses a menu past them on save and on
publish; the reader still cuts a longer menu that is already live.

## Boundary rules (enforced)

- **Server-only.** `index.ts` imports `server-only`; a client-component import
  fails the Next.js build. The package is exported only as
  `@asym/api/cms/public` — deep imports are not exposed.
- **Dependencies point inward.** Apps depend on this package; the package
  never imports Payload, `@payloadcms/*`, or any `apps/*` code. Enforced by a
  scoped `no-restricted-imports` tier (`publicContract`) in root
  `oxlint.config.mts` (enforced by `bun run lint` and CI) and by the boundary
  unit test
  (`packages/api/tests/unit/cms-public-boundary.test.ts`).
- **Serialized output only.** Consumers never see raw Payload documents or
  the `cms` schema. Rich-text `content`/`body` fields carry Lexical JSON —
  the one intentional pass-through, rendered by the shared renderer. The
  reader implementation (#523) is contractually bound to read rich text at
  depth 0 or strip populated `upload`/`relationship` node values, so no
  populated Payload document rides inside the pass-through.
- **Admission before public delivery.** The public site reads immutable
  releases after admission. The original Payload reader and the proposed
  cross-app publish signal are historical plans. See the amendments to
  [ADR-0027](../../../../../docs/adr/0027-transport-agnostic-public-content-reader.md)
  and [ADR-0030](../../../../../docs/adr/0030-function-level-tagged-caching-publish-signal.md)
  and the [serializer and tag record](../../../docs/adr/0001-public-documents.md).

## Checkout and context

- The original `PublicRequestContext` permits a null `siteId`. A successful
  `readPublicSite` lookup returns a site ID and generation.
- `locale` tag dimension and handoff field — Phase 2 (#483).
- `source_code`, `currency`, `entry_method = 'public_checkout'` — Phase 2.
- Tribute annotation, giving-intent hints, `party_kind` (default `person`,
  org routing via `org_type`; never `party_type`) — Phase 7 credit model
  (Phase 9 C2 amendment, 2026-07-06).
