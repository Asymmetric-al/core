# Brief: LC-0, the cutover repairs (product code; before the linter cutover)

Rules: `SCRATCH\council\a1\common.md` (read first). **Exception:** this task edits product code under `apps/**` and
`packages/**`, only at the sites listed below. Base: `git fetch origin chore/AL-2728-quality-toolchain`, detach at
`ab0c41f48`. Run `bun install --frozen-lockfile`. **Never end your turn while a command runs.** Do not commit or push.

Read: `AGENTS.md` and the nearest `AGENTS.md` of every file you edit; `docs/ai/rules/frontend.md` for React files;
`openspec/changes/adopt-ultracite-quality-toolchain/design.md` section 4.5 (Repairs: preservation tests first,
behavior unchanged, money and tenant paths with extra care); `SCRATCH\council\a1\reports\pl-1.md` ("Protected cutover
findings") and `reports\qb-1.md` (the four database findings).

## Sites

Typed Oxlint through the launcher (`node tooling/quality/lint.mts --typed <path>`), incumbent rules ESLint enforces
today (they can never be pending):

- `react/purity` ×9: admin `app/(app)/crm/giving-by-year-chart.tsx:164`,
  `features/support-hub/components/settings/automations/AutomationRuleForm.tsx:127,128`,
  `features/support-hub/hooks/use-support-stats.ts:35`; donor
  `app/(dashboard)/donor-dashboard/history/page-content.tsx:329`, `.../wallet/page-client.tsx:162`,
  `features/donor/components/donor-dashboard-main-body.tsx:408`; missionary `app/analytics/page-client.tsx:158`,
  `app/tasks/page-client.tsx:864`.
- `import/no-duplicates` ×2: `packages/ui/components/primitives/motion-preset.tsx:3`, `ripple-button.tsx:3`.
- `react-hooks/exhaustive-deps` ×1: admin `src/cms-ui/web-studio/collections/shared/list-workspace/relationship-filter-options.ts:119`.
- `react/refs` ×1: donor `app/(public)/(solid)/checkout/checkout-client.tsx:2342` (a checkout: money path — extra care).
  Query bridge (`bun run lint:query` in `packages/database` once wired, or
  `node ../../node_modules/eslint/bin/eslint.js --config ../../tooling/quality/eslint-query.config.mjs hooks/member-care.ts`
  from `packages/database`; the config is added by the QB-1 commit — if absent at your base, apply
  `SCRATCH\council\a1\patches\qb-1.patch` unstaged and exclude it from your output):
- `no-rest-destructuring` ×4: `packages/database/hooks/member-care.ts:214,237,246,255`; keep each hook's public
  return shape and per-consumer query observation.

Also explain why the incumbent ESLint did not report these (rule options, scope, or a reimplementation difference);
if Oxlint's report is a false positive, say so with evidence instead of changing code, and propose the narrowest
config treatment.

## Rules for each repair

Red-green at the nearest stable seam: where behavior could change, first add a focused test that pins it (render or
hook test next to the neighbors), then repair. No suppressions, no `eslint-disable`, no casts to silence. Typecheck the
workspace after each group.

## Verify (command, exit, duration)

Typed launcher on each touched file (0 findings for these rules); the database bridge; the workspace typechecks
(`bun run typecheck --filter=<workspace>`); the tests you add and the existing tests of each touched module;
`bunx prettier --check` on touched files.

## Output

`SCRATCH\council\a1\patches\lc-0.patch` and `SCRATCH\council\a1\reports\lc-0.md` (each site: cause, change, test,
why ESLint missed it or why it is a false positive; commands with results; open questions). Short final summary.
