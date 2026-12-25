# Behavior oracles

**Name:** `oracles`
**Purpose:** How Core states an accepted requirement as an executable law and checks code against it with TanStack Oracles: where the files go, which commands run them, what each result establishes and how a red result is read.
**Applies when:** Writing, changing, reviewing or triaging an oracle file (`<workspace>/tests/oracles/*.oracle.ts`), its companion or its gap ledger; changing code an oracle owns; deciding whether a behavior should get an oracle.
**Do not use when:** Writing ordinary example tests, browser specs, or SQL and row-security proofs (use `docs/ai/rules/testing.md`).

## Triggers

- A file under `<workspace>/tests/oracles/`
- A change to code that an oracle's `owns` list names (`node scripts/verify/tests-naming-changes.mjs` prints the oracle file)
- A red `bun run test:oracles`, `bun run oracles:gaps` or `bun run verify:oracles`
- A request to check behavior against requirements, or to find what a test suite does not notice

## Workflow

1. Find the accepted text that decides the behavior. No accepted text, no law.
2. Read the installed method for the task (the `oracles` skill, `docs/ai/skills/oracles/SKILL.md`, routes to it), then this file where they differ.
3. Write or change the law, its independent model, its histories, driver, check and calibrations, and the companion file, together.
4. Run `bun run test:oracles <workspace>`, `bun run verify:oracles` and, on Linux, `bun run oracles:gaps <workspace>`.
5. Read any red result before changing anything (see "Reading a red result").
6. Report what the oracle establishes and what it does not.

## Checklist

- [ ] Every law cites accepted text with a quote, and states its limits
- [ ] The expected result is reasoned by a different route from the code it judges
- [ ] Every law has a calibration that the check rejects
- [ ] A few hand-made wrong versions that the accepted text forbids each fail a law
- [ ] Open gaps are closed, or listed with a class, a reason and a reference
- [ ] The companion file names each model, history source, driver and check
- [ ] No law was weakened, narrowed or deleted to get a pass

---

## What an oracle is here

An oracle is a test file that states **laws**. A law is one sentence that
starts "For every…", cites the accepted text that makes it a requirement, and
says what it does not establish. Around it are five parts:

- a **model** that computes what is owed from the requirement;
- **histories**: generated inputs with a fixed seed, plus constructed ones
  that reach each named edge on every run;
- a **driver** that calls the real code once and records what happened,
  including a crash;
- a **check** that compares that observation with what the model owes;
- **calibrations**: planted wrong answers that the check must reject.

An oracle is not a second specification. The requirement stays where it was
accepted; the law restates one clause in a form that can run, and
`bun run verify:oracles` fails when the quoted clause is no longer in that
text.

## Authority

A law may be written only for behavior that **accepted** text decides:

| Source                    | Citation in `law.authority`                                                |
| ------------------------- | -------------------------------------------------------------------------- |
| An accepted requirement   | `openspec/specs/<capability>/spec.md § <requirement heading> :: "<quote>"` |
| A bound contract section  | `openspec/contracts/<capability>.md#contract-<digest> :: "<quote>"`        |
| An accepted ADR           | `<path to the ADR> :: "<quote>"`                                           |
| A recorded owner decision | `Decision by <name> (GitHub <login>), <date>, recorded in <path>: <rule>`  |

One citation per line. A proposal under `openspec/changes/**`, a comment, a
test and what the code does today are not authority.

- **Translating an accepted requirement into a law needs no new approval.**
  The owner said so on 2026-12-04, recorded on
  [#2973](https://github.com/Asymmetric-al/core/issues/2973): "I authorize
  translating already accepted Core requirements into executable oracle laws
  without asking me to approve the same requirement again. That does not
  authorize inventing new product behavior or silently resolving genuine
  contradictions in the requirements." Do not ask again for the same
  requirement.
- **A law with no accepted citation is not built.** It is a question for the
  owner; record it as an issue.
- **Where accepted texts contradict each other, write no law.** Report both
  quotes. A law must never settle a contradiction quietly.
- **Where the text is silent on a detail,** the law is silent too: the model
  owes an allowed set (either rounding, any order), or `law.limits` names what
  is left open.

The installed explore skill begins by installing the package, and the
installed skills explain each law to a developer and ask for approval in a
later message. In Core the package is already installed and the approval above
is standing, so skip both steps; everything else in those skills applies.

## Independent expected results

The value of a check is that its expected result does not come from the code
it judges.

- The model reasons from the requirement by another route: different
  arithmetic (exact integers where the code scales floats), a different
  structure (a set where the code folds a list), or the property stated
  directly (the two amounts denote the same money) instead of the formula.
- The model imports nothing from the module under judgment, except data that
  the authority itself makes authoritative. Say so in the companion file and
  in the limits: that data is trusted, not judged.
- A model that copies the production algorithm, calls it, or was produced by
  reading the code and restating it proves only that the code equals itself.

Independence is about how the expected result is calculated. A second agent,
a second model vendor or a fresh session is neither required for it nor
enough to establish it: two agents can copy the same algorithm, and one agent
can reason from the requirement alone. When work is divided, the useful
division is that whoever writes or reviews the model starts from the cited
text, not from the implementation.

## Where the files go

```
<workspace>/vitest.oracle.config.mjs          three lines; calls the shared factory at the root
<workspace>/tests/oracles/<name>.oracle.ts    the laws
<workspace>/tests/oracles/<name>.oracle.md    the companion
<workspace>/tests/oracles/<name>.oracle.gaps.json   open gaps, when there are any
```

- The workspace is the one that owns the code. `owns` entries are relative to
  it and name a file that exists: `src/money/index.ts#parseMoneyToMinorUnits`.
- `verify:oracles` reads the oracle file as text and runs nothing. Write
  `id`, `owns` and the three `law` strings as literals, literals joined with
  `+` or `[...].join()`, or top-level `const` strings. A `let` binding is not
  read. A spread placed after any of them is refused, because it could replace
  what was checked. The same holds for a spread after `histories`,
  `calibrations` or a part (`model`, `resolve`, `reached`, `driver`, `check`),
  and for a computed key in the options or in `law`: write the key as a
  literal. A citation names its file by its plain repository path, with no
  `./` or `..`.
- The name ends in `.oracle.ts`, never `.test.ts`, so the unit suite cannot
  collect it with a random seed.
- **No comments** in the oracle file (`core/no-comments`). The sentence, the
  authority and the limits are strings; the reasoning is in the companion.
  Where the installed skills say "law block" or "a note beside each part",
  read "the companion file", and change both files in one commit. The plugin's
  `oracle/law-block` rule requires an opening comment in the file, so it is the one recommended
  rule that `tooling/eslint-config/oracles.mjs` turns off; `verify:oracles`
  checks the companion instead. Whether the ban holds in oracle files is
  question 1 of [#2995](https://github.com/Asymmetric-al/core/issues/2995).
- The companion has eight fixed headings: What this oracle owns; The contract
  at a glance; Where it is easy to get wrong; Laws; Model; Histories; Driver
  and check; Limits. Each property id appears under Laws and each named
  model, history source, driver and check under its heading;
  `verify:oracles` checks that.
- A helper module beside an oracle file (a table fake, a state model) is an
  ordinary TypeScript file there, not named `*.oracle.ts`.
- Generated histories declare `fixedSeeds`. A model, check or reach function
  reads no clock, timer or ambient randomness; the driver passes time in.

## Commands and what a result establishes

| Command                            | A pass establishes                                                                                                    | It does not establish                                                          |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `bun run test:oracles [workspace]` | Every law held on the constructed histories and the histories the repository's fixed seed draws. Required in CI.      | Anything about inputs not tried, or whether a law would notice a wrong change. |
| `bun run test:oracles --explore`   | The same for fresh seeds and ten times the histories. Weekly in CI; use it while building an oracle.                  | The same limits. A counterexample becomes a named fixed history.               |
| `bun run oracles:gaps [workspace]` | Every change the tool made to owned code was noticed by a law, or is listed as an open gap with a class and a reason. | That the listed gaps are closed. They are open, and counted on every run.      |
| `bun run verify:oracles`           | Each law's quoted clause is still in its accepted source; companions and ledgers are well formed. Required in CI.     | That a law is true or that it means what the clause means. It runs no law.     |

Other forms: `bun run verify:oracles -- --list` prints every law with its
authority, owned code and limits; `bun run verify:oracles -- --changed-since
<base>` also names each law whose cited file the change edits, or whose cited
requirement an active change modifies, so that someone reads the law again
(CI prints the same lines as notices on a pull request);
`bun run test:oracles <workspace> -- -t
'<pattern>'` passes arguments to Vitest and fails when no law ran with them; `bun run oracles:gaps <workspace> --
--only <id>` reruns single changes and is not a gate result.

A failing law prints the shrunk history and a `Replay:` or `Rerun:` line. Run
that line as printed, from the repository root. It exits 0 only when that law
ran in that file and passed. After an exploring run, use the `Replay:` line. A
`Rerun:` line does not carry the multiplier, so put
`ORACLE_RUNS_MULTIPLIER=10` before it, or it can stop before the failing
history and pass. Where `npx --no --` finds no local command, `bunx
--no-install` runs the same one; Core has not tried the line on native
Windows.

Use Core's commands, not the tool's own. `oracle-gaps` **exits 0 whenever a
run completes**: with gaps open, with a law failing on unchanged code, and
for a partial run. `bun run oracles:gaps` reads its results file instead and
fails unless the run completed, no law failed on unchanged code, every oracle
file ran with nothing skipped, every owned source was judged, and every open
gap matches a ledger entry. It also counts as open a change that only the
tool's work budget stopped (see "Open gaps").

Run the gap check on Linux: CI, WSL or a Linux checkout. Core does not run it
on native Windows. `test:oracles` and `verify:oracles` run anywhere.

An `owns` entry names a function, and the gap check also follows the functions
it calls. For a missed change in one of those the tool only prints an
"uncovered" warning. The gate counts it as an open gap like any other, so a
helper split out of owned code stays judged while it is in a file that some
`owns` entry names. The gap check changes no other file: when owned code moves
to a new file, add that file's functions to `owns`.

## Open gaps

The gap check changes owned code one small change at a time. A change no law
notices is a gap. Answer each in this order:

1. **Close it**: a constructed history that reaches the changed code, an
   observation that sees the difference, or another law the accepted text
   supports.
2. **If it shows the code is wrong**, it is a finding (next section).
3. **Otherwise list it** in `<name>.oracle.gaps.json`, starting from the
   skeletons the gate writes, with the law it sits under, a reason a reviewer
   can check, a reference and one class:

| Class                 | Meaning                                                                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `allowed-alternative` | The accepted text permits both behaviors, and nothing outside the owned code reads the difference. Cite the clause.                                                                                    |
| `tool-limitation`     | A case the tool documents as its own, such as a guard the types make constant.                                                                                                                         |
| `outside-limits`      | Only inputs outside the law's stated limits expose it, or a reader outside the owned code depends on a value the law leaves open. Name the inputs or the reader, and the test that holds the behavior. |
| `owner-question`      | Closing it needs a rule no accepted text states. Cite the issue that asks.                                                                                                                             |
| `redundant-code`      | Another check on the same path already decides it. Cite the issue that removes the code.                                                                                                               |

There is no class for "equivalent" or "not worth it". A listed gap is an open
gap that is reported. An entry whose change or outcome differs from what the
run observed, whose code is gone, or whose file no oracle owns any more,
fails the gate until someone looks. A crash, a timeout and a change that
never ran are not kills.

Neither is a change the tool stopped for doing too much work. The tool gives
each changed copy a work budget (ten times the calls of the unchanged run,
and at least 100,000) and records a copy that passes it as killed by its own
`bounded work` law. No law of yours judged that copy. The gate reads a change
killed by `bounded work` alone as an open gap with the outcome `work-budget`
and prints how many were stopped. The remedy is in the oracle: lower the
file's generated `runs` until no change is cut, and say so in the companion.
The capability oracle runs 40 histories for this reason. Constructed and
fixed histories stay.

Each change also has ten seconds to run. One that uses them without failing a
law is an open gap with the outcome `timeout`. A stalled machine can cause
that, so a full gate run runs each such change once more, alone, and judges
the second result by the same rules: the outcome must match the ledger, and
a kill closes the gap. As in the full run, a copy the tool stops for looping
or idling counts as a kill. The gate prints a line for each
change it ran again, also when it passes. A second timeout stays a timeout,
and so does a change whose own run was not sound. When more than ten changes
run out of time, the gate runs none of them again and fails on each. A change
listed as `timeout` is not run again. With `-- --only <id>` nothing is run
again: on a busy machine a timeout there says nothing about the oracle, so
rerun it when the machine is quiet, or read the CI run.

Do not shrink `owns`, lower `runs` to one, or drop a history to make a gap
disappear.

### After you edit owned code

An entry's key holds the whole statement it changes. Edit that statement, and
its entries no longer match. The gate then reports each old one as a `stale
ledger entry` and the same change as an `unlisted gap`, even when the behavior
is the same. To settle that:

1. Take the new entries from `unlisted-gaps.json`. The pull request's `gaps`
   job uploads it in the `oracle-gaps-<sha>` artifact, so no local run is
   needed: `gh run download <run id> --dir "$(mktemp -d)"`.
2. Pair each with the old entry of the same function and `operator`. When
   several share both, the `original` text and the `outcome` must match too;
   a gap that has no such entry is new. Read the
   old reason against the new code before you carry the law, class, reason and
   reference over. When the reference is a test, make the change by hand and
   see that test fail.
3. Answer a new gap in the order above.
4. Delete the old entries.

## Before you trust a green oracle

Laws that pass and a gap gate that passes do not show that the oracle is
sound. The first reviews of Core's oracles started from the accepted text and
found wrong implementations that every law accepted, with all gates green.
Each came from one of these, so check them:

- **A sample where the text says all.** One zero-decimal currency, one
  tenant, one field. When the authority is a table, give every row a case.
- **A value that never varies.** A field that is the same in every history
  (one source, one type, one status) is a field the oracle cannot see. Vary
  it independently of the result.
- **One shape of input.** The canonical spelling only, the full-width
  fraction only, amounts under a cap. Vary the shape as real callers do.
- **A ledger reason nobody re-checked.** "No row has X" must be true of every
  row. A false reason hides a reachable defect.
- **A law that says more than its text.** Ask whether a different, correct
  implementation would fail it: another accepted spelling, another error
  type, another order of an unordered list. If so, owe an allowed set or
  narrow the law to what the text decides.

The test that settles it: write, by hand, a few wrong versions of the owned
code that the accepted text forbids, taken from the text and not from the
oracle's own calibrations, and run `bun run test:oracles <workspace>` on
each. A wrong version that every law accepts is a hole in the oracle.

## Reading a red result

Before anything changes, decide which of five is wrong:

1. **The setup**: an import, or a driver that calls the code wrongly. Not a
   finding.
2. **The observation**: the driver records the wrong fact or misses one.
3. **The comparison**: the check accepts or rejects for the wrong reason. A
   calibration settles it.
4. **The model**: it encodes a rule the authority does not state, or misses
   one it does.
5. **The requirement or the code.** If the cited text decides the case, the
   code is wrong. Repair it oracle first: the law red on unchanged code, the
   smallest production change, the law green, then the original defect put
   back as a change the oracle rejects. If the text does not decide the case,
   it is an owner question and the law states it as a limit.

Say which findings are **demonstrated** (a failing law with a replayable
history) and which are **suspected**. A defect outside the task's scope is
recorded as an issue with its history, not fixed in passing.

## Changing an expectation

A law, a model or a fixed history changes only when its authority changed, or
when it was shown to misstate that authority (cases 2 to 4 above). Then the
change names the accepted text and keeps the check at least as strong. Never
weaken, narrow, skip or delete a law, a calibration or a history because your
change fails it. A law that today's code fails, in a region a later repair
will fix, is stated with that region in its limits and the issue that tracks
the repair, and the full law lands with the repair.

Lint enforces part of this: in an oracle file a disable directive has no
effect, and `.skip`, `.only`, a raw `fc.assert`, a plain unit test and an
unseeded campaign fail `bun run lint`.

## Existing tests

An oracle does not replace the tests around it. Example tests keep the named
cases their fix history earned; the real-stack and API contract suites remain
the only evidence for SQL and row security, which the gap check cannot change.
An example test may be removed only after the obligation behind it is a law
and the oracle is shown to reject the original defect.

Not every behavior should get an oracle. Skip it when no accepted text
decides the behavior, when the logic is SQL, when the code has no production
caller, or when the code cannot be driven in process. Full adoption means the
tool is part of how Core checks behavior, not that every test becomes one.

## One agent or several

Nothing here needs a second agent, a named role or a particular vendor. One
agent does steps 1 to 6 of the workflow and reports the evidence.

Where work is divided, by any orchestrator:

- give each builder one oracle and its own checkout; the per-oracle ledger
  keeps parallel work out of shared files;
- have a reader who starts from the cited requirement, not from the oracle,
  review it with the installed review skill, and evaluate that review with
  the installed evaluation skill before acting on it;
- keep one owner for the gap ledger's classifications.

A self-review is reported as a self-review. It does not stand in for an
independent review that a rule or a person asked for.

## The installed method, and where Core differs

The method ships with the package, at the pinned version:
`node_modules/@tanstack/oracles/skills/<name>/SKILL.md`, with its documents
under `node_modules/@tanstack/oracles/docs/`. The `oracles` skill routes to
them. Read the one for your task in full. Core differs in five places:

| The installed text says                                 | In Core                                                                                 |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Install with `@latest`                                  | Exact pins. An upgrade moves both packages and the skill list in one change.            |
| A large refactor to make code testable is fine          | Stay in the task's scope. A refactor the oracle needs is proposed, not done in passing. |
| The oracle is the review                                | Review classes in `docs/ai/rules/general.md` still apply to the change.                 |
| Run through the gap check and the tool's own commands   | Run through the three Core commands above; the gap check is the deeper, advisory tier.  |
| Code that `owns` reaches but does not list is a warning | It is judged like the code `owns` lists (see "Open gaps").                              |

The setup skill is not used for a first setup: installation, configuration,
lint and CI are already in place. Read it when you upgrade the pin or give
another workspace its oracle configuration. This is a preview release; check
the installed types before trusting memory of its API.

An upgrade is one change: both pins and the lockfile, the route table of the
`oracles` skill and its provenance, and a re-read of this file against the
new release. `tests/unit/docs/oracles-skill.test.ts` fails while they
disagree. The skill's `references/upstream.md` lists every step, including the
comparison of the gap check's results before and after.

## Cost

The laws of both workspaces run in a few seconds. A gap run of both takes
about three minutes on a developer machine. The cost of a gap run is changes
tried times the time of the oracle file, so keep each file to a few seconds
and lower `runs` before dropping a dimension of the histories.

Routine runs draw from one seed, and each oracle's `fixedSeeds` names that
same seed, so a routine run tries each generated campaign twice with the same
draws. New draws come only from `--explore`. Do not read a green routine run
as evidence about histories the seed does not draw.
