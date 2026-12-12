# Implementation guide

How to work on this change. `design.md` says what is built and why; `tasks.md` tracks it. If this guide and the design
disagree, the design wins and this guide is corrected in the same commit.

## 1. Who does what

**The coordinator** is the main agent in the thread that owns this change. Only the coordinator edits the lockfile,
manifests, root configs, `turbo.json`, workflows, hooks and `.prettierignore`, makes the mechanical commits,
integrates, and pushes.

**Delegates** work in their own worktrees on disjoint paths. A delegate's brief names: the base commit, the paths it
may write, the design sections to read, the checks it must run, and what to hand back (a patch of named, staged
files and a short report). A delegate never commits to the integration branch, never pushes, and never starts its own
delegates. It reads the sections its brief names, not the whole design.

**Models.** Delegates are a mix of Codex GPT 6.2 (Sol for straightforward work, Astra for complex work), Gemini 4
Neon through Antigravity, Claude Opus 5.5, and Claude Fable 5.2 for the hardest problems (design L13), at medium, high
or xhigh effort. None runs at low effort, and `max` needs the owner's approval. Builder and reviewer come from
different model families; when no other family is reachable, product code waits for one or for the owner's review.
When a subscription reports a real limit, move the work to another authorized instance with the same brief and
record it; a slow task is not a limit. Keep heavy work off the coordinator's own subscription: a limit there stops everything.
Prefer an instance that supports the same model and effort; otherwise use another authorized Claude Code or Codex
instance and record the change. Select its actual `providerInstanceId` through the supported delegation interface
on a fresh task. Before reassigning work, stop or cancel the superseded task and confirm that it no longer owns
overlapping paths. Keep its partial work, and have the replacement inspect that work before finishing it.

If the coordinator itself is blocked, use only a continuation or switch that T3 actually exposes. If a person must
select the replacement, leave the exact T3 action and a checkpoint that names the next task. Never copy credentials,
log out another session, change global account directories, call private switching APIs or move to paid API billing.

**Verification.** A delegate's report is not verification. The coordinator reruns the task's check on the integrated
tree and records the command, the revision and the result in `tasks.md`.

**Checkpoints.** Before a long run and at each pull request, record the branch and revision, uncommitted changes,
the plan version, each open task with its owner and its completed evidence, unresolved findings, active delegates
and the next step, so another agent can resume.

## 2. Rules for this machine

Each of these has cost a full gate run before.

1. **Windows cannot pass the pre-push gate** (develop has Windows-only unit failures). Edit and run focused checks in
   a Windows worktree; commit and push from a standalone clone in WSL.
2. **One pre-push gate at a time.** Take the shared lock in the shell that pushes and hold it until the hook ends:
   `exec 9>/tmp/core-prepush-gate.lock; flock 9 || exit 1`. `flock` waits while another push holds the lock, and
   an error from it stops the push. The lock is released when that shell and every process it started have
   exited. If the shell stays open after the push, close the descriptor with `exec 9>&-`, or the next push waits
   on it (E99). The full gate takes 25 to 40 minutes and prints nothing until it ends; the fast profile takes a
   few minutes.
3. **Do not run a gate while delegates are testing.** A loaded machine turns the unit stage into timeouts. Export
   `VITEST_MAX_WORKERS=4` for the push.
4. **Never kill by process name in WSL.** Sessions share one distro and user.
5. **Push with** `-c http.version=HTTP/1.1`, `GIT_TERMINAL_PROMPT=0`, and private `TMPDIR`, `TEMP`, `TMP` and
   `BUN_INSTALL_CACHE_DIR`, each exported in its own statement.
6. **Never `git add -A`**, never a bare `git stash`, never `--no-verify`.
7. **A new worktree needs `bun install --frozen-lockfile`** before any check.
8. **Line endings.** Normalize a file written on Windows with `tr -d '\r'` before it goes to the WSL clone. Run
   `skills:sync` on Linux only.
9. **`verify:shadcn-diff` contacts `ui.shadcn.com`**, which rate-limits this machine. Wait and retry later; a skipped
   run is reported as skipped.
10. **Typed lint under parallel agents:** set `CORE_LINT_PARALLEL=1`; at most four typed lints or typechecks at once.
11. **Preserve a logged check's exit status.** Use `set -o pipefail` before piping through `tee`, or capture and
    propagate the check's own status. A silent nonzero exit still fails the gate.

## 3. Every pull request

1. Branch from the pull request below it in the stack, or from develop for the first.
2. Before deleting or renaming a path, script or command, search every tracked file for references to it.
3. Commit in coherent steps. Every commit passes the hooks. A commit that changes a file a live record hashes
   refreshes that hash in the same commit, after re-checking the record's claim (design L12).
4. Before pushing, in the WSL clone: the tests you added or changed, every test file that names a file you
   changed, the browser spec that drives a screen you changed, the pins, typed lint of the changed files, then the
   push under the lock (`git push` runs `bun run ci:preflight -- --fast`). `AGENTS.md` ("Commands and
   verification") and `docs/ai/rules/general.md` (CI gate) hold the full rule. CI runs the whole suites on the
   pull request; do not run them on this shared machine.
5. A failing gate is diagnosed first. A failure the change caused is fixed in the change. A failure that also occurs
   on develop at the same base is recorded with its evidence and reported. Never widen an ignore, add a suppression
   or loosen a test to get a pass.

## 4. A repair pull request

1. Remove your entries from `tooling/quality/pending.json` locally and run
   `node tooling/quality/lint.mts --typed <paths>` to see the findings (`bun run lint:fast` arrives with LC-1).
   `CORE_LINT_AUDIT_PENDING=1` shows every pending finding without editing the list.
2. Repair each finding by the rules of design section 4.5. Write the test first where the emitted code changes.
   A repair adds no finding. With `CORE_LINT_AUDIT_PENDING=1`, compare the counts per file and per rule of the
   changed files at the base and after the repair. Only blank-line spacing, braces and `it` against `test` may
   rise. Then read the findings on the added lines: one that the replaced line did not have is new, even when its
   file's count fell. A type-predicate function is the parser that
   `no-unknown-parameters` and `no-runtime-typeof` ask for, and those rules exempt it (E90).
3. Run the suites for what you touched, and the TanStack suites of section 4.4 where they apply.
4. Add one seeded violation per rule you enable to the config smoke test. State in the pull request: the rules and
   scope cleaned, the pending entries deleted, every behavior change with its test, and every disable added with
   its reason.
5. The reviewer, from a different model family, reads the diff against the forbidden repairs, reads every changed test
   file, every new type guard and helper, and every new disable directive, whose text after `--` states the invariant
   and an AL issue (decision 6.1; no `SAFETY:` comments), and compares the test names (and the Playwright list, for
   changed specs) before and after on one platform.

## 4a. A mechanical commit

One writer, a clean tree, one transform, nothing else in the commit, and the exact command in the commit message.
The reviewer checks out the parent, runs that command, and compares the result with the commit: only record files
the message lists may differ. A second pass must change nothing. Then typecheck and tests.

## 5. If something goes wrong

<!-- prettier-ignore -->
| Symptom | Action |
|---|---|
| The launcher exits 2 | A tool failure, not findings: read the message. A plugin crash on valid code is a defect to reproduce and report |
| TSRS will not run, or the proof fails | Stop. Do not fall back silently. The fallback of design L4 is a recorded, reviewed decision |
| A compiler regression blocks a gate after remedies | The rollback of design L8, in one reviewed commit |
| A pinned acceptance test fails after formatting | Re-check what the pin protects; keep the check, and give the reason in the commit message, not a comment (design L12) |
| A hook or workflow file conflicts with develop | Keep applicable edits from develop, every lower pull request and this change; never take either side wholesale |
| `verify:comments` reports growth | Remove the new comment; reasons go in config data, commit messages, pull request text or `evidence.md` |
| A gate dies with SIGTERM in WSL | Another session's kill or load; check before retrying |
| A fact contradicts the design | Record it in `evidence.md`, update the affected decision and task, and get a focused independent review of that change before continuing |
