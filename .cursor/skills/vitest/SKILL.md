---
name: vitest
description: Write, review, filter, mock, and debug Core unit tests with the repository's installed Vitest 5 configuration. Use for tests under Core's Vitest include paths, `vi.mock`/spies/timers, jsdom component tests, coverage output, focused reruns, or unit-test failures. Do not use for browser E2E flows or async Next.js Server Components.
---

# Vitest in Core

Use the repository harness as the source of truth. Core currently resolves
Vitest 5.0.5 from `bun.lock`; verify the exact version before relying on a newly
introduced API.

## Authority and test surface

Read these before changing tests or configuration:

- `vitest.config.mts` — include globs, aliases, Node default environment,
  timeouts, mock clearing, setup, and the supported V8 coverage provider.
- `tests/setup/unit-env.ts` — safe env defaults and browser shims.
- `scripts/verify/unit-tests.mjs` — the full unit gate and platform behavior.
- `docs/ai/rules/testing.md` — repository-wide test and CI policy.
- `node_modules/next/dist/docs/01-app/02-guides/testing/vitest.md` (or the committed `.next-docs/` copy) when testing Next.js code.

Do not use `bun test`; that selects Bun's test runner. Use Vitest through the
committed scripts or `bunx vitest`.

## Commands

Run focused commands locally. Required CI runs the whole unit and acceptance
suites on every push to a same-repository pull request, so never run a whole
suite on a machine you share with other agents (`docs/ai/rules/general.md`,
CI gate).

```bash
# Focused file or directory while iterating
bunx vitest run tests/unit/path/to/example.test.ts

# Focused test name
bunx vitest run tests/unit/path/to/example.test.ts -t "expected behavior"

# Watch a focused surface
bunx vitest tests/unit/path/to/example.test.ts

# A changed area: the tests you changed and every root Vitest file that names a file you changed
node scripts/verify/tests-naming-changes.mjs --run

# A focused run through the unit-test wrapper, with V8 coverage in coverage/
bun run test:unit -- tests/unit/path/to/example.test.ts
```

Whole-suite commands are CI's. Run them locally only on a machine you do not
share:

- `bun run test:unit` runs the whole non-acceptance unit suite with the
  supported V8 coverage provider; required CI runs it in three shards.
- `bun run test:unit:feedback` runs that whole suite first
  (`scripts/verify/unit-feedback.mjs`), then reruns the failing files (at
  most 20 by default; `UNIT_FEEDBACK_MAX_RERUNS` sets the cap) and writes a
  triage report under `test-results/unit-feedback/`. It is not a focused
  runner.

## Workflow

1. **Choose the boundary.** Test observable behavior at the smallest stable
   public boundary. Prefer pure logic/unit coverage; use Playwright when the
   claim depends on a real browser, routing, hydration, or an async Server
   Component.
2. **Place the test in an included path.** Match the existing `tests/unit`,
   `packages/api/tests/unit`, or `packages/auth` conventions from
   `vitest.config.mts`; do not invent a disconnected test root.
3. **Control the environment.** The default is `node`. Add
   `// @vitest-environment jsdom` only to files that need DOM APIs, and restore
   globals you change. `tests/setup/unit-env.ts` unmounts renders and clears
   its in-memory `localStorage` after each test, and fills missing APIs:
   `Element.prototype.getAnimations` returns `[]`, and `PointerEvent` falls
   back to `MouseEvent` only where it is absent (installed jsdom has its own).
   A component that comes to depend on a filled API passes on the default
   instead of failing, so a test whose behavior depends on it sets the result
   itself: `vi.spyOn(Element.prototype, "getAnimations").mockReturnValue(...)`
   (a bare spy calls through to the default) or `vi.stubGlobal`. jsdom has no
   `matchMedia`; stub it in the tests that need it.
4. **Mock boundaries, not the unit's internals.** Remember that `vi.mock` is
   hoisted. Use `vi.hoisted` for shared mock state, dynamic imports when a module
   must load after mocks, and `vi.importActual` for intentional partial mocks.
   Type the actual module, since an untyped `vi.importActual` returns
   `Record<string, unknown>` and accepts a stale key:
   `const actual = await vi.importActual<typeof import("./subject")>("./subject")`,
   then return `{ ...actual, name: vi.fn() } satisfies typeof actual`. Or
   `vi.spyOn` the real export. Either way a renamed export fails instead of
   passing vacuously (`69c742a2a`). The root `tests/` tree has no CI typecheck yet
   (#2732), so there `satisfies` fails only in the editor and `vi.spyOn` at run
   time. Do not mock pure libraries such as `zod`: a stubbed `parse` accepts
   what the real schema refuses (`08f3e8765`). Component tests render the real
   `@asym/ui` primitives and assert roles and states; mock only heavy editors
   or previews (`tests/unit/apps/admin/email/email-studio-page-client.test.tsx`).
   A mocked dialog passed while the real one never opened.
5. **Reset all changed state.** `clearMocks: true` clears call history but does
   not restore globals, timers, dates, env values, or spy implementations. Undo
   those changes in hooks.
6. **Run focused; the whole suite is CI's.** Iterate on the smallest file/name
   filter. Before a handoff run the tests you added or changed and every test
   file that names a file you changed
   (`node scripts/verify/tests-naming-changes.mjs --run`). `--run` runs the
   files the root Vitest configuration includes and prints the others as "not
   run here": run each of those with its own runner. Required CI runs
   `bun run test:unit` whole on every push to a same-repository pull request:
   run it locally only on a machine you do not share
   (`docs/ai/rules/general.md`, CI gate).

## Core-specific guardrails

- Unit tests must not call live Supabase, Stripe, Resend, Payload, or network
  services. Use deterministic fakes at repository boundaries.
- Keep real credentials out of tests. The committed env defaults are
  placeholders and intentionally clear the Supabase service-role key.
- Assert behavior and durable contracts, not incidental class strings or
  implementation order unless that order is itself the contract.
- Prefer explicit test data builders/helpers over large untyped fixture blobs,
  with two tenants and exact cents where they matter
  (`docs/ai/rules/testing.md`, "What a check proves").
- Avoid `.only`; use `.skip`/`.todo` only with the reason in its title and no
  hidden loss of required coverage. A test's reason goes in its title or
  assertion message, never a comment (`core/no-comments`).
- Coverage runs under Node with exact-version `@vitest/coverage-v8` and produces
  measured line, statement, branch and function reports. The default denominator
  is imported source under the configured filters, not all repository files.
  Do not infer whole-repository coverage or retrofit measured percentages onto
  historical fallback reports. Missing, malformed or zero-total reports are
  unavailable. The isolated-suite regression proves remapping and threshold
  enforcement; keep it passing when changing providers or worker behavior.

## Checklist

- [ ] The test exercises an observable contract at the right test layer.
- [ ] The file is inside a configured include path and uses the correct env.
- [ ] Mocks intercept external boundaries and respect Vitest hoisting.
- [ ] Globals, env, timers, dates, spies, DOM, and module state are isolated.
- [ ] Assertions are deterministic and do not depend on network or test order.
- [ ] The tests you added or changed pass, and so does every test file that
      names a file you changed; the whole suite is CI's.
- [ ] Coverage output is described without overstating its current signal.

## Provenance

See [references/upstream.md](references/upstream.md) for the reviewed upstream
source, version compatibility decision, license, and refresh workflow.
