# LC-0: the cutover repairs

Base: `git fetch origin chore/AL-2728-quality-toolchain`, `git checkout --detach ab0c41f48`; `git log --oneline -1` =
`ab0c41f48 test(AL-2728): compile the programs outside the workspaces in the unit run` (as specified). The QB-1 bridge
config is absent at this base, so `patches/qb-1.patch` was applied **unstaged** (`git apply --check` then `git apply`)
and is excluded from the patch (verified: no QB-1 path in `lc-0.patch`).

## Summary

All 13 typed-launcher findings and all 4 Query-bridge findings are repaired in code. No suppression, directive, cast or
pending entry was added; two existing `eslint-disable` directives were deleted because the code no longer needs them.
After the repairs: typed launcher 0 findings on all 17 touched files; the bridge 0 errors on all 69 database files;
the incumbent ESLint 0 new messages on every touched product file; five workspace typechecks pass; 50 test files /
418 tests pass. Patch: `patches/lc-0.patch`, 42,290 bytes, SHA-256
`4554b7750e1ccf64f5c20d910a6d3bdd0003d6a1740e610ca3b3892626fcb591`, 17 files, +874/−77.

Two things need the coordinator: the pending entry `react/rule-suppression` (apps/admin) is now clean and must be
deleted, or `lint-pending` fails; and the program inventory must be regenerated. Details under "Edits for the
coordinator". One repair (support stats) deliberately changes when "now" is read; see site 3.

## Files

Changed (product, 13): `apps/admin/app/(app)/crm/giving-by-year-chart.tsx`,
`apps/admin/features/support-hub/components/settings/automations/AutomationRuleForm.tsx`,
`apps/admin/features/support-hub/hooks/use-support-stats.ts`,
`apps/admin/src/cms-ui/web-studio/collections/shared/list-workspace/relationship-filter-options.ts`,
`apps/donor/app/(dashboard)/donor-dashboard/history/page-content.tsx`,
`apps/donor/app/(dashboard)/donor-dashboard/wallet/page-client.tsx`,
`apps/donor/app/(public)/(solid)/checkout/checkout-client.tsx`,
`apps/donor/features/donor/components/donor-dashboard-main-body.tsx`, `apps/missionary/app/analytics/page-client.tsx`,
`apps/missionary/app/tasks/page-client.tsx`, `packages/database/hooks/member-care.ts`,
`packages/ui/components/primitives/motion-preset.tsx`, `packages/ui/components/primitives/ripple-button.tsx`.

Created (tests, 4): `tests/unit/apps/admin/features/support-hub/use-support-stats.test.tsx`,
`tests/unit/apps/admin/web-studio-relationship-filter-options-hook.test.tsx`,
`tests/unit/apps/donor/history-current-month.test.tsx`,
`tests/unit/packages/database/member-care-query-fields.test.tsx`.

Nothing deleted. No manifest, config, record, `openspec/**` or `docs/**` file touched.

## Why the incumbent ESLint did not report these

Measured with the incumbent ESLint API per workspace config (`eslint-probe/run.mjs`, rule filter on the four parity
rules): every rule is enabled at error on every file, and there are 0 messages. Two findings sit in
`suppressedMessages`.

| Rule (Oxlint / incumbent)                            | Reason ESLint is silent                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Verdict                                                                                                                                                                                                                                  |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `react/purity` ×9 / `react-hooks/purity`             | Reimplementation difference. eslint-plugin-react-hooks 7.1.1 runs the React Compiler's purity check, which marks only `performance.now`, `Date.now` and `Math.random` impure (`cjs/eslint-plugin-react-hooks.development.js` ≈30186, 30203, 30281). All nine sites are `new Date()` with no argument, which the compiler does not type as impure. Oxlint flags `new Date()`/`Date.now()` in components and hooks, including inside `useMemo`, `useRef(...)` arguments and default parameters; it allows lazy `useState` initializers, effects, handlers and `new Date(arg)` (probe `probe/seeds.tsx`). | True positive: React's purity docs list `new Date()` as an impure render read.                                                                                                                                                           |
| `import/no-duplicates` ×2 / `import-x/no-duplicates` | Option/reimplementation difference. import-x 4.17.1 (default `prefer-inline: false`) files any declaration that has an inline `type` specifier in its `namedTypesImported` map (`lib/rules/no-duplicates.js:285-288`), so the plain value import and the mixed value/type import of `@asym/lib/motion` are never compared. Oxlint compares them.                                                                                                                                                                                                                                                       | True positive; the merge emits identical JS.                                                                                                                                                                                             |
| `react-hooks/exhaustive-deps` ×1                     | Inline `eslint-disable-next-line` at line 129 (suppressed message at line 130). Oxlint root sets `options.respectEslintDisableDirectives: false` (`oxlint.config.mts:549`, design L2).                                                                                                                                                                                                                                                                                                                                                                                                                 | True positive (missing `relationships`, `getEntityConfig`), deliberately silenced.                                                                                                                                                       |
| `react/refs` ×1 / `react-hooks/refs`                 | Inline `eslint-disable-next-line` at line 2341 (suppressed message at line 2342); same Oxlint option (E64).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | At runtime no ref is read during render: the factory only captures them. The rule cannot see across the call, so it is a false positive in effect. A repair with no behaviour change exists, so I repaired rather than keep a directive. |
| `@tanstack/query/no-rest-destructuring` ×4           | Scope: the incumbent database config enables no TanStack Query rule (QB-1).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | True positive. The new test shows a consumer that reads only `data` re-rendered on a fetch-status change (3 renders, not 2).                                                                                                             |

The plan's LC-1 conversion (`eslint-disable` → `oxlint-disable`) would have worked for both directive sites. Probe
`probe/rfo-converted.ts`: the converted directive suppresses the finding, because Oxlint's labels include the deps
array (`119:24, 113:9, 116:7, 130:6`). After this patch there is no `react-hooks/*` disable directive left in `apps/`
or `packages/` (`git grep`).

## Each site: cause, change, test

Preservation tests were run before and after each repair; red-green where the behaviour changes.

1. **`giving-by-year-chart.tsx:164`.** Cause: `crmGivingByYear(detail, new Date().getFullYear())` in render. Change:
   `const [currentYear] = useState(() => new Date().getFullYear())` before the early return. Test: existing
   `tests/unit/apps/admin/app/crm-record-drawer.test.tsx:428-450` pins `${thisYear} (so far)` and the zero year; it
   passes before and after.
2. **`AutomationRuleForm.tsx:127,128`.** Cause: the dry-run draft's `createdAt`/`updatedAt` call `new Date()` inside
   `useMemo`. Change: `const [draftedAt] = React.useState(() => new Date().toISOString())`, used for both fields and
   added to the deps. Not observable: the dry-run engine reads only `enabled`, `id`, `conditions` and `actions`
   (`lib/automation-engine.ts:53,55,65,73,83,93`), and `previewRule` goes only to `AutomationDryRunPreview`. Tests:
   existing `settings-automation-form.test.tsx` and `support-automation-row-identity.test.tsx` pass.
3. **`use-support-stats.ts:35`.** Cause: `now ?? new Date()` inside the stats memo. Change: the default "now" is the
   inbox's shared clock, `useSupportNow()` (`lib/now.tsx`), which exists for exactly this purity rule.
   - **This changes when "now" is read.** Before: the clock was read whenever rows or inbox changed. After: the
     provider's minute clock is used, so Past due also advances as time passes, and agrees with the SLA chips that
     already read it.
   - Why not mount-time state: rows refresh during a long session, so freezing now at mount would make Past due and
     "resolved today" go stale. Reading the clock per data change is exactly what the rule forbids.
   - Only consumer: `StatsStrip`, rendered only inside `SupportInbox`'s `SupportNowProvider`. Outside a provider the
     hook would use the epoch fallback.
   - Test, new `use-support-stats.test.tsx` (real `QueryProvider`, rows seeded in the cache, fetch stub that fails
     if called, fake Date and interval). Counts past-due at the clock time and uses a supplied `now`: pass before and
     after. "Moves a conversation into Past due as the inbox clock passes its target": red before (`expected 1 to be
     2`), green after.
4. **`history/page-content.tsx:329`.** Cause: `new Date().getMonth()` in `YearSummaryCard`. Change:
   `const [thisMonth] = useState(() => new Date().getMonth())`. Test: new `history-current-month.test.tsx`
   (`next/dynamic` stand-in that shows `currentMonth`; fake Date 20 May 2026) asserts `4` for the current year and
   `11` after choosing 2025 in the Year select. Passes before and after.
5. **`wallet/page-client.tsx:162`.** Cause: `const now = new Date()` in render. Change: lazy state. Test: existing
   `wallet-page.test.tsx`, which fixes the clock and pins the ok/soon/expired badges, passes.
6. **`donor-dashboard-main-body.tsx:408`.** Cause: `Given in ${new Date().getFullYear()}`. Change:
   `const [today] = React.useState(() => new Date())`, used for both the heading and `givenThisYear(portal, today)`,
   so the heading year and the summed year cannot differ. Test: existing `overview-phone-summary.test.tsx` pins
   `Given in ${year}` and `$706.67`; passes.
7. **`missionary/app/analytics/page-client.tsx:158`.** Change: `React.useMemo(() => new Date(), [])` becomes
   `React.useState(() => new Date())`. Both mean "time at mount", so nothing changes. Tests: existing
   `analytics-page.test.tsx` (fixed clock) and `analytics-retry-focus.test.tsx` pass.
8. **`missionary/app/tasks/page-client.tsx:864`.** Cause: `const now = new Date(); now.setHours(0, 0, 0, 0);` inside
   `displayedTasks`, but `now` is never read; the filters use date-fns `isPast`/`isToday`. Change: the two dead lines
   are deleted. Tests: the seven existing task suites pass.
9. **`motion-preset.tsx:3`, `ripple-button.tsx:3`.** Change: `useReducedMotion` is merged into the existing
   `@asym/lib/motion` import. No behaviour. Tests: existing UI contract tests pass.
10. **`relationship-filter-options.ts:119`.** Cause: the effect uses `relationships` and `getEntityConfig` but is keyed
    on `[key, apiURL]`, with the directive.
    - Change: the load moves into a `useEffectEvent` (React 19.3.1; precedent `apps/admin/app/(app)/crm/page-client.tsx:119`).
      The effect stays keyed on `[key, apiURL]` and passes `apiURL` in; the guard becomes `key === ""`, equivalent
      because every relationship has a non-empty name. The directive is deleted.
    - Why not just add the deps: Payload memoizes `getEntityConfig` and `collectionConfig.fields` on
      `config.collections`, so a config refresh would reload, and an unstable `fields` array loops.
    - The pre-existing `as { admin?: … } | undefined` cast moved unchanged into the effect event; it is not new.
    - Test: new `web-studio-relationship-filter-options-hook.test.tsx`, six cases, all passing before and after: loads
      once with the title field; no reload for rebuilt fields or config; reloads on changed relationships; reloads on
      a changed API route; no request without relationships; aborts on unmount. Payload's `useConfig` is replaced at
      the external-library boundary, as in every Web Studio neighbour.
11. **`checkout-client.tsx:2342` (money path).** Cause: refs passed to `createCheckoutPaymentSubmission` during render.
    - Change: `handlePayment` becomes an arrow that builds the submission and calls its `handlePayment(stripe, elements)`
      when the donor confirms. The directive is deleted.
    - Why behaviour is identical: the factory body only defines the handler (lines 1748-2035), and none of the 26
      captured bindings is reassigned in `useCheckoutModel` (25 `const`s and the `stripeOverride` parameter; the only
      later writes are to `.current` inside effects), so each confirm sees exactly the values the render-time factory
      saw.
      The new function's identity per render is unchanged too.
    - Line 4 `/* eslint react-hooks/refs: "error" */` is untouched.
    - Tests: existing `checkout-client.test.tsx`, 49 tests, pass before and after. These include repeat confirm
      before re-render, StrictMode replays, stale attempts after a params rerender, and idempotency-key reuse and
      rotation.
12. **`member-care.ts:214,237,246,255`.** Cause: `{ ...query, data }` reads every getter of TanStack's tracked proxy,
    so each consumer observed every field.
    - Change: one local helper, `withQueryFields(query, data, extra)`, returns an object literal with a getter for each
      of the 25 result fields in TanStack's runtime order (`queryObserver.js` createResult), `data` in its slot, then
      `extra`. Each field is read only when a consumer reads it.
    - Shape: keys are own and enumerable, the same set in the same order. The return type is
      `Omit<UseQueryResult<T>, "data"> & { data } & extra`, so a field missing after an upgrade is a compile error.
      Each hook still calls `useQuery`, so every consumer keeps its own observer.
    - Test: new `member-care-query-fields.test.tsx` (real `QueryProvider`, fetch stub).
      - Pass before and after: exact `Object.keys` versus the raw query plus the four directory figures; loading
        defaults; activity filter, profile and notes data with their keys; a consumer reading `isFetching` sees
        `[true, false]`; a profile consumer sees a changed profile.
      - Red before, green after: "does not re-render a consumer of the directory's data when only the fetch status
        changes" (`expected 3 to be 2`).

## Controls (negative)

- **Relationship hook, naive fix.** Deps `[relationships, apiURL, getEntityConfig]` applied temporarily: 4 of 6 fail,
  with request loops of 120 and 9,123 requests. File restored.
- **Checkout, frozen handler.** The same wrapper wrapped in `useCallback(…, [])` applied temporarily: 22 of 49 fail
  (amount, idempotency, StrictMode, success cases). Restored byte-for-byte (`cmp`).
- **History card, two wrong variants.**
  - Past-year branch dropped: "past year … December" fails (`'4'` vs `'11'`).
  - Month off by one: "current year …" fails (`'5'` vs `'4'`).
  - Restored; matches staged content.
- **Support stats.** The pre-repair hook (fixed until data changes) fails the clock test (`1` vs `2`).
- **Member-care.** The pre-repair spread fails the tracking test (`3` vs `2`). The first draft of that test passed
  before the fix: the fetch resolved before TanStack's notification, so the two status changes coalesced. I fixed the
  test by holding the refetch open, so the "fetching" notification is delivered first.
- **Base state.** Oxlint 1.94.0 run directly with a minimal config (`react-hooks/exhaustive-deps`,
  `respectEslintDisableDirectives: false`) on the base file: the converted `oxlint-disable` directive suppresses the
  deps finding; the ESLint directive does not.

Not run as wrong-variant controls: the chart, wallet, dashboard and analytics sites. Their existing tests pin
clock-derived output and pass before and after.

## Commands and results

| Command (repo root unless noted)                                                                                                            | Exit   | Time                                                            | Result                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------------------------- | ------ | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `bun install --frozen-lockfile`                                                                                                             | 0      | 210 s                                                           | 1,976 packages                                                                                                  |
| `node tooling/quality/lint.mts --typed --format json <12 sites>` (before)                                                                   | 1      | —                                                               | 13 diagnostics, exactly the brief's list                                                                        |
| bridge `eslint --config ../../tooling/quality/eslint-query.config.mjs … hooks/member-care.ts` (packages/database, before)                   | 1      | 13 s                                                            | 4 errors (214, 237, 246, 255)                                                                                   |
| incumbent ESLint API, 4 parity rules, per workspace config (before)                                                                         | 0      | admin 228 s, donor 34 s, missionary 19 s, ui 18 s               | 0 messages; suppressed: deps @130, refs @2342                                                                   |
| `bunx vitest run --maxWorkers=4 <44 existing files>` (before)                                                                               | 1      | 245 s                                                           | 40 files / 208 tests pass; 4 files hit "Timeout waiting for worker" (machine load)                              |
| rerun of those 4 files, `--maxWorkers=1` (before)                                                                                           | 0      | 73 s                                                            | 4 files / 165 tests pass                                                                                        |
| typed launcher, 13 product files + 4 new tests (final)                                                                                      | 0      | 22 s                                                            | 0 warnings, 0 errors, 17 files                                                                                  |
| `CORE_LINT_AUDIT_PENDING=1` launcher, 13 product files, before vs final                                                                     | 1 / 1  | 41 s / 6 s                                                      | 558 → 551 (deltas below)                                                                                        |
| bridge on `"**/*.{ts,tsx}"` in packages/database, QB-1 flags (final)                                                                        | 0      | 24 s                                                            | 69 files, 0 errors, 0 fatal                                                                                     |
| incumbent `eslint hooks/member-care.ts` (packages/database, final)                                                                          | 0      | 30 s                                                            | clean                                                                                                           |
| incumbent ESLint API, all rules, every touched product file (after all repairs, before the last two blank lines and the type-argument edit) | 0      | admin 299 s, donor 25 s, missionary 11 s, ui 59 s, database 9 s | 0 messages, except checkout's 37 `shadcn/no-restyle` = its ledger count (the API run does not apply the ledger) |
| `bunx prettier --check` on the 17 files                                                                                                     | 0      | 2 s                                                             | all formatted                                                                                                   |
| `bunx vitest run --maxWorkers=2 <46 existing + 4 new files>` (final)                                                                        | 0      | 296 s                                                           | 50 files / 418 tests pass                                                                                       |
| `bun run typecheck --filter=@asym/database` / `admin` / `donor` / `missionary-app` / `ui` (final)                                           | 0 each | 14 / 53 / 10 / 9 / 3 s                                          | 3 / 13 / 12 / 12 / 6 tasks (ui fully cached; same inputs as an earlier run)                                     |
| `tsc -p <temp config extending each test program, files = my tests>` (admin, donor, `tests`; temp configs deleted)                          | 0 each | 31 / 17 / 2 s                                                   | the new tests compile under their programs' strict settings                                                     |
| `node scripts/verify/typescript-programs.mts --check` (after staging)                                                                       | 1      | 66 s                                                            | inventory stale: 4 new tracked tests                                                                            |
| `git diff --cached --check`; `git apply --cached --reverse --check lc-0.patch`                                                              | 0 / 0  | —                                                               | —                                                                                                               |

Audit deltas on the 13 product files, by rule:

- Gone: `react(purity)` −9, `import(no-duplicates)` −2, `react(refs)` −1, `react-hooks(exhaustive-deps)` −1,
  `eslint(no-duplicate-imports)` −2, `react(rule-suppression)` −1.
- Added: `react(hook-use-state)` +6 (pending, RS-react), `typescript(no-deprecated)` +2 (pending, packages/database),
  `import(consistent-type-specifier-style)` +1 (pending, packages/database). Every new finding is in an existing
  pending scope; no entry is added or widened.
- `typescript(no-unnecessary-type-arguments)` +2 and `anti-slop(require-readable-spacing)` +2 appeared in an
  intermediate run and were removed.

**Not run:** the whole lint, typecheck or unit suite; `ci:preflight`; `lint-pending.mts` (a whole-repo audit); Linux;
any browser or runtime check. The incumbent ESLint was not rerun on `AutomationRuleForm.tsx` and `page-content.tsx`
after the final edits, which only added one blank line each (Prettier-verified). The QB-1 `lint:query` script is not
wired at this base, so the bridge ran by its direct command. The root ESLint config reports `no-restricted-imports` and
`import-x/order` messages on the new tests, but no incumbent gate lints `tests/` (lint-staged covers
`{apps,packages,tooling}` only; turbo lint is per workspace). The Oxlint launcher, which does gate tests, reports 0.

## Differences from the plan

- **Directives.** E64 and design §5 step 4 planned to convert checkout line 2341 to
  `oxlint-disable-next-line react/refs` at LC-1. LC-0 repairs the code instead, so no directive remains. The same
  holds for the relationship directive. Line 4's inline configuration comment is untouched and LC-1's planned
  root-config override for it still applies.
- **Naming.** The brief says `react-hooks/exhaustive-deps`; Oxlint prints `react-hooks(exhaustive-deps)`, and the
  parity record maps it to `react/exhaustive-deps` (`eslint-parity.json`). Same rule.
- **"Behaviour unchanged" is not absolute for clock reads.** Any repair that stops reading the clock in render changes
  when it is read.
  - Sites 1, 4, 5 and 6 now read it once per mount. A view left open across a year or month boundary keeps the old
    value until it remounts; before, it changed on the next incidental re-render. Site 7 already read it once per
    mount.
  - Site 3 follows the inbox's minute clock, described above.
  - No tested or user-visible behaviour changed otherwise.

## Edits for the coordinator

1. **`tooling/quality/pending.json`: delete**
   `{"rule": "react/rule-suppression", "workspace": "apps/admin", "task": "RS-apps-admin", "count": 1}`. Its only
   finding was the directive this patch deletes (audit 1 → 0; no `react-hooks/*` directive left in apps or packages),
   so `scripts/verify/lint-pending.mts` would report "Delete clean pending entry" (`lint-pending.mts:145-150`). Per
   PL-1, a removed entry gets a failing seed against the real config; that seed is yours.
2. **Snapshot counts, informational** (no entry added or widened):
   - `react/hook-use-state` 20 → 26
   - `typescript/no-deprecated` (packages/database) 1 → 3
   - `import/consistent-type-specifier-style` (packages/database) 16 → 17
   - `eslint/no-duplicate-imports` 5 → 3

   Refresh them with `lint-pending.mts --counts` if you keep the counts in sync.

3. **Program inventory:** after integrating, run `node scripts/verify/typescript-programs.mts --write`, then `--check`.
4. **LC-1 plan:** drop the line-2341 directive conversion from E64's step; keep the line-4 override.

## Open questions

1. **`react/hook-use-state` against `react/purity`.** React's documented purity fix, a value-only lazy initializer
   (`const [now] = useState(() => new Date())`), is flagged by `react/hook-use-state`, which wants
   `[thing, setThing]`. An unused setter would break `no-unused-vars`, and `useMemo` breaks purity. Oxlint's rule has
   only `allowDestructuredState`. Options: keep these six as accepted when RS-react repairs the rule, or move
   `react/hook-use-state` into §4.2's "Core conventions" off-group. I recommend the latter.
2. **Support stats semantics (site 3).** Accept the alignment with `SupportNowProvider`, or prefer once-per-mount
   (which goes stale over a session)?
3. **`isInitialLoading`.** Member-care keeps the deprecated field so the public shape is unchanged, which costs +2
   pending `no-deprecated`. No consumer reads it; dropping it would narrow the public shape. Your call.
