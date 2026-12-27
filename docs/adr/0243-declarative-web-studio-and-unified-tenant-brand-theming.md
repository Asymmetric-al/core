# ADR-0243: Declarative Web Studio and Unified Tenant Brand Theming across Donor and Missionary Dashboards

**Status:** Accepted (2026-11-30 founder ruling; sign-in and dashboard addresses amended 2026-12-02, see Amendments). Amends Phase 42 (`web-studio-hybrid`) and extends Phase 24 (`multi-site-management`) immutable Brand Versions across `apps/donor` and `apps/missionary`. Records target product and architectural intent; does not claim runtime implementation. Tracking issue: [AL-2912](https://github.com/Asymmetric-al/core/issues/2912).

## Context

Two structural pressures collided after the 2026-11-24 `adopt-tenant-owned-domains` ruling:

1. **Phase 42 custom TSX vs. Ruling 1 same-origin security:** Under Ruling 1 as it stood on 2026-11-30 (superseded 2026-12-02 for signed-in surfaces, see Amendments), a ministry's public website (`/`) and Mission Control (`/admin`) shared one browser origin (`ministry.org`). The earlier 2026-09-22 Phase 42 (`web-studio-hybrid`) plan proposed compiling ministry-authored Git/TSX repositories into Core's managed public runtime (requiring manual Asym engineering code review + Core redeployment per customer release, while executing customer code same-origin with `/admin`) plus a Puck visual composer requiring a separate isolated browser origin that had no valid host under Ruling 1.
2. **Tenant brand continuity on dashboards:** Ministries hosting their own external website (`www.ministry.org` hosted elsewhere) — as well as those whose public website Core serves — need their **Donor Dashboard** and **Missionary Workspace** to match the organization's visual identity (design tokens, brand colors, logos, typography feel) on Core's own names, where both are served, while preserving Core's proven layout, navigation, accessibility, and functionality.

## Decision

### 1. Web Studio Stays 100% Declarative and Visual (Phase 42 Amended)

- **No ministry-authored TSX compiled into Core's managed runtime:** Phase 42 keeps declarative visual page authoring (Asym-owned trusted React section blocks, bounded `composition/2` Stack/Split/Grid layouts, semantic brand tokens, and sanitized rich text — the `WEB-VISUAL` capability set) and drops the ministry Git/TSX build-integration pipeline (`WEB-SOURCE` / `WEB-HYBRID` custom-code runtime) and separate isolated Puck origin.
- **Custom-coded websites stay external and use API/MCP:** Organizations that want custom developer-authored websites host their site externally on their own domain (`www.ministry.org`, e.g., Next.js, Astro, Webflow) and integrate with Core's giving, updates, and portals through Core's public API / MCP (`ADR-0240`, confirmed by the owner on 23 December 2026 in [#2898](https://github.com/Asymmetric-al/core/issues/2898#issuecomment-7978759757)) and links that hand off to Core. Donors and missionaries sign in, and use their dashboards, only on Core's own names.
- **Same-origin safe by construction:** Because every Web Studio block is Asym-owned first-party code with zero customer script injection, visual editing and public rendering require neither an isolated third-party composer origin nor manual per-customer code review/redeployment.

### 2. Unified Tenant Brand Theming across Donor Dashboard and Missionary Workspace

Core extends [Phase 24's](../prds/sitestacker-parity/phase-24-multi-site-management.md) immutable, data-only **Brand Version** architecture with a clear brand-resolution hierarchy across Public Sites and tenant-wide dashboards:

- **Per-Site Public Websites & Site-Scoped Public Giving (Phase 24 D53/D54/D57 preserved):** Each public Site keeps its own immutable **Site Brand Version** (optionally initialized by one-time copy from the Tenant Brand Profile without live coupling), so a tenant operating two differently branded Sites serves each Site's exact brand on that Site's pages and public giving flows.
- **Tenant-Wide Portals (not Site-scoped):** One **Unified Tenant Brand Profile** governs **Donor Dashboard** and **Missionary Workspace**, both on Core's own names, and supplies the default fallback for public giving where no Site Brand Version applies (reworded 2026-12-22; before, home-domain public giving):

1. **Bounded, data-only Tenant Brand Profile (zero custom CSS):**
   - **Identity assets:** Light-mode logo, dark-mode logo (with safe fallback), compact square mark/favicon, and organization display name (stored via Core's private/sanitized media custody, `ADR-0231`).
   - **Color tokens:** Primary brand color and optional secondary/accent brand color, from which Core's deterministic server-side token generator derives semantic CSS custom properties (`--primary`, `--primary-foreground`, `--accent`, `--accent-foreground`, `--ring`, and subtle surface tints) mapped cleanly onto `packages/ui` (`base-maia` Zinc semantic variables).
   - **Curated typography and shape presets:** Bounded set of vetted, self-hosted font pairings (honoring `adopt-tenant-owned-domains` Ruling 7 — zero third-party font hosts) and bounded corner-radius presets (`sharp` / `balanced` / `soft`, e.g., `0.375rem` / `0.5rem` / `0.75rem`).
2. **Mandatory server-side WCAG AA contrast enforcement:**
   - Every derived brand palette MUST pass WCAG 2.1 AA contrast checks (`>= 4.5:1` for normal text/buttons, `>= 3:1` for UI controls/focus rings) in both light and dark modes before a Brand Version can be published.
   - Core automatically selects light or dark foreground polarity for brand fills and rejects or clamps unreadable color pairs with clear feedback in Brand Settings.
3. **Locked Core structure, layout, and safety invariants:**
   - Tenant branding NEVER alters page layout, navigation structure, spacing scale, component functionality, `base-maia` interaction ergonomics, or semantic status/safety tokens (error/destructive red, warning amber, success green, restricted-worker/Member Care safety badges).
   - **Mission Control (`/admin`)** retains Core's neutral Zinc operational palette for high-density staff legibility while displaying the tenant's logo and organization identity badge in the header/sidebar so multi-org staff always recognize their active organization.
4. **Zero-FOUC SSR delivery and governance:**
   - Active immutable Brand Versions resolve server-side on the initial HTML response (from the verified tenant domain on a public website, from the server-resolved organization on Core's own names), emitting strictly validated CSS custom properties on the root container without inline JavaScript — 100% compatible with the content security policy of `adopt-tenant-owned-domains` control 2, Next.js Cache Components, and Partial Prefetching.
   - Mission Control Brand Settings provides side-by-side light/dark live preview across Public Giving, Donor Dashboard, and Missionary Workspace before publishing, immutable version history, and 1-click reset to Core defaults.

## Consequences

- Removes a high-risk, high-maintenance custom-TSX build sandbox and manual code-review bottleneck from Core's roadmap while giving developer-heavy ministries a superior external-site path via their own hosting + API/MCP.
- Delivers cohesive, accessible, white-labeled ministry branding across both Donor and Missionary dashboards without CSS injection risk, FOUC, layout forks, or `base-maia` fragmentation.
- Historical 2026-09-22 `docs/prds/web-studio-hybrid/contracts/*.json` planning captures remain archived intact for audit provenance; operative Phase 42 scope follows this ADR (`WEB-VISUAL` declarative authoring only).

## Amendments

### 2026-12-02: Sign-in and dashboards stay on Core's own names

The [owner decision of 2 December 2026 on sign-in](../../openspec/changes/adopt-tenant-owned-domains/design.md#amendment-2026-12-02-owner-decision-sign-in-only-on-core-controlled-names) supersedes Ruling 1 for signed-in surfaces and Ruling 6 for accounts and dashboards, so this record no longer places a dashboard on `give.ministry.org`, `my.ministry.org` or a path of `ministry.org`. The shared-origin reason in Context now applies only on Core's own names, where published content can still render. The decision stands on the reasons that remain: customer code in Core's runtime would need manual review and a redeployment for each customer release, and Asym-owned blocks admit no customer script. On 23 December 2026 the owner confirmed that the token-authenticated Platform API and Remote MCP answer on the organization's verified, active home domain ([#2898](https://github.com/Asymmetric-al/core/issues/2898#issuecomment-7978759757)). Browser sign-in and consent stay on a name Core controls. An organization without a verified domain has no approved fallback address.

## Related Decisions

- [ADR-0153 — Certified Site-bound custom Presentation Packages](./0153-certified-site-bound-custom-presentation-packages.md): this record supersedes its 2026-09-22 amendment on ministry-controlled source. The lane for packages built by Asym or a qualified partner is unaffected.
- [ADR-0186 — Complete bounded Site Brand Versions](./0186-complete-bounded-site-brand-versions.md): its ministry-controlled source clause is removed.
- [ADR-0240 — Agents as First-Class Users](./0240-agents-as-first-class-users-mcp-cli-and-risk-tiered-autonomy.md)
- [ADR-0231 — Core holds media bytes in private custody](./0231-core-media-custody-and-derived-live-use.md)
- [Adopt Tenant-Owned Domains](../../openspec/changes/adopt-tenant-owned-domains/design.md) (Rulings 3 and 7; Rulings 1 and 6 as amended 2026-12-02)
- [Phase 24 Multi-Site Management](../prds/sitestacker-parity/phase-24-multi-site-management.md)
