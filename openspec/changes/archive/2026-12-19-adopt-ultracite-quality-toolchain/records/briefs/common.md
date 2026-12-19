# Batch A1: rules for every delegate

You are building one named tool of batch A1 of Core's quality-toolchain migration. You work alone in your own git
worktree. A coordinator integrates your work, has it reviewed by a different model, and commits it. Your report is not
verification: the coordinator reruns every check.

`SCRATCH` below means
`<coordinator-scratchpad>`.

## Read first

1. The repository's `AGENTS.md`, then `scripts/AGENTS.md`, `docs/ai/rules/general.md` and `docs/ai/rules/testing.md`.
2. In `openspec/changes/adopt-ultracite-quality-toolchain/` (it is in your worktree):
   - `implementation-guide.md`: sections 1 to 3 and "A1";
   - `design.md` (the ratified plan): only the sections your task brief names. It is long; do not read it end to end.
   - `evidence.md`: only the entries (E-numbers) your brief or those sections cite.
3. Your task brief.

If the plan and the repository disagree about a fact (a path, a count, a script name), the repository is right. Build
against what is there and report the difference. If the plan and your brief disagree, the plan wins; report that too.

## Your base

Your worktree starts at the commit your task message names (develop `d2402280c` plus the plan documents and, for
later tasks, the dependency pins). Check it with `git log --oneline -1`; if it differs, say so at the top of your
report and carry on.

The plan in `design.md` is being simplified at the owner's request. Your brief is the authority on what to build.
Where the plan asks for more machinery than your brief does, follow the brief and do not add the rest.

## What you may write

Only the files your brief lists under "You write". Create them with the Write and Edit tools. By the ruling recorded
as evidence E77, a delegate writes only its tool's **new** files and **new** tests and fixtures. Existing files, and
every manifest, root config, registry and record, are the coordinator's. Where your task needs such a file, write your
proposed content to `SCRATCH\council\a1\proposed\` (your brief names the file) and describe it under "Edits for the
coordinator"; do not create or change it in your worktree's staged patch.

## What you never touch

- `bun.lock`, any `package.json`, `turbo.json`, any root config file, `.prettierignore`, `.gitignore`.
- `.github/**`, `.husky/**`, `.claude/**`, `.cursor/**`, `.codex/**`, `.agents/**`.
- Hash-bound records: `tooling/shadscan/findings.json`, `tooling/shadcn/upstream-review-baseline.json`,
  `docs/qa/react-doctor/exceptions.json`, `docs/ai/skill-source-audit.json`, `tooling/eslint-config/suppressions.json`.
- Anything under `openspec/**`, `docs/**` or the skill mirrors.
- Product code under `apps/**` and `packages/**`.

If your tool needs one of those edits (a root script entry, a dependency, an ignore line, a record update), do not make
it. Write the exact edit in your report under "Edits for the coordinator".

## How to work

- First run `bun install --frozen-lockfile` in your worktree if `node_modules` is missing. Use Bun and the scripts in
  the root `package.json`. Do not add a dependency. Node 24 runs `.mts` files directly.
- Test first: write the failing test, see it fail for the right reason, then make it pass. Put tests where the
  neighbors of the same kind live (script tests are under `tests/unit/scripts/`). No test may reach the network.
- Follow the code style of the neighboring scripts. No `any`, no type assertion to silence the compiler, no
  `@ts-ignore`, no empty `catch`, no disabled lint rule. A tool that cannot do its job exits 2 with the reason; it
  never reports success on a setup failure.
- A tool that lists or searches all tracked files streams Git's output or sets a 64 MiB `maxBuffer`: the repository
  has about 18,000 tracked files and Node's default buffer fails.
- Windows and Linux both matter. Use `node:path` and forward-slash repo-relative paths in records; start child
  processes with `shell: false`.
- Never run `git add -A`, `git stash`, `git commit`, `git push`, `git checkout`, `git reset` or `git clean`. Do not
  start subagents. Do not start a dev server.
- Never run the whole unit suite, the whole lint or the whole typecheck: other agents share this machine. Run your own
  tests by path (`bunx vitest run <paths>`), `bunx prettier --check <your files>` and a typecheck of your own files
  only (your brief says how).
- If you are blocked, or the brief is wrong, stop and say so in the report. Do not work around it by weakening a check.

## What to hand back

1. Stage your files by name (`git add -- <path> <path>`; deletions with `git rm -- <path>`), then write the patch:
   `git diff --cached --binary > "SCRATCH\council\a1\patches\<task>.patch"` (use your task's ID in lower case).
   Do not commit.
2. Write your report to `SCRATCH\council\a1\reports\<task>.md` and repeat its summary in your final message:
   - **Files:** every path created, changed or deleted.
   - **Commands and results:** each command you ran for verification, with its exit code and the counts it printed.
     Say plainly which checks you did not run.
   - **Controls:** for each negative control in the brief, the input and the observed failure.
   - **Differences from the plan:** each place where the repository made you build something other than what the
     plan says, with the file and line that shows why.
   - **Edits for the coordinator:** exact edits outside your files.
   - **Open questions.**
