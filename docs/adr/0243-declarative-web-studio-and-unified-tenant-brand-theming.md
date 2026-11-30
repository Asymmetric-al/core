# ADR-0243: Declarative Web Studio and Unified Tenant Brand Theming across Donor and Missionary Dashboards

**Status:** Accepted (2026-11-30 founder ruling). Amends Phase 42 (`web-studio-hybrid`) and extends Phase 24 (`multi-site-management`) immutable Brand Versions across `apps/donor` and `apps/missionary`. Records target product and architectural intent; does not claim runtime implementation. Tracking issue: [AL-2912](https://github.com/Asymmetric-al/core/issues/2912).

## Context

Two structural pressures collided after the 2026-11-24 `adopt-tenant-owned-domains` ruling:

1. **Phase 42 custom TSX vs. Ruling 1 same-origin security:** Under Ruling 1, a ministry's public website (`/`) and Mission Control (`/admin`) share one browser origin (`ministry.org`). The earlier 2026-09-22 Phase 42 (`web-studio-hybrid`) plan proposed compiling ministry-authored Git/TSX repositories into Core's managed public runtime (requiring manual Asym engineering code review + Core redeployment per customer release, while executing customer code same-origin with `/admin`) plus a Puck visual composer requiring a separate isolated browser origin that has no valid host under Ruling 1.
2. **Tenant brand continuity on dashboards:** Ministries hosting their own external website under Ruling 6 (`www.ministry.org` hosted elsewhere, while Core runs Donor Dashboard on `give.ministry.org` and Missionary Workspace on `my.ministry.org`) — as well as single-domain tenants on `ministry.org/donor-dashboard` and `ministry.org/missionary` — need their **Donor Dashboard** and **Missionary Workspace** to match the organization's visual identity (design tokens, brand colors, logos, typography feel) while preserving Core's proven layout, navigation, accessibility, and functionality.

## Decision

### 1. Web Studio Stays 100% Declarative and Visual (Phase 42 Amended)

- **No ministry-authored TSX compiled into Core's managed runtime:** Phase 42 keeps declarative visual page authoring (Asym-owned trusted React section blocks, bounded `composition/2` Stack/Split/Grid layouts, semantic brand tokens, and sanitized rich text — the `WEB-VISUAL` capability set) and drops the ministry Git/TSX build-integration pipeline (`WEB-SOURCE` / `WEB-HYBRID` custom-code runtime) and separate isolated Puck origin.
- **Custom-coded websites use Ruling 6 + API/MCP:** Organizations that want custom developer-authored websites host their site externally on their own domain (`www.ministry.org`, e.g., Next.js, Astro, Webflow) and integrate with Core's giving, updates, and portals through Core's public API / MCP (`ADR-0240`) and Ruling 6 portal domains (`give.ministry.org`, `my.ministry.org`).
- **Same-origin safe by construction:** Because every Web Studio block is Asym-owned first-party code with zero customer script injection, visual editing and public rendering require neither an isolated third-party composer origin nor manual per-customer code review/redeployment.

### 2. Unified Tenant Brand Theming across Donor Dashboard and Missionary Workspace

Core extends [Phase 24's](../prds/sitestacker-parity/phase-24-multi-site-management.md) immutable, data-only **Brand Version** architecture with a clear brand-resolution hierarchy across Public Sites and tenant-wide dashboards:

- **Per-Site Public Websites & Site-Scoped Public Giving (Phase 24 D53/D54/D57 preserved):** Each public Site keeps its own immutable **Site Brand Version** (optionally initialized by one-time copy from the Tenant Brand Profile without live coupling), so a tenant operating two differently branded Sites serves each Site's exact brand on that Site's pages and public giving flows.
- **Tenant-Wide Portals (not Site-scoped):** One **Unified Tenant Brand Profile** governs **Donor Dashboard** (`/donor-dashboard` or `give.ministry.org`) and **Missionary Workspace** (`/missionary` or `my.ministry.org`), and supplies the default fallback for home-domain public giving when no separate Site Brand Version overrides it:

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
   - Active immutable Brand Versions resolve server-side from the verified tenant domain on the initial HTML response, emitting strictly validated CSS custom properties on the root container without inline JavaScript — 100% compatible with Ruling 1 CSP, Next.js Cache Components, Partial Prefetching, single-domain paths (`/donor-dashboard`, `/missionary`), and Ruling-6 split hosts (`give.ministry.org`, `my.ministry.org`).
   - Mission Control Brand Settings provides side-by-side light/dark live preview across Public Giving, Donor Dashboard, and Missionary Workspace before publishing, immutable version history, and 1-click reset to Core defaults.

## Consequences

- Removes a high-risk, high-maintenance custom-TSX build sandbox and manual code-review bottleneck from Core's roadmap while giving developer-heavy ministries a superior external-site path via Ruling 6 + API/MCP.
- Delivers cohesive, accessible, white-labeled ministry branding across both Donor and Missionary dashboards without CSS injection risk, FOUC, layout forks, or `base-maia` fragmentation.
- Historical 2026-09-22 `docs/prds/web-studio-hybrid/contracts/*.json` planning captures remain archived intact for audit provenance; operative Phase 42 scope follows this ADR (`WEB-VISUAL` declarative authoring only).

## Related Decisions

- [ADR-0240 — Agents as First-Class Users](./0240-agents-as-first-class-users-mcp-cli-and-risk-tiered-autonomy.md)
- [ADR-0231 — Core holds media bytes in private custody](./0231-core-media-custody-and-derived-live-use.md)
- [Adopt Tenant-Owned Domains](../../openspec/changes/adopt-tenant-owned-domains/design.md) (Rulings 1, 3, 6, 7)
- [Phase 24 Multi-Site Management](../prds/sitestacker-parity/phase-24-multi-site-management.md)
