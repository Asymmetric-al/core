# Design: Add Organization-Level Funds

## Context

See `proposal.md` for motivation and the owner's 30 November 2026 ruling.

Today `public.funds` holds fund rows with `legal_entity_id` (NOT NULL, locked on first money reference by `giving_target_entity_locks` and `private.freeze_giving_target_entity`) and `system_purpose` (`'fee_cover'` only, unique per Legal Entity). `platform.provision_tenant` creates one Legal Entity and one `'Fee cover'` fund, but no organization-level fund. No governed command or Mission Control screen writes `public.funds`. Downstream readers currently have four gaps:

1. `deriveFundType` (`packages/api`) infers fund types heuristically from `missionary_id`, dates, and `goal_amount`.
2. `checkout_giving_config` sets `recipient_name` only when `missionary_id IS NOT NULL`, leaving non-missionary funds with generic checkout copy.
3. `/reports` (`buildAdminCrmReport`) and `/contributions?fundId=` still read legacy `donations.fund_id` (null for line-based gifts) rather than WP8b's one SQL effective-amount view, and Home (`reads/dashboard-stats.ts`) uses a service-role cached reader.
4. `docs/security/field-policies/manifest.json` restricts every column on `public.funds` to Mission Control and classifies `funds.description` as `care`.

This design specifies **WP8d: Organization-level funds** across two implementation PRs without modifying code, migrations, manifests, or ADRs in this planning change.

## Goals / Non-Goals

**Goals:**

- Represent organization-level funds as ordinary `public.funds` rows with explicit `fund_kind`, `public_visibility`, `restriction_class`, optional dedicated public-facing note, and curated shortcut pin/order metadata.
- Govern every write through `tenant_guard` SQL commands enforcing `contributions.manage_settings` (held today only by `tenant_admin`), audit logging, mandatory reasons for hiding a listed fund or closing, and Legal Entity immutability after first money reference.
- Serve all Mission Control fund totals and Contribution Hub fund filters from WP8b's one SQL effective-amount view on the caller's token under RLS, keeping Reports, Home shortcuts, `Mod+K` search, and `/contributions?fundId=` consistent.
- Present active `listed` organization-level funds cleanly on the public giving choice surface and allow explicit single-fund Web Studio binding by Fund ID under ADR-0124 and ADR-0237.

### Not in this change

Creating, renaming, coding, pinning or changing the visibility of a missionary, project, campaign or other fund is outside this change. Staff see and close them (#696).

Merging two funds is replaced by the Closed Fund Rule: staff close one fund and correct its gifts to another. Reopening a closed fund and deleting a fund that has never received a gift are outside this change.

- No parallel `organization_funds` table; no fund accounting or "available balance" (Phase 20 / Phase 21).
- No new role, sub-role, or capability bundle change (Phase 12 owns configurable grants).
- No individual funds in the global Mission Control left sidebar (`packages/config/navigation.ts`).
- No automatic general-fund fallback or closed-link redirect (ADR-0124, ADR-0134, Owner Outcome 2).
- No recurring-giving engine changes (WP12 reuses `public.funds` active/visibility/Legal Entity rules).

## Decisions

### 1. Ordinary `public.funds` rows with explicit attributes (no parallel table)

- **Decision:** Extend `public.funds` with explicit columns rather than adding a second table:
  - `fund_kind` (organization-level vs missionary/other; keeping `system_purpose = 'fee_cover'` strictly for reserved system funds, with CHECK constraints ensuring an organization-level fund has `missionary_id IS NULL` and `system_purpose IS NULL`).
  - `public_visibility`: `listed | direct_link_only | hidden`, orthogonal to `is_active` (`true` active / `false` closed).
  - `restriction_class`: `unrestricted | purpose_restricted`, defaulting to `unrestricted` (Owner Decision 3; FASB ASC 958 / ECFA Standard 7 alignment).
  - Curated shortcut pin metadata (e.g., `shortcut_rank` or `is_pinned` + `pin_order`) constrained per tenant to at most six active organization-level funds (zero to six valid; four to six is the size the surfaces are designed for, with no enforced minimum) in the Mission Control strip (Owner Decision 4). Only an active fund holds a pin: closing a pinned fund removes its pin in the same governed command and the same audit row, keeping the order of the remaining pins and pinning nothing automatically.
  - Dedicated donor-facing short public note column (e.g., `public_note` / `public_summary`) classified safe for `public` and `donor` projections, rather than exposing existing `care`-classified `funds.description`.
  - `fund_code` (#696): the readable, stable name of the fund, unique in its organization. The fund ID or the ministry assignment ID is what Phase 13 calls the Designation. The first code is `fund-` and the fund's own ID, so it can hold no name. Staff may choose another for an organization-level fund until a gift, a monthly sign-up or a correction names it. An accounting code (#1055), a second fund list and a fallback fund are not part of this.
- **Legal Entity checkout and the fund lock.** The active change `build-crm-cms-database-foundation` owns "Financial Execution Is Pinned To One Exact Legal Entity" and contract `7839e3bf25aadc3dd152`. Under ADR-0237 it refuses mixed-entity intake before payment groups exist and refuses intake without an active settlement binding. WP8d tests that organization-level funds follow those rules. Its own Legal Entity requirement covers only the lock on the fund after its first money reference.
- **Alternatives considered:** A separate `organization_funds` table would split foreign keys across `donation_intake_lines`, `staged_gift_allocations`, `posted_gift_lines`, `giving_target_entity_locks`, and CMS bindings. Continuing heuristic `deriveFundType` is fragile and cannot express visibility or restriction class.

### 2. Legal Entity creation and backfill (Owner Decision 1)

- **Decision:** Wherever a Legal Entity is created, its active, `hidden`, `unrestricted` starter organization-level fund MUST be created in the same transaction by the one Legal Entity creation path. Today that single creation path is `platform.provision_tenant`; any later way to add a Legal Entity to an existing organization goes through that same shared creation function or it does not ship. The backfill migration is idempotent and covers every existing Legal Entity—seeded ones included—so a local stack and a hosted database end in the same state, with one starter organization-level fund per Legal Entity.
- **Rationale:** Every Legal Entity starts with a ready Fund ID without publishing placeholder copy prematurely, and routing every Legal Entity creation through one transactional function keeps future multi-entity additions and local seeds consistent with tenant provisioning. Staff explicitly name and switch the starter fund to `listed` (or `direct_link_only`) when ready.
- **Alternatives considered:** Auto-listing at provisioning risks generic copy going live; creating none leaves newly provisioned tenants without a starter fund; creating starter funds only in tenant-onboarding code would leave later Legal Entities added to existing organizations or seeded locally without a starter fund.

### 3. Governed writes via `tenant_guard` commands and existing `contributions.manage_settings` (Owner Decision 2)

- **Decision:** Signed-in users hold zero direct `INSERT`/`UPDATE`/`DELETE` grants on `public.funds`. Every lifecycle write (create, update display name/public note/restriction class, change visibility, update curated shortcut pins/order, close) runs through a `tenant_guard` SQL command (`SECURITY DEFINER`, fixed `search_path`, non-bypass guard role per ADR-0224) that verifies active tenant membership and `contributions.manage_settings` (held today only by `tenant_admin` via `contribution_admin`), writes an audit row to `public.audit_logs` (actor, tenant, fund ID, action, before/after summary, reason when required), and rejects hiding a `listed` fund or closing a fund without a non-blank reason. When closing a pinned fund, the same governed close command removes its pin in the same transaction and records both the closure and pin removal in the same audit row, preserving the relative order of the remaining pins and auto-pinning no replacement.
- Apply "A Fund Keeps Its Restriction Class After Its First Gift" in the governed edit command and in receipt and report readers. Serialize a class edit with receipt of the first gift so a concurrent edit cannot reclassify it.
- Apply the donation-lifecycle "Closed Fund Rule" at intake, staging and posting, WP12 renewal, and in the governed correction command. WP8d covers the eligibility decision and WP12 owns charging and renewal notices.
- **Deletion and Legal Entity safety:** `giving_target_entity_locks` and `private.freeze_giving_target_entity` already lock `legal_entity_id` once any money table row names a fund (`ON UPDATE RESTRICT ON DELETE RESTRICT`), and the governed command additionally refuses deletion whenever any intake, staging, posted, pledge, or outbox row references the fund.
- **Alternatives considered:** Allowing `staff:finance` to edit fund definitions was rejected by the owner until Phase 12 configurable grants exist; adding a new role was explicitly rejected.

### 4. Single-source figures and fund filters on caller tokens (WP8b effective-amount view)

- **Decision:** Reports (`/reports`, `FundsGrid`), Home shortcut strip (`/`), `Mod+K` search, and `/contributions?fundId=` read fund rows and period net giving exclusively on the caller's token under RLS (`admin.reports.view` for aggregate cards/shortcuts/search; `admin.gifts.manage` + `contributions.view_detail` for `/contributions?fundId=`), sourcing every currency total from WP8b's one SQL effective-amount view over immutable `posted_gifts`, `posted_gift_lines`, appended corrections, refunds, and lost disputes.
- **Effective-allocation filter parity:** Contribution Hub's Organization funds filter and exact `?fundId=<id>` filter read the same effective allocation from WP8b's one SQL effective-amount view (never legacy `donations.fund_id`), excluding `is_fee_cover` lines. A posted gift matches a fund when its effective amount in that fund is non-zero after every appended correction: it no longer matches a fund its whole amount was moved out of, and a gift partly moved matches both funds, each with its own effective amount, so Contribution Hub counts and totals agree with Reports.
- **Rules:** Sum `NOT is_fee_cover` lines by `gift_date`; never sum mixed currencies (emit `mixedCurrencyNotice`); read any "Awaiting review" count/amount separately from `staged_gift_allocations`; never read `funds.current_amount`; never call service-role cached readers like `reads/dashboard-stats.ts` (follows WP4b caller-token rules); never label figures "Available balance".
- **Reconciliation with `identity-and-access`:** All server handlers enforce capabilities (`admin.reports.view`, `admin.gifts.manage`, `contributions.view_detail`, `contributions.apply_corrections`, `contributions.manage_settings`, `web_studio.publish`) rather than raw sub-role strings (ADR-0210).

### 5. Staff shortcuts without sidebar clutter and accessible card patterns (Owner Decision 4)

- **Decision:** Show the same curated funds (at most six active organization-level funds; zero to six valid, with four to six as the designed size and no enforced minimum) in the same order in three Mission Control places:
  1. `/reports`: **Organization funds** strip above charts and `FundsGrid`, plus an _All / Organization funds_ filter. With zero pins, the strip is omitted and `/reports` shows its charts, `FundsGrid`, and the _All / Organization funds_ filter.
  2. Home (`/`): compact strip for `admin.reports.view` beside `QuickActionsRow`, linking to `/reports` and `/contributions?fundId=<id>`. With zero pins, the strip is omitted beside `QuickActionsRow`.
  3. `Mod+K` (`MissionControlNavigationSearch`): offers the same curated set first. Staff can then search all active organization-level funds by name or "general fund". With zero pins, no curated strip appears and staff still search all active organization-level funds by name or "general fund".
- `/settings/funds` is the governed administration screen for `contributions.manage_settings` (added as an Administration item under `/settings`, never individual fund links in `packages/config/navigation.ts`).
- **UI/a11y:** Built strictly with `@asym/ui` (`base-maia`, Base UI primitives, Zinc semantic tokens, `MetricGrid`/`Item`, `tabular-nums`): native focusable controls with explicit `aria-label`s, zero nested interactive controls, single-column mobile reflow with wrapped two-line names and zero horizontal scroll.

### 6. Public giving choice surface, template buttons, and Web Studio bindings (Owner Decision 5)

- **Decision:**
  - Public giving choice surfaces (currently `/workers` and `/ways-to-give` and starter templates, carrying forward onto WP7 release-backed public choice pages when WP7 retires sample routes) render a distinct **"Support our ministry"** section for active `listed` organization-level funds using a host-resolved public projection returning only public-classified safe fields (`id` link target, tenant-chosen `name`, optional dedicated public note).
  - Template giving buttons (#2857 item 49) lead to that public choice list rather than a hardcoded general-fund slug or a per-Site featured-fund setting.
  - Update `checkout_giving_config` to resolve `f.name` for active, non-reserved, non-hidden funds (both `listed` and `direct_link_only`) so `/checkout` displays `"Your gift goes to <Fund Name>."` and rejects `hidden`, closed, reserved `fee_cover`, cross-tenant, or cross-entity targets fail-closed.
  - Web Studio binds a single-fund CTA or page to an organization-level fund by its exact Fund ID (`web_studio.publish`, ADR-0124 / ADR-0237). If the bound fund is later closed or set to `hidden`, the published page stays public, hides Give fail-closed, and reports the unavailable binding to authorized staff in Web Studio.

## Affected Apps, Packages, Stores, And Documents (For WP8d Implementation)

- **Database (`supabase/migrations/`):** `public.funds` columns & constraints, `tenant_guard` fund commands + audit rows, single transactional Legal Entity creation path (today `platform.provision_tenant`) starter fund insert, idempotent backfill migration covering all existing and seeded Legal Entities, `checkout_giving_config` name/visibility fix, host-resolved public org-fund projection function, WP8b effective-amount readers for org funds.
- **Security manifest & ADRs:** `docs/security/field-policies/manifest.json` rows for new/public-classified `funds` columns (preserving `care` privacy on `funds.description` and closing `missionary`/`export` as appropriate); dated clarifying notes on `docs/adr/0124-one-exact-page-giving-binding-for-phase22-mvp.md` and `docs/adr/0237-funds-and-ministry-assignments-as-interim-giving-targets.md`.
- **Packages:** `packages/api` (fund commands, caller-token report/Home/search/contribution readers, public giving config & choice-list readers), `packages/config/navigation.ts` (`/settings/funds` admin nav entry only), `packages/auth` (reuses existing capabilities unchanged), `packages/ui` (reuses existing `base-maia` primitives).
- **Apps:** `apps/admin` (`/settings/funds`, `/reports`, Home, `Mod+K`, `/contributions`), `apps/donor` (public choice surface, template CTAs, `/checkout`, donor portal history/receipt display), `apps/missionary` (unchanged, verified excluded).

## Risks / Trade-offs

- **WP7 public route transition** → Sample routes (`/workers`, `/ways-to-give`) exist today on `develop` but WP7 converts them into starter layouts and release-backed pages. PR 2 targets the active public choice routes and starter templates without baking sample-route assumptions into the database projection or checkout contract.
- **Line-level refund/correction splits before WP8c** → WP8b provides the effective-amount view over posted lines; if line-level refund/correction splits ship in WP8c, PR 2 either waits for WP8c or discloses the WP8c boundary clearly before exposing net-giving cards in production.
- **Field-policy widening on `public.funds`** → Exposing `funds.description` (`care`) publicly would violate the Phase 3 sensitive-fields contract. Adding a dedicated public-note column and classifying only safe display fields for `public`/`donor` projections keeps internal/care data strictly behind Mission Control.

## Migration, Validation, And Rollback

- **Deployment prerequisites (hosted DB):** Release 9 (Guest Giving 2b PR C) and WP8b applied through `release-database` with matching schema fingerprint and green field-policy census; every tenant has a Legal Entity and `'fee_cover'` fund; pre-backfill read-only check of `public.funds`; for live giving, active Stripe Connect binding, verified `site_domains` host, and `GUEST_GIVING_ENABLED` cleared (#2857 items 20–22, 61).
- **Migration order:** Expand-only schema migration adding columns, CHECK constraints, governed commands, and idempotent backfill of one hidden starter fund per existing Legal Entity; forward-only once real gifts name an organization-level fund (`giving_target_entity_locks` prevents destructive drops).
- **Validation:** TDD unit tests, disposable Postgres migration/catalog/field-policy/RLS/two-tenant tests, caller-token Home/Reports/Contributions parity tests against WP8b's effective-amount view, checkout & Web Studio fail-closed tests, and keyboard/narrow-viewport accessibility checks.
- **Rollback:** This planning change reverts cleanly via git revert. WP8d PR 1 can revert only before real gifts reference new organization-level funds; after real money flows, containment and forward fixes apply. WP8d PR 2 (UI/readers) reverts independently while PR 1 schema and commands remain intact.
