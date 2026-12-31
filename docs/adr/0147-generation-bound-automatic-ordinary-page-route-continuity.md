# ADR-0147: Generation-bound automatic ordinary Page route continuity

**Status:** Accepted (founder-ratified Phase 23 D3 C-prime-R, 2026-08-15; first-release scope narrowed 2026-11-17, amended 2026-12-28, see below)

## Context

D2 derives a complete ordinary Page path delta but deliberately leaves the old
address's public outcome to its source owner. Making staff configure every move
would create routine work and broken-link footguns; automatically guessing a
homepage or similar replacement would invent editorial meaning. A broad
redirect console would also create a second route, permission, and release
system beside the D1 Public Site Generation. Payload's redirect plugin provides
configurable storage but does not automatically preserve Page identity, enforce
redirects publicly, or supply Asym's Tenant, Site, locale, safety, and coherent
release contract.

## Decision

> **C-prime-amended-and-hardened (C-prime-R) — automatic,
> generation-bound same-Page continuity with one bounded exact-path repair
> lane.** For one exact Tenant × environment × Site × BCP-47 locale, every
> eligible previously released canonical path of the same immutable Phase-23
> ordinary Page becomes durable code-owned permanent navigation continuity to
> that Page's latest eligible path when the path-changing D2 candidate
> activates inside the same immutable D1 Public Site Generation; all
> Asym-controlled predecessors compile directly to the final stable Page
> reference, remain reserved, and neither expire nor become reusable merely by
> age. Authorized staff see no checkbox, numeric HTTP status, rule priority, or
> second publication: ordinary moves say that old links will keep working,
> branch moves receive one proportional consequence review, and retirement
> defaults honestly to the tenant-branded Page-not-found outcome unless staff
> deliberately choose one currently public, genuinely relevant ordinary Page.
> One quiet **Old web addresses** / **Fix an old web address** lane may bind one
> exact normalized unused source to one stable, eligible ordinary Page
> reference in the same Site and locale; it accepts no arbitrary or external
> URL, wildcard, regex, schedule, query rule, status choice, cross-scope target,
> inferred homepage/sibling/similar successor, reserved application path, or
> Phase-22-owned route. The code-owned permanent response applies only to
> public `GET` and `HEAD`; incoming query parameters are preserved but never
> participate in route identity or destination choice, and fragments are
> outside server claims. Every source has exactly one typed released route
> effect under structural scoped uniqueness and authorization/RLS defense in
> depth; candidates prepare privately, one expected-head CAS activates Page
> paths and continuity together, Phase 10 adverse truth can suppress a
> positive result immediately, Phase 22 D8 remains exclusive, and Phase 30
> only transports exact legacy mappings through the same validator. Payload's
> current v4 redirect plugin is not the product or public-route authority and
> may be used only behind a qualified Asym adapter. Proof or CAS failure leaves
> the current generation live, an ineligible target becomes privacy-safe
> absence, an authority outage emits no guessed permanent outcome, and
> correction advances through a newly proved successor generation—without
> dual route truth, hook-as-publication, redirect chains, open redirects,
> pattern DSLs, automatic homepage fallback, age cleanup, partial activation,
> destructive rollback, full-list request scans, or claims that Asym
> activation means external cache, sitemap, Google, or Bing completion.

## Consequences

- Same-Page route continuity is automatic and inseparable from the D1
  generation that activates the new D2 path. Drafts, autosaves, provider hooks,
  and mutable latest reads cannot create public predecessors.
- Retirement defaults to real not-found. A different-Page destination is an
  explicit, same-Site/same-locale editorial decision and never an inferred
  same-Page fact.
- Every predecessor remains reserved and fresh Asym-controlled responses point
  directly to the final eligible route; external permanent-response caches are
  never claimed recallable.
- Only `GET` and `HEAD` receive the code-owned permanent navigation semantic.
  Queries are preserved but cannot select the destination or enter broad
  telemetry; fragments are outside the server contract.
- One typed route-effect namespace, structural scoped integrity, private
  candidate proof, and expected-head CAS replace a mutable redirect table as
  public authority.
- Phase 5 resolution, Phase 10 adverse truth, Phase 22 D8 route ownership, and
  Phase 30's transport-only boundary remain intact.
- Resolver/proof failure cannot guess a redirect or partially publish. Recovery
  creates a newly validated successor generation.
- Web Studio exposes plain **Web address**, **Old links will keep working**,
  **Choose another Page instead**, and **Old web addresses** interactions—not
  HTTP or provider configuration.

## First-release scope — 2026-11-17

The first release builds none of this continuity: a page that changes path
leaves no redirect and the old path returns `404`
([ADR-0229](./0229-per-page-releases-and-two-publish-commands.md)). The decision
above is the later target. The
[Phase 23 decision log](../prds/sitestacker-parity/phase-23-web-studio-cms-decision-log.md#crm-cms-and-database-foundation-first-release-amendment--2026-11-17)
records the same narrowing of D3.

## Owner decision, 28 December 2026

Page trees and redirects may be built now, in English only. This replaces
the 17 November postponement for those two features alone.

## Rejected alternatives

- a redirect checkbox or manual disposition for every ordinary Page move;
- automatic homepage, sibling, similar-Page, or newest-event fallback;
- exposing Payload's redirect collection or a general redirect DSL to staff;
- external/raw destinations, wildcards, regex, query rules, status choices,
  priorities, schedules, or cross-scope targets;
- Phase 22 route mutation or protected-lineage disclosure through Phase 23;
- redirect chains, transitive replacement following, path expiry, or automatic
  predecessor reuse;
- separate redirect activation, dual write, partial release, cache-as-authority,
  or destructive rollback; and
- speculative distributed routing infrastructure without measured evidence.

Temporary traffic overrides, domain migrations, root/home replacement,
verified external-destination products, permanent deletion, and deliberate
old-path reclamation are not established by D3 and cannot appear as accidental
defaults.

Ratification of this planning decision authorizes no implementation, schema,
migration, provider adoption, issue publication, release activation, or
production change.

## References

- [Phase 23 D3 decision log](../prds/sitestacker-parity/phase-23-web-studio-cms-decision-log.md#d3--automatic-generation-bound-ordinary-page-route-continuity)
- [Phase 23 D3 Payload and adversarial research evidence](../prds/sitestacker-parity/phase-23-d3-ordinary-page-route-continuity-research-evidence.md)
- [ADR-0146 — Staged hierarchical public paths](./0146-staged-hierarchical-public-paths-under-coherent-site-generations.md)
- [ADR-0145 — Page-local composition and coherent generations](./0145-page-local-composition-bounded-reuse-and-coherent-site-generations.md)
