# Design

## Context

`.husky/pre-push` runs `scripts/git/pre-push.mjs`. It reads the pushed refs,
applies the production guard (`scripts/git/pre-push-guard.mjs`), clears
repository-local Git variables, and runs `bun run ci:preflight`, adding
`-- --full` when a ref targets `production`. `scripts/verify/ci-preflight.mjs`
runs about twenty stages in series with inherited output and prints
`==> PASS ci:preflight` at the end. The factory's publication
(`scripts/archon-factory/pack/.shared/publication.mjs`) pushes through the
same hook and accepts the push only when the output contains that line.

Required CI runs `verify:shadcn-config` in the `lint` job. The live
`verify:shadcn-diff` registry comparison runs locally. Lint and typecheck on pull requests use
`turbo --affected` against `origin/develop`. Under AL-2728 the pre-commit hook
checks staged paths with Oxlint and Oxfmt and refuses partial selections.

The owner's ruling and the factory constraint are in proposal.md.

## Goals / Non-Goals

**Goals:**

- One preflight script with two profiles, chosen by flags, so the stage list
  stays in one tested place.
- The smallest possible factory change: an environment selector on the
  publish step.
- An edit hook whose decisions (payload parsing, path filtering, command
  construction) are pure functions with unit tests.

**Non-Goals:**

- Running only the commits of the push. The fast profile looks at the whole
  branch against `origin/develop`, like CI.
- Checking the pushed commit instead of the working tree. Both profiles, as
  before, check the files on disk.

## Decisions

### Profile selection lives in the hook, stage lists in the preflight

`pre-push.mjs` decides the profile in this order: a ref targeting
`production` → `ci:preflight -- --full`; `ASYM_PRE_PUSH_PROFILE=full` →
`ci:preflight`; unset, empty or `fast` → `ci:preflight -- --fast`; any other
value → block the push with the accepted values. The production guard runs
first, unchanged, so a blocked push still launches nothing.

Alternative considered: a Git config key or a marker file. An environment
variable is what the factory's container runner already passes (`env` on
`runInIssueRepo`), and it cannot be committed by a candidate.

### The factory sets the selector; the pass lines cannot be confused

`publication.mjs` exports `FULL_PREFLIGHT_ENV = { ASYM_PRE_PUSH_PROFILE:
"full" }` and passes it on its hooked push. The qualification script, which
mirrors that push on the VM, passes the same object. The pack cannot import
from `scripts/git` (it is installed on its own), so a unit test checks that
the two modules name the same variable and value.

The full profile ends with exactly `==> PASS ci:preflight`, as today. The fast
profile ends with `==> PASS fast pre-push profile …`, which does not contain
that substring. `hookEvidence` is unchanged; a test feeds it a real fast pass
line and expects a refusal. An older candidate whose hook ignores the
selector runs the full preflight anyway, so the factory is safe across the
transition.

### Fast profile content and scoping

Order follows the full profile so the two stay comparable:

| Stage                                                                         | Command                                                                             | Scope                                                                                 |
| ----------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| runtime                                                                       | `verify:node-version`                                                               | always                                                                                |
| format                                                                        | `bun run format:check` (Oxfmt) on changed files                                     | changed files that still exist, in batches; whole repository when the diff is unknown |
| verify-phase25/27/28-spec                                                     | the scripts                                                                         | when the push changes their inputs                                                    |
| openspec-validate, verify-openspec-deltas                                     | the scripts                                                                         | when the push changes their inputs                                                    |
| lint                                                                          | `turbo run lint --affected` with the CI filters and `TURBO_SCM_BASE=origin/develop` | affected workspaces                                                                   |
| verify-data-boundary, verify-cms-public-sole-entry, verify-workspace-contract | the scripts                                                                         | when the push changes their inputs                                                    |
| verify-bun-lock-drift, verify-shadcn-config                                   | the scripts                                                                         | always (under a second each)                                                          |
| verify-shadcn-diff                                                            | the script (calls the public shadcn registry)                                       | when the push changes its inputs                                                      |
| typecheck                                                                     | `turbo run typecheck --affected` with the same filters                              | affected workspaces                                                                   |

Each candidate stage was timed alone on the Windows host while it ran at
100% CPU with other sessions' suites. Two that were expected to be cheap were
not: `skills:verify` took 183 s (it copies every skill tree to a temporary
directory and re-renders the mirrors) and `verify:eslint` took 54 s (it reads
every source file and probes six workspace configurations). Both stay in the
full profile only; the required CI `integrity` and `lint` jobs run them on
every pull request. A path filter for `skills:verify` was considered and left
out: it would add an input list that must track the sync scripts.

Changed files come from the existing `readCompilationChanges({
includeWorkingTree: true })` (branch diff against `origin/develop`, working
tree changes, untracked files), so the profile and the compilation policy use
one definition. It reads git's lists NUL-separated (`-z`): plain
`--name-only` output quotes a path with non-ASCII bytes, quotes, backslashes
or tabs, and the format stage would have dropped such a file as deleted. The
format stage passes existing files to the root check, which ignores
unsupported file types. When the reader returns `null`,
every stage runs: the format stage checks the whole repository and lint and
typecheck run for every workspace.

Not in the fast profile: `skills:verify`, `verify:eslint`, `test:unit`,
`test:acceptance`, and compilation. The full profile keeps all of them and
adds `test:acceptance` as its own stage after `test:unit`.

### Verifiers run only for changes to their inputs

The first cut ran every kept verifier on every push, about 50-60 s on the
loaded host whatever changed, and left `verify:shadcn-diff` with no routine
check (no CI job runs it). Each of these stages now runs in the fast profile
only when the push changes one of its inputs, and otherwise prints
`==> SKIP <id> (no change to its inputs; …)`. An unknown change set runs them
all.

- **Traced verifiers.** The inputs of the Phase 25, 27 and 28 projections,
  `openspec:validate`, `verify:openspec-deltas`, `verify:data-boundary`,
  `verify:cms-public-sole-entry` and `verify:workspace-contract` come from a
  trace of every path each one opened on 2026-11-18 (a Node preload that
  logged each `fs` call and child process), collapsed to the directories they
  read or list, plus their own scripts. For example, `phase24-authority`
  compares the listings of `docs/adr` and the sitestacker-parity folder, so
  both folders are inputs; `verify:data-boundary` walks `apps`, `packages`
  and `scripts` and reads `.env.example`. The lists live in `STAGE_INPUTS` in
  `ci-preflight.mjs`. Every one of these stages also runs in the required
  `integrity` or `lint` job, and a test checks that, so an input the list
  misses is still caught before merge.
- **Shared inputs** run every traced verifier: `bun.lock`, `bunfig.toml`,
  `.npmrc`, `.node-version`, any `package.json` or `package.yaml` (workspace
  manifests and script definitions), the root Oxfmt config and imported
  options, root ignore files, any EditorConfig file and the selection code itself.
- **`verify:shadcn-diff`** takes exactly what `shadcnDiffInputs(baseline)` in
  `scripts/verify/shadcn-diff.mjs` derives from the verifier and its review
  baseline: the script, `tooling/shadcn/upstream-review-baseline.json`, every
  proof, protected and reviewed component source it hashes, and what the
  upstream CLI reads through `createUpstreamSourceView` (the root manifest,
  lock and tsconfig files, and the UI package's manifest, `components.json`,
  tsconfig, `components`, `lib`, `hooks` and `styles`), which now uses the
  same exported lists, and the files the `extends` chain of
  `packages/ui/tsconfig.json` reaches through the linked `node_modules`
  (`shadcnTsconfigChain`: today `tooling/typescript-config/package.json`,
  `library-transitional.json` and `base.json`). An unreadable baseline or
  an unresolvable chain runs it. It calls the public registry for every
  component and took 889 s on the loaded host (it passed), so it does not
  take the shared inputs.
- **The root manifest and lock select `verify:shadcn-diff` by content.** The
  CLI reads the root `package.json` only for the package manager
  (`packageManager`, `devEngines`) and the workspaces, and `bun.lock` only
  for its existence; read from the installed CLI (`@shadcn/registry`'s
  package-manager and monorepo detection). Their content matters through what
  Bun installs for the CLI. So `scripts/verify/ci-preflight-shadcn.mjs`
  compares each file at the merge base with the working tree: in the
  manifest, everything except scripts, `lint-staged`, metadata, `engines`
  and dependency entries other than `shadcn`; in the lock, its top-level
  settings (overrides, patches, versions), the root `shadcn` entries, the UI
  workspace's entries, and every package in the CLI's own dependency tree as
  Bun resolves it (nested key first, then each ancestor, then hoisted). An
  unknown manifest key, an absent side or unreadable text counts as a change.
  It lives outside `shadcn-diff.mjs` because the verifier must run on its
  own without imports (a test copies it alone). Replayed over the 141 of
  develop's last 300 first-parent commits whose lock already carried
  `shadcn`, the stage is selected by 32 instead of 48: 14 of 23 lock changes
  and 6 of 30 root manifest changes still select it. Over all 300 it is 71
  instead of 97, because older locks without a `shadcn` entry cannot be
  judged.
- **An empty change list is uncertain.** The hook checks the checked-out
  tree, which may not be the pushed ref, so an empty diff runs every scoped
  stage (formatting has no file to check, and lint and typecheck keep Turbo's
  own selection).
- `verify:bun-lock-drift` and `verify:shadcn-config` stay unscoped: each took
  under a second.

Timed alone under the tracer on the loaded host (100% CPU), the scoped
verifiers took: phase 25 0.2 s, phase 28 11.1 s, `openspec:validate` 7.7 s,
`verify:openspec-deltas` 20.2 s, data-boundary 12.7 s, cms-public-sole-entry
6.6 s, workspace-contract 4.2 s. The Phase 27 renderer runs under Bun and
could not be traced with the Node preload; its inputs come from reading
`render-spec.mjs` (its packet, PRD, OpenSpec projection and
`scripts/lib/openspec-contracts.mjs`, with the contract files that module
reads, as the traced Phase 28 renderer shows) and from tracing its evidence
check.

### Stage runner output

Each stage streams its output while keeping the last 40 lines. On failure the
runner prints `==> FAIL <id> (exit N)`, `Re-run this stage alone: <command>`
and the kept lines, then stops. Script stages re-run with `bun run <script>`;
stages whose commands the profile builds (format, lint, typecheck) re-run
with `bun run ci:preflight -- --fast --only <id>`, which repeats the same
scope on any shell. The existing `==> CI preflight: <id>`
stage headers stay, because the factory reads them to name a failed stage.

### One shared edit hook, three thin configurations

`scripts/agent-hooks/after-edit.mjs <harness>` reads the payload from stdin:

- Claude Code `PostToolUse` (`Edit|Write`): `tool_input.file_path`.
- Codex `PostToolUse` (`apply_patch`, also matched by `Edit|Write`): the
  patch text in `tool_input.command`; paths come from its `*** Add File:`,
  `*** Update File:` and `*** Move to:` lines, relative to `cwd`. Headers
  follow the grammar Codex's `apply_patch` accepts (openai/codex
  `codex-rs/apply-patch/src/streaming_parser.rs`, `process_line`, read
  2026-11-18 at `a05444bb`): nothing before `*** Begin Patch` or after
  `*** End Patch` counts; after `*** Begin Patch`, `*** Add File` and
  `*** Delete File` a header is matched on the trimmed line, so it may be
  indented; inside an `*** Update File` hunk only trailing whitespace is
  removed, so an indented header there is a context line, and
  `*** Move to:` counts only before the hunk's first change line. Content
  and context lines (`+`, `-`, space) are never headers.
- Cursor `afterFileEdit`: `file_path`.

It acts only on files whose real path is inside the checkout that holds the
script itself (`HOOK_ROOT`, a real path). Both sides are compared as real
paths (the nearest existing ancestor's real path for a file not yet on
disk), so a checkout reached through a symlink or junction is handled, and a
link inside the checkout that leads elsewhere is outside. The tools get the
real paths, and the script compares the real path of its own `argv[1]` with
its module URL before running. Each harness starts the checkout's own copy (Claude Code's
project directory, the Codex repository top level, Cursor's project root), so
a session in a worktree runs that worktree's hook and tools; a file in any
other tree is skipped, even one that holds `tooling/quality/lint.mts`,
so the hook never executes another tree's Oxlint, Oxfmt or configuration.
It also skips deleted files, generated, mirrored and vendored trees from
`docs/ai/protected-paths.md`, `.next`, `.next-docs` and `.agents`, and files
Oxfmt ignores.

For one edit it starts at most two processes, from the checkout root, with
Node directly (never a `.cmd` shim, so it works on Windows):

1. Oxfmt (`node node_modules/oxfmt/bin/oxfmt`) with
   `--no-error-on-unmatched-pattern --disable-nested-config --write` over
   every handled file. The hook compares bytes before and after the run
   and names each changed file so the agent re-reads it before editing again.
2. then Oxlint, untyped, through the repository's launcher
   (`node tooling/quality/lint.mts --format json`) over the source files
   among them (JavaScript and TypeScript files at the root or under `apps/`,
   `packages/`, `tooling/`, `scripts/` or `tests/`), with the root
   configuration that pre-commit uses. A unit test pins both command lines.
   The hook runs neither typed lint nor the three ESLint bridges, which
   `bun run lint` and CI run.

Formatting first means the line numbers Oxlint reports match the file the
agent sees next.

#### No lint fix at edit time

`eslint --fix` on each edit deleted an import the agent had added one edit
before using it, and reordered or rewrote imports, so the agent's next edit
could fail to match or silently lose code (review d2.2). These were the
autofixable rules the root ESLint configuration enabled when this was
decided, read from the resolved configuration with ESLint's
`calculateConfigForFile` for `.ts`, `.tsx` and `.mjs` files under `apps/`,
`packages/` and `tooling/`:

| Rule                                             | What the fix does                             | Kind           |
| ------------------------------------------------ | --------------------------------------------- | -------------- |
| `unused-imports/no-unused-imports`               | removes an unused import                      | removes code   |
| `@typescript-eslint/no-unused-vars`              | removes an unused import                      | removes code   |
| `unused-imports/no-unused-vars`                  | marked fixable; would remove code             | removes code   |
| `import-x/order`                                 | reorders imports, adds or removes blank lines | moves code     |
| `import-x/no-duplicates`                         | merges duplicate imports                      | moves, removes |
| `@typescript-eslint/consistent-type-imports`     | rewrites imports to inline `type` imports     | rewrites code  |
| `prefer-const`                                   | `let` to `const`                              | rewrites code  |
| `no-var`                                         | `var` to `let`/`const`                        | rewrites code  |
| `@typescript-eslint/no-array-constructor`        | `new Array(a, b)` to `[a, b]`                 | rewrites code  |
| `@typescript-eslint/no-wrapper-object-types`     | `String` to `string` and similar              | rewrites code  |
| `@typescript-eslint/prefer-as-const`             | `"a" as "a"` to `"a" as const`                | rewrites code  |
| `@typescript-eslint/prefer-namespace-keyword`    | `module X {}` to `namespace X {}`             | rewrites code  |
| `@typescript-eslint/no-extra-non-null-assertion` | `a!!` to `a!`                                 | rewrites code  |
| `@typescript-eslint/no-explicit-any`             | `any` to `unknown` only with `fixToUnknown`   | rewrites code  |
| `react-hooks/exhaustive-deps`                    | edits a dependency array                      | rewrites code  |

None changes only layout, which Oxfmt already owns. Several rewrites are
harmless in finished code, but mid-task each one can break the next edit:
`prefer-const` turns `let x` into `const x` before the edit that reassigns
it. So the hook applies no lint fix, under ESLint then and under Oxlint
since AL-2728. For each file where Oxlint finds a problem, the hook reports
how many it finds, warnings included, and the first eight of them, gives the
rest as a count, and names the command that applies the safe fixes
(`bun run fix -- '<file>'`, the path in single quotes, which bash, zsh and
PowerShell all read as one literal word; a path that starts with a hyphen
is written with `./` in front so that it is not read as an option; a path
with a single quote, a typographic single quote or a control character gets
no command); a clean
file gets no line. The author applies fixes
explicitly before staging. A
test runs the hook on a file whose new import is not used yet, and checks
that the file is unchanged and the unused import is reported.

#### Time budget

Every harness kills the hook at 120 s. The hook stops at 100 s
(`HOOK_BUDGET_MS`): each tool gets only the time left, a tool is not started
with less than 5 s left, and a tool that runs out is killed. The hook then
names the files it did not format or lint, says pre-commit and CI still
check them, and exits 0. A tool that could not start (`ENOENT`, a command
line too long), overflowed its 16 MB output buffer (`ENOBUFS`) or was
killed is named the same way. Oxlint's launcher exits 1 when it has
findings and 2 when it failed, for example on a configuration it cannot
load. So on exit 2, or when the output holds no readable result list, the
hook says the files were not linted, with the first line of Oxlint's error
on exit 2, and never reports them as clean.
Measured with ESLint as the linter, on the loaded Windows host (100% CPU, about 110 node and bun
processes), lint on: one file 10.8-12.3 s, a five-file Codex patch
10.9-15.1 s; format only: about 1 s either way. The first version, one
ESLint and one Prettier process per file, took 16.9 s and 52.5 s for the same
edits.

#### Root configuration, not each workspace's

When this was decided, ESLint 10 could resolve each file's own
`eslint.config.mjs` (it looked the configuration up from the file's directory
when no `--config` was given). The workspace configurations added typed rules
(`projectService`) and cost far more: two files, one in `apps/admin` and one
in `packages/api`, took 219 s that way against 58 s with the root
configuration on the same loaded host, with no finding either way. Since
AL-2728 one root Oxlint configuration serves every workspace, and the hook
runs it untyped, as pre-commit does. A clean edit hook therefore does not mean
`bun run lint` is clean: typed rules and the three ESLint bridges are first
checked by the fast profile's lint stage and CI.

Lint stays on by default because the owner's ruling asks for format and lint
on edit; `ASYM_EDIT_HOOK=format` skips the lint step and `ASYM_EDIT_HOOK=off`
skips the hook, for slow machines.

#### What each harness shows the agent

Claude Code and Codex receive the report as `PostToolUse`
`hookSpecificOutput.additionalContext` with exit 0, which both add next to the
tool result without replacing it (Codex replaces the tool result on exit 2 or
`decision: "block"`, which would hide the patch result). Cursor's
`afterFileEdit` documents no output, so there the hook formats the file and
writes its lint report to stderr, which Cursor does not pass to the agent:
the Cursor agent meets lint problems at commit. The report names a missing
tool and the files it did not format or lint, and the hook still exits 0;
an unexpected error exits 0 quietly.

Configurations (one hook each, as documented on 2026-11-18):

- Claude Code (<https://code.claude.com/docs/en/hooks>): exec form
  `"command": "node", "args": ["${CLAUDE_PROJECT_DIR}/scripts/agent-hooks/after-edit.mjs", "claude"]`,
  matcher `Edit|Write`, timeout 120.
- Codex (<https://learn.chatgpt.com/docs/hooks>): `.codex/hooks.json`,
  `PostToolUse`, matcher `^apply_patch$`, timeout 120, command
  `node "$(git rev-parse --show-toplevel)/scripts/agent-hooks/after-edit.mjs" codex`
  as the page recommends for repository hooks. Codex runs a project hook only
  after the user trusts it with `/hooks`.
- Cursor (<https://cursor.com/docs/agent/hooks>): `.cursor/hooks.json`,
  `version: 1`, `afterFileEdit`, command
  `node scripts/agent-hooks/after-edit.mjs cursor` (project hooks run from the
  project root; the workspace must be trusted).

Alternative considered: `PostToolUse` in Cursor, which can return
`additional_context`. Re-read on 2026-11-18: the page lists `Write` among its
matcher values but does not say that agent file edits fire it or what
`tool_input` holds for them, and `afterFileEdit` is the event it names for
formatters.

### Factory candidates

The factory's role sessions load settings only from its trusted control
folder (`settingSources: ["project"]` in the installed `.archon/config.yaml`),
and Bash is denied there, so the repository's `.claude/settings.json` hook
does not run in candidate work. If a harness ever does run it in a candidate
worktree without `node_modules` or network, the hook names the missing tools
and exits 0.

## Risks / Trade-offs

- [The fast profile no longer runs unit, acceptance or build before a push]
  → Required CI runs them on every pull request.
- [`verify:shadcn-diff` has no CI job] → The fast profile runs it whenever a
  push changes one of its derived inputs, and the full profile and the
  production release always run it. It needs the network and took 889 s on
  the loaded host, so a push that selects it is slow and fails offline. The
  root manifest and lock now select it only by content (32 of 141 recent
  develop commits instead of 48). A connect timeout, reset or DNS retry
  error gets up to three attempts within the existing deadline, and a
  failure names the component and the CLI's reason in one line.
- [A traced verifier reads a path its input list misses] → The fast profile
  then skips a check it should have run; the required `integrity` or `lint`
  job still runs it on the pull request. A change to a verifier's own script
  selects it.
- [Skill mirror drift and malformed `eslint-disable` comments are no longer
  caught before a push] → Pre-commit and the edit hook do not catch them
  either; the required `integrity` and `lint` jobs do, and
  `bun run ci:preflight` runs both.
- [`turbo --affected` without a local `origin/develop`] → Turbo then treats
  every workspace as affected, which is slower but not weaker.
- [The full profile runs both unit and acceptance checks] → The unit stage
  excludes `tests/unit/acceptance/**`. The dedicated acceptance stage runs
  that suite once.
- [Codex on Windows: the shell that runs hook commands is not documented] →
  The command uses only `$(…)` inside double quotes, which POSIX shells and
  PowerShell both expand. Recorded as unverified.
- [A changed hook file in a pull request runs on the next agent edit] →
  Claude Code and Cursor run project hooks only in trusted workspaces. Codex
  records trust against the hook definition; its documentation promises a
  new review after a script change only for plugin-bundled hooks, so a
  changed `after-edit.mjs` runs without one once the definition is trusted.
  Pull-request review covers it, and the factory's scope validator protects
  `scripts/agent-hooks/**`, `.codex/hooks.json` and `.cursor/hooks.json`
  beside `.claude/**`; the factory does not load repository settings.
- [The Next.js managed-block test requires
  `next/dist/server/lib/generate-agent-files.js`, an internal module semver
  does not cover] → Intended, so a Next.js upgrade updates the five blocks; a
  release that moves or renames the module fails that docs test with a
  `TypeError` instead of a block mismatch, and the upgrade then updates the
  test.

## Migration Plan

Merge normally. Developers get the fast profile on their next push; Codex
users trust the new hook once with `/hooks`. The factory's pack carries the
selector to the VM with its next installation (`installation/install.mjs`).
Until then, a candidate based on this change, pushed by the old pack, runs
the fast profile, prints no `==> PASS ci:preflight`, and the old
`hookEvidence` refuses it as `hooks-unverified`: it fails closed, never
accepted on a fast pass. Install the updated pack before the factory
publishes such a candidate. Candidates based on older commits ignore the
selector and run the full preflight as before. Rollback: revert the
commits.
