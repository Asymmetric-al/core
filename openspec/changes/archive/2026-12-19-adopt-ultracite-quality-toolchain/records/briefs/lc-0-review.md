# Brief: independent review of LC-0 (17 product-code repairs before the linter cutover)

You are the reviewer; the author was a different model. **Read-only review: change no file except applying the two
patches below in your own worktree. Do not commit or push. Never end your turn while a command runs.**

SCRATCH = `<coordinator-scratchpad>`.

## Setup

`git fetch origin chore/AL-2728-quality-toolchain`; `git checkout --detach ab0c41f48`; `bun install --frozen-lockfile`;
`git apply SCRATCH\council\a1\patches\qb-1.patch` (tooling only, already reviewed, not under review), then
`git apply SCRATCH\council\a1\patches\lc-0.patch` (under review: 13 product files, 4 new tests).

Read: `AGENTS.md` ("Code review rules"), the nearest `AGENTS.md` of each touched file,
`openspec/changes/adopt-ultracite-quality-toolchain/design.md` section 4.5 (the forbidden repairs and the rules for
money, tenant, sorting, hashing and failure handling), `SCRATCH\council\a1\lc-0.md` (the author's brief) and
`SCRATCH\council\a1\reports\lc-0.md` (the author's report: treat every claim in it as unverified).

## What to decide

For each of the 12 sites in the report: is the repair correct, and does behavior stay the same except where the report
says it changes? Verify by reading the code and by running things, not from the report. In particular:

1. **Checkout (`apps/donor/app/(public)/(solid)/checkout/checkout-client.tsx`, a money path).** The payment
   submission is now built when the donor confirms instead of during render. Check the claim that none of the captured
   bindings can differ between render time and confirm time (stale closure, a value updated by a later render, refs,
   double submit, idempotency-key reuse and rotation, StrictMode). Read the factory and every caller. Try to construct
   a sequence of events where old and new code would charge, key or report differently; write it as a throwaway test
   if that is the quickest proof.
2. **`packages/database/hooks/member-care.ts`.** `withQueryFields` re-exposes TanStack Query result fields through
   getters. Check the field list against the installed `@tanstack/query-core` version's result shape (missing or extra
   fields, order, enumerability), that tracked-property semantics are right (a consumer re-renders when a field it
   reads changes, and only then), that every existing consumer of the four hooks still works (spread, destructure,
   `Object.keys`, passing the result on), and the types.
3. **`use-support-stats.ts`.** It now reads the inbox's shared minute clock. Find every consumer of the hook; is any
   outside `SupportNowProvider` (where the fallback is the epoch)? Is the behavior change described accurately?
4. **The `useState(() => new Date())` sites.** For each, could freezing "now" at mount show something wrong that the
   old code showed right (wallet expiry badges, current month or year, long-lived views, server-rendered output and
   hydration mismatch)? Report only cases with a concrete, realistic failure.
5. **`relationship-filter-options.ts`.** Is `useEffectEvent` used within React's rules for the installed version, and
   do the load, reload and abort behaviors match the old effect?
6. **Tests.** Does each new test fail for a wrong implementation (try one mutation per new test file and report the
   result)? Is any assertion weak, any existing assertion weakened, or any Core-owned module mocked?
7. **Forbidden repairs** of design 4.5: `any`, disguised assertions or cast helpers, always-true guards, boilerplate
   safety comments, removed runtime checks, deleted or loosened negative tests.

Run: `node tooling/quality/lint.mts --typed <each touched file>`; the Query bridge on `packages/database`
(`node ../../node_modules/eslint/bin/eslint.js --config ../../tooling/quality/eslint-query.config.mjs --no-inline-config "**/*.{ts,tsx}"`
from that directory); the four new tests and the existing tests of each touched module; the typecheck of the five
touched workspaces (`bun run typecheck --filter=<workspace>`).

## Output

`SCRATCH\council\a1\reports\lc-0-review.md`: a verdict per site (correct / defect / needs owner decision), then findings
ordered most severe first, each with `file:line`, the concrete failing scenario and the evidence (command, output),
then the mutation results, then commands with exit codes. Report only blocking or important findings; no style notes.
If you find nothing, say so plainly. Short final summary.
