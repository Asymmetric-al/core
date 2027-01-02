# Public-content contract package

The one owner of the public tenant website's content rules (Phase 5 (Public
Website Runtime Contract); PRD
`docs/prds/sitestacker-parity/phase-05-public-website-runtime-contract.md`,
the five Phase 5 ADRs from the #521 docs ticket — allocated ADR-0026–0030 in
PR #962 — and epic #520).

## What lives here

| Module                | Owns                                                                                                                                                                                                         |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cache-tags.ts`       | Site generation tags and tag validation                                                                                                                                                                      |
| `checkout-handoff.ts` | Checkout-handoff types, reserved attribution fields, Phase 7 pass-through seams, wire parameter names                                                                                                        |
| `release.ts`          | `readPublicRelease`: a live release's page by host, path and release ID through `read_public_release`; `use cache`, kept for good because a release is never changed, nothing kept for no answer or an error |
| `frames.ts`           | `readPublicWorkerFrame`, `readPublicProjectFrame`: the admitted release's worker or project frame, read on every request and never cached; an update's text as plain paragraphs; nothing for a failure       |
| `menu.ts`             | `menuOf`: one menu of a release as visitors get it: the links and groups that may be shown, their labels and which links open a new tab; Web Studio's menu preview reads through it as well                  |
| `site.ts`             | Public site identity, navigation, generation and authorized host lookups                                                                                                                                     |

`menu.ts` takes the menu limits (12 links, 60 characters in a label) from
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
- **Release data only.** The public reader never opens Payload documents or
  the `cms` schema. The publish serializer in `apps/admin/src/cms/publish-serializer.ts`
  selects the public fields and the shared renderer displays the released blocks.
- **Admission before public delivery.** The public site reads immutable
  releases after admission. The original Payload reader and the proposed
  cross-app publish signal are historical plans. See the amendments to
  [ADR-0027](../../../../../docs/adr/0027-transport-agnostic-public-content-reader.md)
  and [ADR-0030](../../../../../docs/adr/0030-function-level-tagged-caching-publish-signal.md)
  and the [serializer and tag record](../../../docs/adr/0001-public-documents.md).

## Checkout and context

- `readPublicSite` returns the site ID and generation on success.
  The checkout handoff accepts a nullable site ID and carries locale as attribution.
  Keep this contract until Giving confirms its replacement preserves attribution
  and the party rules below.
- `source_code`, `currency`, `entry_method = 'public_checkout'` — Phase 2.
- Tribute annotation, giving-intent hints, `party_kind` (default `person`,
  org routing via `org_type`; never `party_type`) — Phase 7 credit model
  (Phase 9 C2 amendment, 2026-07-06).
