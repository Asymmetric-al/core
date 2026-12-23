# Contributing

Core is public to read. New issues and pull requests are restricted to collaborators with repository access.

## Ground rules

- Be kind and constructive.
- Keep PRs focused. Small PRs review faster.
- Add tests when you change behavior.
- Keep security issues private. Please do not open a public issue for security reports. Contact the maintainers instead.

## Choose your contribution path

- **Internal team developers:** clone `Asymmetric-al/core`, keep `origin/develop`
  current, create a feature branch, and push that branch to the canonical repo.
- **Public readers:** may fork the repository for their own use. Only Core
  collaborators can open issues or pull requests here.

Normal pull requests target `develop`. GitHub access grants work permissions;
commit metadata does not. CODEOWNERS routes reviews but does not grant access.

## Development workflow (short)

The optional [Samson Codex Cloud workflow](docs/guides/development/samson-codex-cloud.md)
uses native role-only assignments, independent acceptance, two reviews and
adjudication when needed before human-authorized merge into `develop`.
Prepare its dependencies and personal native instructions with
`node scripts/factory/setup-cloud.mjs`; use `--verify-only` to detect drift
without repairing it. Setup does not start an issue trial.

- **Base branch:** branch from and open normal pull requests to `develop`.
  `production` is updated only through the intentional release workflow, and
  the canonical repository has no `main` branch; do not create or target one.
- **Package manager:** `bun` pinned via `package.json#packageManager` and `.bun-version` (currently `bun@1.5.0`). After moving an existing checkout to a new Bun, delete `node_modules/.vite`, `node_modules/.vite-temp` and `node_modules/.vitest-cache` (or reinstall into an empty `node_modules`): Bun 1.5 renames the store's peer-variant folders, and Vitest's old caches still point at the 1.4 ones ("Vitest failed to find the runner"). `bun run setup` and `scripts/setup/*` call `bun run verify:bun-version` so a mismatched local Bun fails fast with upgrade instructions. Apps still run on Node.js via Next.js; Bun is the package manager and script runner, not a replacement Node runtime. Do not set `bunVersion` in app `vercel.json` files.
- In each checkout, verify `bun --version` and `node --version`, then
  `bun run verify:runtime`. Run
  `bun install --frozen-lockfile`, `bun run verify:workspace-contract` and
  `node scripts/agent-hooks/verify-checkout.mjs` to check the local Git hooks.
- **TypeScript:** every type-check gate (the workspaces, the root programs and
  registered test programs) runs tsrs, the Rust port of the pinned TypeScript 7,
  through `tooling/quality/typecheck.mts`; Next builds and editors use each
  workspace's TypeScript 7. The root TypeScript 6 package intentionally
  supplies the JavaScript API for ESLint/AST tooling and the legacy editor SDK.
  See the [compiler ownership guide](docs/guides/typescript-6-readiness.md)
  before changing compiler dependencies or editor settings.
- **Unit coverage:** `bun run test:unit` uses the exact-version supported Vitest V8
  provider. Reports measure imported source under configured filters; zero or
  stale totals are not coverage. Keep ESM configuration in `vitest.config.mts`
  and preserve importer-aware aliases, isolation and fixture behavior. See the
  [tooling qualification record](docs/maintenance/modernization/development-tools.md).
- **Lint and formatting:** From the root, use `bun run lint:fast -- <paths>`
  for untyped Oxlint feedback and `bun run format:check <paths>` for Oxfmt.
  `bun run lint` runs typed Oxlint, then all three ESLint bridges in parallel.
  Use `bun run lint:residual` to check Turbo environment declarations after
  changing a Next.js build configuration. See the
  [quality rulebook](docs/ai/rules/code-quality.md) for Core's Ultracite
  policy, editor setup and fixes that need manual review.
- **UI lint:** use `bun run lint:ui <repo-relative-path>` during iteration.
  Follow the [canonical workflow](docs/ai/skills/moai-library-shadcn/references/design-system-lint.md)
  for raw findings, shared-consumer checks, exceptions, and legacy debt.
- **UI audit:** `bun run shadscan:audit` runs the locked scanner across the
  workspace and writes an advisory report. Its scores never block a commit,
  push or required check; CI publishes them on each pull request for review.
  See the [Shadscan guide](docs/guides/development/shadscan.md).
- **React diagnostics:** `bun run react-doctor:audit` is an advisory, on-demand
  report: the pinned, all-applicable-rule local profile across eight targets,
  with findings triaged by review and no acceptance target. After React edits,
  add `-- --changed-since=origin/develop` to list your own findings, fix
  confirmed defects with tests, and report the rest. Use
  `bun run test:react-cleanup` for isolated component keyboard/axe checks and
  disclose its synthetic/provider limits. See the
  [React Doctor guide](docs/guides/development/react-doctor.md).
- **Setup (macOS/Linux):** `bun run setup` (creates/validates `.env.local`, installs deps, runs verification).
- **Mission Control in Cursor Cloud:** `bun run setup:mission-control:cloud && bun run dev:mission-control` (writes gitignored dev placeholders only).
- **Access:** organization members developing Core need Write or higher access;
  see `docs/ops/github-access.md`. No Git identity registration is required.
- **GitHub operations:** internal Windows developers may use their authenticated
  Windows `gh` for normal issue, pull-request, review, check, and Actions work;
  see `docs/guides/development/contributing.md`.
- **Local checks before a pull request:** sized by the change, never a whole
  suite. All six: the tests you added or changed; every test file that names a
  file you changed (`node scripts/verify/tests-naming-changes.mjs --run`, then
  each file it prints as "not run here" with that file's own runner); the
  browser spec that drives a screen you changed; the tests that pin a name
  you changed, the replay and your own real-stack suites for a migration,
  and the fast profile that Git runs automatically on push. Most pull requests
  run only the fast checks, and the merge queue runs the whole unit and
  acceptance suites once before the change lands
  ([where the long tests run](docs/ci.md#where-the-long-tests-run)).
  A pull request is ready when the required checks are green on its exact head
  (`docs/ai/rules/general.md`, CI gate, has the rule; `docs/ci.md` has the
  searches).
- **Full profile:** `bun run ci:preflight` mirrors CI's blocking stages
  (conditional development compilation; exact stages and focused debugging
  commands are documented in `docs/ci.md`). A push to `production` and the
  Samson workflow's publish step run it; it is not required before a pull request.
- **Push gate:** `git push` runs the fast profile
  (`bun run ci:preflight -- --fast`). It checks changed files and affected
  workspaces, including full lint for shared configuration changes, and runs
  the verifiers whose inputs changed. Do not run it twice. The unit,
  acceptance and build stages are required CI's.
- **Agent edit hook:** Claude Code, Codex and Cursor register
  `scripts/agent-hooks/after-edit.mjs` for formatting and untyped JS/TS
  lint feedback on eligible edits. It applies no lint fixes. Codex runs it
  after you trust it once with `/hooks`. Set `ASYM_EDIT_HOOK=format` to skip
  its lint step on a slow machine, or `off` to skip it. After shell writes
  or missing feedback, run the explicit lint and format checks above and
  verify the expected paths were checked. Use `bun run fix -- <paths>`
  only for audited mechanical repairs. Review changes and run
  `bun run typecheck` and affected tests before staging.
- **Font asset changes:** run `bun run verify:fonts:offline` in Linux/WSL with
  Playwright Chromium installed. See [shared font maintenance](packages/ui/fonts/README.md)
  for the exact asset, license, subset and preload contract.
- **Eve build boundary:** web builds and hosted admin previews emit unqualified
  Eve artifacts without sandbox provisioning. Production services retain full
  prewarming; use `bun run --cwd packages/eve-runtime build:full` in the approved
  target environment for full qualification. Follow the
  [build runbook](docs/guides/development/build-runbook.md#eve-artifacts-and-qualification)
  and keep Release Off until the separate launch requirements are met.
- **OSS Scanner:** maintain the credential-free build and offline helpers using
  the [scanner runbook](.oss-scanner/README.md); keep demo, mocked-provider and
  local database evidence separate and triage findings privately.
- **Production E2E:** `bun run test:e2e:production-gate` is the bounded
  release gate required for `production`. For a screen change, run the spec that drives it by path as described in `docs/ci.md`.

## Code review and ownership

- **Default code owners:** `@II-ricky-bobby-II` and `@cobmojo`
- **Owner mapping file:** `/.github/CODEOWNERS` (the only CODEOWNERS file)
- **Review/gate policy:** `docs/guides/development/code-review-and-ownership.md`

## License for contributions

By contributing, you agree that we will release your contributions under the same license as this project: AGPL-3.0-only.

## Development-phase build policy

Routine `develop` PRs retain formatting, integrity, lint, type checking, unit tests, migration and smoke feedback. Dependency/build-configuration changes compile affected apps; ordinary source/docs changes may merge without a full release build. The one exception is the non-required `instant-nav` job, which builds donor once for the `instant()` navigation guards when a PR can affect them, and Mission Control once for the staff idle limit spec when a PR can affect Mission Control, an app's proxy or the shared session code. Merges into `develop` do not automatically deploy. Request `qa:smoke` for a ready preview; GitHub builds and uploads prebuilt output. The QA operator runs `bun run ci:preflight -- --full` on a dedicated QA machine for release qualification. Production releases and production-targeting pushes always require full preflight. A push to `production` starts the Release workflow, which migrates the database and stages, checks and promotes the apps; Vercel's Git integration deploys nothing. A migration must be safe for the application release already running (expand first, contract in a later release). See [CI reference](docs/ci.md) and [the release job runbook](docs/ops/release-job.md).

Imported PDF updates follow the [source and artifact refresh workflow](docs/maintenance/modernization/pdf-packages.md). `bun run verify:pdf-package-provenance` checks the frozen archives and extracted files offline and runs in normal preflight.
