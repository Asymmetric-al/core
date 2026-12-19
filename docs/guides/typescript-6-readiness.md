# TypeScript compiler, API and configuration guide

Every compiled application and shared-package workspace pins TypeScript `7.1.2`.
Every type-check gate runs tsrs `7.1.0`, the Rust port of that release, through
[`tooling/quality/typecheck.mts`](../../tooling/quality/typecheck.mts)
(`bun run verify:typescript-toolchain` reports the current count and versions). The root retains the supported full TypeScript 6 JavaScript API
for AST scripts, typescript-eslint and the legacy editor SDK. The file name is
historical; this is the current compiler and tsconfig policy.

## Ownership and installed resolution

| Context                                     | Dependency owner                                                   | Required behavior                                                  |
| ------------------------------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| Application and shared-package typechecks   | Root pinned `tsrs`, run by `tooling/quality/typecheck.mts`         | Ports the TypeScript release every workspace pins                  |
| Next build checks and editors               | Each workspace's pinned `typescript`                               | Native TypeScript 7; all product versions agree                    |
| Type tests and the root `tsc` command       | Root `@typescript/native` alias to the pinned `typescript` package | Microsoft's compiler at the release tsrs ports, checked separately |
| AST/JSONC scripts and ESLint parser         | Root pinned full `typescript` package                              | Supported TypeScript 6 JavaScript API                              |
| Legacy Next/editor language-service plugins | Root full `node_modules/typescript/lib` SDK                        | Existing `tsserver.js` remains available                           |

Exact tested versions belong to manifests and `bun.lock`. The
[toolchain verifier](../../scripts/verify/typescript-toolchain.mjs) checks
installed identities, the root command, all workspace compiler declarations,
that tsrs ports the pinned release, that no manifest script names `tsc` or
`tsgo` (behind a wrapper or not; a compiler started under another name, such
as `tsrs` itself or a file of the `typescript` package, is not refused), that
each Next app's `typecheck` script is exactly `next typegen && node
../../tooling/quality/typecheck.mts --noEmit` and the program its
`tsconfig.json` resolves to reads the four files `next typegen` writes under
`.next/types/` (the TypeScript API resolves `extends`, `include`, `exclude`
and the default exclusion of `outDir` over stand-in files with those names),
the parser's physical API resolution and the
editor SDK. It runs inside
`verify:workspace-contract` and therefore normal preflight and CI.
[Compatibility tests](../../tests/unit/scripts/typescript-toolchain.test.ts)
exercise JSONC aliases, TSX parsing and a real native compilation that accepts a
valid contract and rejects an invalid one.

The managed-skill compatibility owner also uses that root API in
[`components-build-adapter.mjs`](../../scripts/lib/components-build-adapter.mjs)
to identify static helper imports and re-exports in TSX examples. It does not
compile product code or declare incomplete documentation snippets valid programs.
Its restoration tests cover aliases, type-only ownership, commented dynamic
imports and semicolon-free exports. Recheck this consumer when changing either
the supported API or the imported component guidance.

The [TypeScript 7 release](https://devblogs.microsoft.com/typescript/announcing-typescript-7-0/)
provides the stable native compiler. Its package does not expose the legacy
JavaScript compiler API. Current
[typescript-eslint support](https://typescript-eslint.io/users/dependency-versions/)
includes ESLint 10 and TypeScript below 6.1. Keep the API dependency supported;
do not override its peer contract or disable version warnings.

Next uses each app's native CLI for build checking. Keep its CLI integration
enabled and `typescript.ignoreBuildErrors` disabled. Plugins requiring the
legacy language-service API use the root TypeScript 6 workspace SDK; native
editor/CLI support does not prove compatibility with those plugins. The
`@typescript/typescript6` compatibility shim lacks the full editor SDK, so the
root currently owns the full supported package. Recheck this boundary when
upstream parser or editor APIs change.

## Configuration policy

The live presets under `tooling/typescript-config/` are authoritative.

- All presets and workspace `lib` overrides include `ES2023.Intl` for `Intl.StringNumericLiteral`. This opts into library declarations without changing the emit target or bringing DOM types into Node-only packages.
- Each Next app runs `next typegen` before its type check (`node ../../tooling/quality/typecheck.mts --noEmit`); the toolchain verifier fails for a workspace with a `next.config.*` file whose `typecheck` script is not exactly `next typegen && node ../../tooling/quality/typecheck.mts --noEmit`, or whose `tsconfig.json` resolves to a program that would not read `routes.d.ts`, `validator.ts`, `cache-life.d.ts` and `root-params.d.ts` under `.next/types/`: no `include` that reaches them, an `exclude` that removes one of them (written here or in a config it extends, as a relative path, a `${configDir}` path or an absolute path inside the repository), or, where no `exclude` is written, an `outDir` that holds them. An absolute path that names a folder above the repository is not judged. Keep `.next/types/**/*.ts` as it is: a declarations-only glob misses the generated route validator, and the verifier refuses it.

- Next and bundled workspaces use `moduleResolution: "bundler"`. Node-first
  emitted packages may use NodeNext when that matches their runtime and exports.
  Do not introduce removed `node10`/`node` resolution or `baseUrl`.
- Keep `paths` relative to their tsconfig. Apps, UI and missionary packages map
  `@/*` to their own directory; aliases do not replace public package exports.
- The shared base explicitly keeps `libReplacement: true` and
  `noUncheckedSideEffectImports: false`. CSS and other intentional side-effect
  imports require an audited declaration/import pass before tightening that flag.
- Declare ambient globals per project. Config, missionary, UI and email already
  include Node types. Test/config files need their appropriate Node/test types.
  Projects referencing `Bun` additionally need `@types/bun` and scoped Bun types;
  do not drop Node/React globals with a Bun-only array in a Next workspace.
- Preserve explicit `rootDir` and `outDir` wherever emit layout matters. Check
  resulting files when changing them; do not infer layout from compiler defaults.
- Keep strictness and build errors enabled. Do not blanket-ignore deprecations.
  Use import attributes (`with`) for new attribute imports, not legacy `assert`.
- Keep `stableTypeOrdering` out of normal configurations. Do not introduce native
  preview packages or `tsgo` as the stable compiler entrypoint.

Admin imports Next's static image declarations in
[`static-images.d.ts`](../../apps/admin/static-images.d.ts) so the sign-in
images have the same types before and after `next typegen`. Keep the
generated `next-env.d.ts` out of version control.

## Programs outside the workspaces

`bun run typecheck` runs each workspace's `typecheck` and the root
`typecheck:programs` task, which type-checks four programs with tsrs through
the launcher: `tsconfig.root.json` (root `*.ts` and `*.mts` configuration),
`scripts/tsconfig.json` and `tooling/tsconfig.json` (`**/*.ts` and `**/*.mts`),
and the Base UI browser fixture program
`tests/fixtures/base-ui-compliance/tsconfig.json`, whose include list is fixed.
The first three are Node programs: `types: ["node"]`, `lib` `ES2023` with
`ES2023.Intl`, no DOM, `noEmit` with `allowImportingTsExtensions`. Keep include patterns literal:
`include` has no brace expansion, and a pattern that matches nothing fails with
TS18003. The factory's Archon pack (`scripts/archon-factory/pack/**`) is
excluded because the factory reviews that release separately. Any selected
workspace typecheck depends on the root task. When the affected filter
selects no workspace, the unit matrix still compiles all four programs on
same-repository pull requests. A new `.tsx` or `.cts` file in these scopes
needs an include pattern. The
[program tests](../../tests/unit/scripts/typescript-programs.test.ts) fail until
it is compiled.

Typed lint checks the root configuration files against `tsconfig.root.json`
too. The root `tsconfig.json` is a solution file: it lists no files, sets no
compiler option and refers to `tsconfig.root.json`. TSRS, editors, Playwright
and Vite follow that reference for root files only, so Vitest transforms a
root file that a test imports with the options of `tsconfig.root.json`; every other file keeps
its nearest `tsconfig.json`, and Bun, which does not follow references, sees an
empty config. One named limit (AL-3309) remains:
`typescript/no-unsafe-type-assertion` is off in `playwright.auth-mail.config.ts`,
`playwright.guest-giving.config.ts` and `playwright.public-release.config.ts`.
Playwright 1.64.1 declares `webServer.env` with string values, but its runner
unsets an inherited variable for a key set to `undefined`, and these three
configs clear inherited variables that way. Every other typed rule applies to
them. The limit ends when Playwright types `env` values as `string | undefined`.

Central tests under `tests/` have lint-context programs instead: a
directory-rooted `tsconfig.json` per alias owner (Admin, Donor, Missionary, the
UI package, CMS and the Donor acceptance directory `issue-2364`) and the
fallback `tests/tsconfig.json`, so typed lint sees them with strict options and
the aliases of the code they test. The fallback, app and UI test programs also
include `ES2023.Array` and `ES2024.Promise`. These declare `findLast`, `toSorted`
and `Promise.withResolvers` for tests running on Node 24. Product targets and
library declarations stay unchanged. Compiling the central tests as a gate is
the follow-up #2732.
[Typed controls](../../tests/unit/scripts/typescript-lint-programs.test.ts)
prove each one runs strict with working aliases. The
[program inventory](../../tooling/quality/program-inventory.json)
classes every tracked TypeScript file by actual program membership. A file
outside `tests/` that no program of `bun run typecheck` compiles must carry
the kind of the no-program rule (`noProgramRules`) that names why; a central
test under `tests/` needs none. The factory pack's rule
outranks lint context: central tests import some of its scripts, but lint
ignores the pack, so those files are classed in no program.
`bun run verify:typescript-programs` (`--policy`, in the required `integrity`
job and both preflight profiles) fails unless every file has the class and
kind of the scope that describes it, every scope describes a file, and every
file outside `tests/` is compiled or has a kind. Only a workspace whose
`typecheck` script is exactly the launcher form (with `next typegen && ` in
front for a Next app) and the configs of `typecheck:programs` count as
type-check programs, and none may set `noCheck`. It compares one kind of
count: the files of each scope outside `tests/` that is not compiled, so a
new file that no compiler reads needs a reviewed record change. The other
counts are a dated record: `node scripts/verify/typescript-programs.mts --write`
refreshes the whole record and `--check`, which no gate runs, compares it
with the tree. Two limits remain. A new no-program rule, which classes a
whole folder as uncompiled, is caught by review of the gate script, not by a
test. A declaration file counts as compiled, although `skipLibCheck` skips
its body; pull request #3321 adds a test that compiles the six hand-written
declaration files, and a new one is not covered.

## Tests and aliases

`vitest.config.mts` loads its ESM helpers directly. Per-importer aliases follow
each workspace's tsconfig, while workspace imports stay anchored to this checkout.
The two old `.ts` helper entrypoints only preserve imports used by frozen
historical donor-development source probes; active configuration uses `.mts`.
Node 24 can import the active configuration without bundling or module-type
warnings. Its include list and test scope are unchanged.

Playwright remains configured separately. Scope test globals to their projects;
Vitest's runtime transformation does not replace product compiler checking.
The Base UI browser fixture program is type-checked in `typecheck:programs`,
and again through the launcher before its Playwright run.

## Change verification

To roll back the 19 December upgrade, restore the previous cohort together: `typescript@7.1.0-beta` in the workspace pins and the root native alias, `tsrs` `7.1.0-beta.tsrs7`, Oxlint `1.96.0`, the lockfile and `nativeVersion` in `scripts/verify/typescript-toolchain.mjs`. Keep the launcher, the type-check scripts, that upgrade's code repairs and lint adaptation, the Admin type annotations, explicit `lib` entries, route generation and compiler-family tests. The TSRS version test reads the root pin, so no test changes. Reinstall with `bun install --frozen-lockfile`, then run the verifier, typecheck the affected workspaces and lint. Do not roll back the classic API.

For a new app, extend the existing Next preset, retain `@/*` paths and generated
Next type includes, declare the same native compiler, and run the app typecheck
and build. For a new package, choose the existing library preset deliberately,
keep public exports explicit, and validate emitted layout if it builds output.

After shared preset/compiler changes run:

```bash
bun run verify:typescript-toolchain
bun run verify:workspace-contract
bun run verify:cms-public-sole-entry
node scripts/verify/tests-naming-changes.mjs --run
bun run ci:preflight -- --fast
```

Run each changed test, affected workspace builds and the scoped local checks in `docs/ai/rules/general.md` (CI gate). The optional `tsconfig:future-audit` script
is an inventory aid and does not establish release qualification.

Official references: [Next TypeScript configuration](https://nextjs.org/docs/app/api-reference/config/typescript),
[TSConfig reference](https://www.typescriptlang.org/tsconfig),
[Bun TypeScript guidance](https://bun.com/docs/typescript-6).
