# Design

## Context

On 2026-12-20, the checkout at `46c337912feda285e0092c20986962dc10870214`
used Oxlint 1.98.0 with the Ultracite React preset and Core's ordered
overrides. The table counts tracked JSX and TSX files and the effective
`jsx-a11y` errors enabled **per file**. These are coverage counts, not
violation totals or a ratchet.

| Scope                                                  | Files | Rules at error |
| ------------------------------------------------------ | ----: | -------------: |
| `apps/admin`                                           |   409 |             34 |
| `apps/donor`                                           |    76 |             34 |
| `apps/missionary`                                      |    71 |             34 |
| `apps/factory-console`                                 |    18 |             34 |
| `packages/ui` outside the nine vendored grid files     |   207 |             34 |
| `packages/ui/components/reui/data-grid` vendored files |     9 |              0 |
| `packages/missionary`                                  |    31 |             34 |
| `packages/database`                                    |     4 |             34 |
| `packages/lib`, including the public CMS renderer      |     8 |             34 |
| `packages/auth`                                        |     3 |             34 |
| `packages/api` client boundary test fixtures           |     2 |             34 |
| `tests`                                                |   683 |             34 |

To reproduce, enumerate `git ls-files -z apps packages tests` ending in
`.tsx` or `.jsx`. Run
`node node_modules/oxlint/bin/oxlint -c oxlint.config.mts --print-config`.
For each path, respect ignores and merge the printed root rules and matching
overrides in order, skipping excluded matches. Count the `jsx_a11y/` keys
whose severity is `deny`, taking the first item of configured rule arrays.
The printed config contains overrides, so a count of top-level rules alone
misses the JSX scope.

The JSX override declares 36 rules. The preset leaves `no-autofocus` off
and Core disables `prefer-tag-over-role`. The other 34 are errors, including
`anchor-ambiguous-text` and `control-has-associated-label`. The vendored
grid override removes those checks on its nine exact paths. This is separate
from the six-workspace shadcn bridge.

### Component semantics and probes

Global `jsx-a11y` component and attribute maps are empty and there is no
polymorphic prop setting. The `label-has-associated-control` options recognize
`Label` and the controls `Input`, `Select`, `Textarea`, `Checkbox` and
`Radio` at depth 3. This recognition belongs to that rule alone.
`aria-role` ignores non-DOM components. There is no general mapping of
`ButtonLink` to `a` or Next.js wrappers to native elements.

Isolated `policyFixture` and `lintSamples` probes from
`tests/fixtures/quality/launcher.ts` confirmed the same results in all four
apps, the first-party package scopes and tests. An image missing alt text,
an empty anchor, an unassociated `Label`, a checkbox without checked state
and a tab-focusable plain span each produced accessibility diagnostics.
An empty `ButtonLink` did not trigger the anchor checks. Neither did the
required-ARIA-props rule flag a named, focusable vertical separator missing
`aria-valuenow`. The vendored grid control produced no accessibility diagnostics.

## Goals and non-goals

Protect current coverage and close demonstrated gaps in shared native
semantics. Keep the existing lint engine, UI ownership, advisory reports
and browser tests. This proposal does not authorize editing vendored files
or expanding existing exclusions.

## Decisions

### D1. Verify effective coverage at the root entry point

Derive JSX workspaces from the repository, including packages outside the
shadcn bridge. Test both rule resolution and representative failures with
corrected controls. Check the public CMS renderer explicitly. A new renderer
must inherit coverage. A missing diagnostic needs investigation even if the
rule is configured at error.

### D2. Establish native semantics before mapping a component

Classify shared exports by their default native element or composite behavior.
Check server-renderable roots and test actual imports, internal paths, aliases,
namespace access and local bindings. An element-name mapping must not mistake
a chart label or an SVG icon for a form label, image or link. Reject ambiguous
name-only mappings until collisions are resolved. Verify overrides such as
Base UI `render` in the browser.

### D3. Preserve focus behavior and the existing debt boundary

Decision 6.21 permits precisely `tabpanel` and `separator` in
`no-noninteractive-tabindex`. A keyboard-adjustable column separator needs a
name, a vertical orientation, its width and the actual minimum and maximum.
Verify rendered values during drag and after arrow keys, Shift steps and
clamping. A fixed separator stays outside the tab sequence without range
attributes. Seed a missing current value in the behavioral test. Static lint
alone cannot prove that width tracks the rendered column.

The accepted `code-quality-toolchain` requirements **No Baseline Remains**,
**Unenforced Paths Do Not Grow** and **Typed Lint Reports Unused Directives**
apply. Oxlint ignores ESLint disable comments. No findings from this proposal
may enter a suppression file, new directive or count allowance. Fix a real
violation at its source. Resolve false positives in the proposed mapping with
positive and negative controls, or leave the proposal pending.

## Migration and rollback

After ratification, refresh the inventory and write failing policy fixtures
before any config change. Verify the fixes, browser behavior, local lint and
required CI check. Revert only the additional policy and mappings on a
regression. No data migration or deployment change is involved.

## Open question

Should the owner adopt the additional shared-component checks under these
constraints, or retire this proposal and retain the measured coverage?
