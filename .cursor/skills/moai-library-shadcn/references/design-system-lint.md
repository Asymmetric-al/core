# Core design-system lint workflow

Use this reference for UI implementation, registry adoption, lint failures,
and changes to shared components, tokens, contracts, or lint policy. It is
subordinate to `packages/ui/AGENTS.md` and the frontend rulebook. Unrelated
backend work and prose-only edits do not require this workflow.

To fix a specific finding, start with
[design-system-lint-fixes.md](design-system-lint-fixes.md). Every finding
links to it. This page stays the authority for policy, boundaries, debt
and maintenance.

## Vetted version and compatibility

`@asym/eslint-config` owns the exact `@shadcn/lint@0.2.3` pin and its
Core-maintained Bun patch. The [published tarball](https://registry.npmjs.org/@shadcn/lint/-/lint-0.2.3.tgz)
was checked against registry SHA-512 integrity on 2026-10-21. Versioned
[source, documentation and tests](https://github.com/shadcn-ui/lint/tree/bceee0febd2b84340d1650e338c3458e12bd356d)
were reviewed separately. npm's provenance payload identifies that commit and
[release run](https://github.com/shadcn-ui/lint/actions/runs/39208030916/attempts/1).
Its signature chain was not independently verified; this is not independent
source-to-build attestation.

The root `patchedDependencies` entry applies
`tooling/eslint-config/patches/@shadcn%2Flint@0.2.3.patch` during frozen installation.
The tooling owner maintains five narrowly scoped repairs that remain necessary
in the published release. Each was reported upstream with a minimal
reproduction on 2026-10-30:

1. Resolve a consumer barrel through the defining component index, retaining
   upstream `node_modules` guards and import identity
   ([#134](https://github.com/shadcn-ui/lint/issues/134)).
2. Validate exact plugin-generated contract classes with the actual Tailwind
   compiler. Unknown classes and broken themes still fail
   ([#135](https://github.com/shadcn-ui/lint/issues/135)).
3. Find a component's exact named, relative CVA factory in its defining file,
   with refreshed cache data. Keep upstream local-prop and barrel fallbacks
   ([#136](https://github.com/shadcn-ui/lint/issues/136)).
4. Attribute native `render` target presentation to the caller only when the
   current source proves a classless Base UI Trigger wrapper. Parenthesized
   JSX is equivalent. Styled owners, custom or opaque targets, higher-order
   components, shadowed imports and unknown implementations remain protected
   ([#129](https://github.com/shadcn-ui/lint/issues/129), with Core's
   reproduction in
   [a comment](https://github.com/shadcn-ui/lint/issues/129#issuecomment-6517163391)).
5. Preserve raw Base UI namespace-member provenance through shared re-exports.
   Local styled members and other external components keep their contracts
   ([#137](https://github.com/shadcn-ui/lint/issues/137)).

These are upstream-defect repairs, not an official fixed release. The
resolution, variant, theme and suppression suites are removal criteria:
remove each repair only when a current unpatched upstream package passes its
behavioral regressions. Requalify the patch on every release; an old hold is
not sufficient justification. Check the linked issues and release notes
first, but a closed issue alone is not removal evidence. Core configuration
calls the public ESLint plugin and supported options, with no private runtime
API.

The release supports Node >=20.19, ESLint >=9.30, the TypeScript ESLint parser

> =8.40, and Tailwind 4. The qualified cohort uses Node 24.22.1, Bun 1.4.3,
> ESLint 10.13.0, TypeScript ESLint 8.72.0, Next lint configuration 16.4.2,
> Tailwind 4.3.3, and Turbo 2.11.10. ESLint 10 compatibility is verified with the
> installed React, Hooks, JSX accessibility, import and unused-import plugins;
> retain their checks. Product compilation uses TypeScript 7 while AST tooling
> uses the maintained JavaScript compiler API described in the
> [compiler boundary](../../../rules/typescript-future-proofing.md).

Use the published plugin export. This release has no CLI or recommended
preset. Keep the six-rule policy and Core's explicit ownership contracts.
Relevant versioned upstream references are the
[rules](https://github.com/shadcn-ui/lint/blob/bceee0febd2b84340d1650e338c3458e12bd356d/docs/rules.md),
[analysis model](https://github.com/shadcn-ui/lint/blob/bceee0febd2b84340d1650e338c3458e12bd356d/docs/how-it-works.md),
and [troubleshooting](https://github.com/shadcn-ui/lint/blob/bceee0febd2b84340d1650e338c3458e12bd356d/docs/troubleshooting.md).
New upstream coverage must be reviewed against source and existing behavior.
Fix real findings through owned variants or composition. Prune reduced legacy
suppression counts; never regenerate or increase them to absorb new findings.

## Ownership and boundaries

The executable policy lives in `tooling/eslint-config/design-system.mjs`.
The tooling package owns `@shadcn/lint`; it is not a product dependency.
Root `lint:ui` and each UI workspace's `lint` script apply the same policy,
through `tooling/quality/eslint-ui.config.mjs`, in the six workspaces that
`tooling/eslint-config/ui-workspaces.mjs` lists: `apps/admin`, `apps/donor`,
`apps/missionary`, `apps/factory-console`, `packages/ui`, and
`packages/missionary`. Backend packages, email/document renderers, generated
and vendor output retain their existing lint coverage outside this web policy.
`packages/lib` currently contains unstyled providers and authored-HTML helpers,
not first-party styled editor chrome; reevaluate scope if that changes.

Preserve exact `base-maia`, Base UI behavior, semantic CSS variables,
`@asym/ui` ownership, existing variants/sizes, and the current `cn`/CVA
implementation. The shared `packages/ui/components.json` and CSS stay shared;
do not add app-level component configuration or duplicate theme declarations.

The effective profiles are defined in the shared configuration:

| Rule                            | Consumers, compositions and editor chrome              | Explicit primitive-authoring files                                              |
| ------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------- |
| `shadcn/no-restyle`             | Error; precise placement and named component contracts | Off: author owns appearance                                                     |
| `shadcn/no-raw-colors`          | Error                                                  | Error                                                                           |
| `shadcn/no-arbitrary-values`    | Error                                                  | Error; exact existing focus, motion, and per-file structural values are allowed |
| `shadcn/no-inline-styles`       | Error                                                  | Error, except individually documented runtime implementations                   |
| `shadcn/no-unknown-classes`     | Error                                                  | Error                                                                           |
| `shadcn/require-static-classes` | Error                                                  | Off: author owns CVA and forwarding APIs                                        |

`primitiveFiles` in the policy is an explicit module list, not a directory
exemption. New files remain consumers until their API and exception fixtures
are reviewed. The default control contract permits placement without broadly
allowing dimensions, transforms, focus, hover, or press overrides. Named
structural slots permit content arrangement; title/description slots permit
typography; Skeleton delegates silhouette and Avatar delegates size.
The exact executable patterns are the authority, not a duplicated list here.

Finding messages keep upstream's built-in guidance, which lists each
component's real sizes and variants and says when a scale replacement is
exact. Core replaces that text only where upstream's advice would contradict
Core ownership:

- Raw colors: new colors belong in `packages/ui/styles/globals.css`, never
  in an app stylesheet, and states use the semantic status tokens.
- Dialog, Popover and Sheet content layout: a parent element cannot size a
  portaled popup. Long dialog content uses `DialogContent scrollable`;
  other sizing, scrolling, flex, grid or positioning goes on an element
  inside the popup. Popover and Sheet content have no `scrollable` prop.

`settings.shadcn.note` appends the fix-guide link to every finding. Keep
each message within upstream's 500-character limit.
`tests/unit/scripts/design-system-messages.test.ts` covers the wording
agents rely on.

Dialog, Popover and Sheet content expose width, min-width and max-width through
their actual popup APIs. Those dimensions are caller-owned; height, scrolling,
focus, color, shape and motion remain protected. This does not grant width
overrides on ordinary Buttons or Inputs.

For navigation that needs button presentation, use shared `ButtonLink` from
`@asym/ui/components/shadcn/button`, with the same `variant` and `size` axes.
It uses Base UI `useRender` to compose a router Link while keeping anchor
semantics, refs, modified clicks and the router's handlers. `Button` is for
actions: Base UI intentionally assigns button semantics even when its
`render` target is an anchor. Do not use it for navigation or override the
role to conceal the mismatch.

For long dialog content, use the shared `DialogContent scrollable` API. It
keeps the popup within the dynamic viewport using the existing spacing-scale
inset and provides vertical scrolling. The default remains unchanged. Consumer
height or overflow overrides remain rejected; verify keyboard access and
reachable actions at short and narrow viewports when enabling scrolling.

Icons imported directly from `lucide-react` or Core's exact icon registry keep
their SVG presentation APIs. Exclusions use import provenance, not component
names; renaming a Button to Search does not make it an icon. Token, arbitrary
value, inline-style and unknown-class rules still apply.

`PostContent` explicitly accepts rich-text and HTML presentation classes. Its
contract permits typography, the supported typography-plugin prose classes and
`max-w-none`; it does not grant palette, foreground/background, shape, effect
or unreadable-class overrides. Exact plugin classes are validated by real
Tailwind generation rather than silently accepting an unknown-contract warning.

Recognition starts with `@asym/ui/components/shadcn` and follows resolved
binding provenance to the canonical shadcn component index, including imports
through package/local barrels. There is no blanket `@asym/ui` or
`@asym/ui/*` appearance lock. Unrelated root exports such as auth components
retain applicable token, inline-style, and class checks without becoming
appearance-locked primitives by name. Preserve real deep imports, aliases,
barrels, and forwarding wrappers; do not register a CVA-produced variant
function as a class-merging helper.

Review native anchors and Next `Link` elements that consume `buttonVariants`
separately. In the vetted release, `no-restyle` does not infer Button ownership
from a variant function inside their `className`; a surrounding `cn()` override
can pass that rule even when the same override on `<Button>` is rejected.
Use the helper's existing variant/size options and keep additional classes to
placement. This is an analysis limit, not permission to override appearance.
Do not register `buttonVariants` as a merge helper to manufacture coverage: its
options-object API is different. Verify rendered controls and review their
class expressions as part of the existing complementary UI checks.

Do not exempt all of `packages/ui`: dashboards, feature compositions, public
sections, wrappers, and first-party editor chrome still consume the system.
User-authored content and non-web email/document output are different
rendering domains; retain their unrelated lint coverage.

## Permanent implementation exceptions

`tooling/eslint-config/design-system-exceptions.mjs` owns the finite runtime
and external-class tables. These are design/API boundaries, not legacy debt.
Property allowances match a property anywhere in the named file, not its
runtime value; reviewers must check new uses even when lint passes.

- Table/grid bodies allow measured width/height constraints and virtual-row
  transforms only in their named implementations. The image node view permits
  resized width; the ripple primitive permits pointer-relative top/left.
- The missionary kanban permits dnd-kit transforms/transitions. Profile preview
  files permit their measured viewport dimensions/scaling. Three named admin
  chart files permit their existing height APIs. No global width/height/
  transform allowance exists.
- Three donor OpenPolicy adapters use component-specific display, direction,
  gap, and max-width contracts because the installed library exposes `style`
  without `className`. Ordinary DOM in those files remains checked.
- The legacy Unlayer adapter permits only `width`, `opacity` and `transition`
  on its `EmailEditor` component. Installed `react-email-editor` exposes a
  `style` API without `className` or DOM prop forwarding. These properties
  size and reveal its internal editor host independently of the sibling loading
  overlay. Redundant flex/display/height inputs were removed after rendered
  verification of the installed DOM and existing adapter CSS. Native elements,
  other properties and sibling files remain checked. Reassess this contract
  when the external adapter API changes; it is not a first-party styling escape.
- `not-prose` is the typography plugin's exclusion marker from the loaded
  shared stylesheet. Named Payload wrappers use selectors loaded by
  `payloadStyles.css`; the image node view uses selectors from the editor's
  imported `tiptap.css`. Misspelled or unsourced classes remain errors. External/marker allowances
  reject variant-prefixed spellings too, so `hovr:not-prose` cannot bypass
  Tailwind validation.
- Only `apps/missionary/app/apple-icon.tsx` opts out of the six web rules as
  an ImageResponse/Satori renderer. Existing TypeScript, import, React, and
  Next checks remain in force; adjacent web files receive all six rules.
- Generated style elements remain checked. Two expression-scoped, tracked
  disables cover runtime chart theme variables and Payload CSS layer ordering.
  Additional style elements in those files still fail.
- Three chart color markers forward their existing runtime color through
  `--legend-color` and the real `bg-(--legend-color)` Tailwind utility.
  This preserves dynamic color without a global inline-color allowance.

The main policy's `structuralValues` table preserves exact existing Maia
geometry, Base UI positioning, focus rings, and transition-property lists in
named primitive files. Shared motion allowances name existing CSS variables,
including `ease-[var(--ease-out-soft)]`. The pinned-table composition permits
only its two existing one-pixel `--color-border` seam shadows; its other
appearance remains consumer-owned. These allowances do not grant an arbitrary layout category, create new tokens, or change
runtime motion. Additions require design justification and compatibility
fixtures, not broad wildcard widening.

## Iteration and completion

1. Inspect the existing shared component, variants, sizes, tokens, and relevant
   contracts. Do not recreate a primitive or mint a token to silence lint.
2. For substantive UI work, inspect raw existing findings in affected files
   before attributing all failures to the new edit.
3. Implement or adapt registry output to Core's APIs and visual language.
4. Run the smallest relevant workspace-aware lint check. Fix consumer usage
   with the [fix guide](design-system-lint-fixes.md); investigate discovery
   and analyzer failures as tooling problems.
5. After a shared component, variant, token, export, resolution, or policy
   change, expand checking to affected consumers and verify analysis health.
6. Review policy, token, contract, exception, and debt changes separately from
   ordinary usage fixes. Never relax the policy merely to obtain a green check.
7. Run scoped local checks from `docs/ci.md` and proportionate browser and accessibility checks. Check keyboard/focus, responsive overflow, light/dark states, touch targets, and
   reduced motion when relevant.

Use scoped checks during iteration. Do not run a full UI suite after every
edit, lint prose-only typos, or repeat successful expensive checks without new
edits, unresolved risk, or a required workflow gate.

## Commands

Use the wrapper-backed commands for both enforcement and finding review:

```bash
# Smallest iteration: repository-relative file or directory.
bun run lint:ui apps/donor/app/layout.tsx
bun run lint:ui packages/ui/components/public

# Workspace-local entry: typed Oxlint over apps/donor, then the UI bridge
# on paths relative to apps/donor.
bun run --cwd apps/donor lint app/layout.tsx

# Full applicable UI or one workspace.
bun run lint:ui
bun run lint:donor
bunx --no-install turbo run lint --filter=@asym/ui

# Raw, machine-readable findings including accepted legacy debt.
bun run lint:ui apps/donor --raw --format json --output-file .tmp-ui-lint.json

# After fixing accepted findings, prune the same paths you linted.
bun run lint:ui apps/donor/app/layout.tsx --prune-suppressions

# Discovery/configuration check and required broader entry points.
bun run verify:eslint
bunx --no-install vitest run tests/unit/scripts/design-system --maxWorkers=2
node scripts/verify/tests-naming-changes.mjs --run
bun run ci:preflight -- --fast
```

A UI workspace's `lint` runs typed Oxlint over that workspace and then the UI
bridge; without paths the bridge checks the full workspace, and
`bun run verify:eslint` fails when a UI workspace's `lint` leaves the bridge
out. Root `lint:ui` without paths checks all six UI workspaces. Root `lint`
runs typed Oxlint over the repository and then the residual, Query and UI
bridges, and calls no workspace `lint`; `check`, preflight, and existing CI
reach it.
For shared component/token/export/policy changes, check all relevant consumers;
scoping to the changed package alone is insufficient.

The wrapper resolves the requested paths from the caller's working directory,
selects the root or workspace targets, always with
`tooling/quality/eslint-ui.config.mjs`, then invokes native ESLint with
repository cwd so the suppression file always uses repository-relative keys. Its supported
flags preserve ESLint JSON diagnostics, locations, rule IDs, suggestions when
available, and exit status: `1` for lint failure and `2` for setup/analysis
failure. ESLint also exits `2` when a linted file has fewer findings than its
recorded debt; its message asks for `--prune-suppressions`. `--raw` uses an
empty temporary suppression file without changing accepted debt. It rejects
unsupported flags such as cache, configuration replacement, or baseline
expansion.

Plain `eslint`, editor-only results and the ESLint MCP server are not lint
evidence here. They do not apply Core's suppression file or health probes,
so they report accepted legacy debt as new errors.

`.tmp-ui-lint.json` is ignored scratch evidence, not a committed artifact.
Reports belong to the invocation that produced them; Turbo does not promise
to restore these ad hoc files from cache. Health probes run through actual
configs in a separate short-lived process before full ESLint, releasing
analysis caches between phases; `verify:eslint` also includes discovery health.

## Findings, exceptions, and legacy debt

Classify findings before adopting or fixing them: genuine violation,
legitimate primitive authoring, runtime/specialized renderer requirement,
discovery/configuration failure, analyzer limitation, or pre-existing debt.

Permanent authoring boundaries require a component/API reason and positive,
negative, and exception fixtures. Temporary debt must be explicitly scoped
to existing files and the new rule IDs, with reviewed counts and the existing
repository tracking convention. Do not invent tracking IDs. Do not suppress
new findings introduced by the integration or unrelated existing rules.

Reviewed legacy counts live in
`tooling/eslint-config/suppressions.json`, keyed by repository-relative file
and new rule ID. Native ESLint owns suppression application. The wrapper and
`verify:eslint` reject unrelated rule IDs, paths outside the six UI scopes,
and counts that are not positive safe integers. The initial
adoption inventory and actual remaining counts must be reviewed with the
local diff; the presence of this file is not completion evidence.

Adoption snapshot on 2026-09-16: **16,205 accepted findings in 391 files**.

| Rule                            | Accepted count |
| ------------------------------- | -------------: |
| `shadcn/no-restyle`             |          9,919 |
| `shadcn/no-raw-colors`          |          4,062 |
| `shadcn/no-arbitrary-values`    |          2,005 |
| `shadcn/require-static-classes` |            107 |
| `shadcn/no-unknown-classes`     |             87 |
| `shadcn/no-inline-styles`       |             25 |

The initial unprofiled inventory contained 18,793 findings. The final adoption
separates permanent authoring/runtime/discovery boundaries from remaining
legacy consumer appearance, color, scale, and analyzer debt. This integration
does not claim that existing UI styling has been fully cleaned up. The native
file is authoritative after deliberate pruning; this table records adoption.
The final prune removed 33 findings for the sanctioned easing variable and
pinned-table border seam, after adding narrow allowances and regression tests.

On 2026-09-22 the user explicitly included complete legacy UI cleanup. The
adoption snapshot above is historical migration debt, not the completion
target. The active change now requires a full raw scan with zero findings and
an empty bulk baseline, with behavioral/rendered proof for affected surfaces.
Track remaining work in `openspec/changes/integrate-design-system-lint/`;
do not mark cleanup complete merely because the bounded baseline gate passes.

Normal lint and CI must never enlarge accepted debt. After fixing recorded
debt, prune with the same paths you linted. ESLint's prune lowers counts only
for files in that run, and removes entries for files that no longer exist,
so a scoped prune never changes unvisited entries. Review raw findings in
changed code.
Per-file/per-rule counts are not identity-level guarantees: replacing an old
violation with a new one can retain the same count.

Do not hide findings by moving styling to uninspected CSS, adding opaque class
construction, broadening layout contracts, or disabling a product surface.
An owned control's dimensions, focus, hover, and press behavior are not ordinary
placement just because an analyzer categorizes them as layout.

## Existing role responsibilities

- **Implementer/builder or repair worker:** inspect the shared API, run scoped
  lint, preserve intended behavior, and expand to consumers after shared changes.
- **Test author:** use exported Core configs; cover positive, negative, and
  exception cases for all six rules, discovery, aliases/wrappers, and debt.
- **QA Foreman/reviewer:** inspect lint evidence, discovery health, scope,
  visual behavior, and changes to tokens, contracts, exceptions, and debt.
- **CI watcher:** surface the existing lint/verification failure with rule IDs,
  file locations, and setup diagnostics. Do not change design policy.
- **OpenSpec guardian:** compare durable intent, this workflow, executable
  policy, and actual acceptance evidence; active changes are not shipped proof.
- **Orchestrating agent, when present:** use these deterministic commands and
  pass the relevant evidence to the existing reviewer. Do not introduce an
  agent, MCP service, or second policy merely to run lint.

The checkout has `qa-foreman`, `ci-watcher`, `openspec-guardian`, and
`thermo-nuclear-code-quality-review` definitions. Builder, test author, repair,
and orchestration describe responsibilities; they do not imply additional
implemented agents or permission to auto-invoke explicit-only skills.

## Discovery compatibility decisions

Historical upstream [issue #6](https://github.com/shadcn-ui/lint/issues/6) affected 0.1.0:
its CSS comment stripper treats `/*` inside quoted `@source` globs as a
comment delimiter. Core's original ordering hid theme tokens from analysis.
The comment parser was repaired upstream in 0.1.2. The same shared source directives still sit at the end of
`packages/ui/styles/globals.css`, after declarations. No source pattern,
token, or style declaration changed; source directives do not affect cascade
order. The focused regression test compiles the actual PostCSS/Tailwind graph
and verifies identical output before and after the move.

`packages/missionary/styles.css` is a real shared-theme re-export consumed by
the missionary app, and is exported by the missionary package. It gives that
web-UI workspace a genuine CSS entry point without an app `components.json`
or duplicate theme. Compilation parity covers this import path too. The
five workspace themes discover the shared semantic tokens.

Current analysis boundaries and upgrade regressions require explicit review:

- Canonical package imports, renamed exports, physical forwarding wrappers,
  and same-app relative/mixed barrels are covered by the resolution suite.
  Stock 0.2.0 still loses shared ownership through a local barrel when the app has
  no `components.json`. Core's pinned Bun compatibility patch fixes that
  resolution gap by consulting the resolved definition's owning component
  index. An unrelated same-name export remains unrecognized.
- [Base UI render composition (#20)](https://github.com/shadcn-ui/lint/issues/20)
  was fixed in 0.1.1. The regression now requires caller classes to be
  attributed to the actual rendered Button and its size API. An opaque render
  target retains the trigger's protection. Prefer the rendered element's
  actual variant/API; do not broadly unlock triggers.
- Tailwind-valid custom utilities may lack an appearance category
  ([#4](https://github.com/shadcn-ui/lint/issues/4)); contracts need exact
  semantics. General CSS wildcard-export and symlink-resolution reports
  ([#9](https://github.com/shadcn-ui/lint/issues/9),
  [#15](https://github.com/shadcn-ui/lint/issues/15)) motivate testing the real
  Core graph on upgrade rather than assuming every package layout is supported.

## Discovery, limits, and upgrades

A clean exit alone is insufficient. Acceptance must prove shared component
imports resolve, actual theme tokens load, and Tailwind-backed checking rejects
an invalid variant such as `hovr:flex` on plain HTML.
`tooling/eslint-config/health.mjs` checks all six effective rule severities,
a `Button` padding violation whose message includes the real `icon-xs` size,
semantic tokens, `press-feedback`, typography `prose`, `animate-in`, and
loaded editor classes `tiptap`/`node-columns`. Missing definitions or theme
imports and grammar fallback cannot satisfy these probes. The synthetic
`lintText` inputs alone disable parser project lookup; normal source keeps
its type-aware parser configuration.

The lint subprocess preserves stderr and treats the exact upstream
`[@shadcn/lint]` operational-warning prefix as setup failure. Health errors
identify the workspace and failed capability. Do not equate `--max-warnings`
with operational-warning handling or globally patch logging.

After changing exports, theme/imports, aliases, component configuration, or
the package version, restart long-lived editor ESLint processes and perform
an uncached health/compatibility check. The wrapper rejects ESLint file
caching; selecting a workspace does not prove
an unchanged consumer was reanalyzed.

Analysis does not replace review of ordinary CSS, descendant-selector effects,
opaque spreads, imported class expressions, locally recreated components, or
accessibility. Retain token-drift's CSS coverage, shadcn configuration/registry/
diff checks, Shadscan, motion checks, and browser/a11y verification.

For a dependency upgrade, inspect the published release/exports and official
docs, compare rule categories, contract inheritance, discovery and supported
toolchain, message placeholders and built-in wording, then rerun the
compatibility/cache and message suites and review raw findings.
Pin the vetted release and review minimal lockfile changes. Reassess the Bun
compatibility patch: remove its `patchedDependencies` entry and patch file
only when the upstream release passes the same relative/mixed-barrel and
unrelated-component regressions unpatched. Otherwise rebase the narrow fix,
review its source diff, repeat a frozen install, and run the affected regressions.

Rollback removes the integration's dependency, its `patchedDependencies`
entry/patch, exported policy, lint/task wiring, debt acceptance, and matching
instruction changes together. Preserve
existing complementary guardrails. No production secrets, app startup,
registry fetch, or paid external service is required for installed linting.
