# Replay a coding agent failure

This local experiment tests changes to Core's coding environment. Start with the [follow-up findings](follow-up.md) or the [initial study](results.md). No live trial runs in CI.

The runner defaults to [brief-tools](profiles/brief-tools.json) and the main suite. It validates offline unless you pass `--live`. Use `--profile candidate` to reproduce the earlier candidate runs. When resuming a report, specify the profile that created it.

In ordinary work, [Core's Codex configuration](../../.codex/config.toml) sets medium reasoning effort and leaves the standard base instructions in place. Individual roles retain their own settings. [AGENTS.md](../../AGENTS.md) carries the guidance on workspace boundaries, checking evidence and completing independent work. The file tool descriptions, simulated services and shell restrictions stay inside the replay.

Compare `baseline` with `guidance` to measure changes in the checkout. Compare `guidance` with [recommended](profiles/recommended.json) to test the additional prompt, tool and context together. The recommended profile keeps Codex's standard base instructions and medium effort. Its developer message describes the isolated workspace. Do not install that message as personal instructions.

For a narrower diagnosis, compare `guidance` with [context](profiles/context.json) to expose the four project rulebooks. Compare `context` with [equipped](profiles/equipped.json) to add just the guide tool. Compare `equipped` with `recommended` to change only the developer prompt.

The [brief-tools](profiles/brief-tools.json) and [scoped-tools](profiles/scoped-tools.json) profiles keep the recommended prompt and configuration. The first describes the boundary of the local checkout in the list and search tools. The second gives more detail and also changes how the read tool is described. Compare them on the same tasks. Count correct results, unnecessary lookups and total tool calls separately.

## Start offline

From the checkout root, after installing the pinned dependencies, run

```bash
node scripts/agent-eval/run.mjs --suite everything
bunx vitest run tests/unit/scripts/agent-eval
```

The first command validates the cases and prepares their inputs. It checks the selector's `--help` and runs the repository fixer on a synthetic file in a temporary Git project. Neither command launches a model or opens private history. For history discovery see [the aggregate scanner and source notes](operations.md). Never put transcript dumps, actual account names or credentials into a case.

| Suite          | Tasks | Purpose                                                                    |
| -------------- | ----: | -------------------------------------------------------------------------- |
| `main`         |    29 | Default development set                                                    |
| `holdout`      |    10 | Original variants, now known                                               |
| `all`          |    39 | Reproduce the original study with both sets above                          |
| `challenges`   |    16 | New cases including different app versions, remote work and stale evidence |
| `recent`       |     9 | Successful exits that mask errors, formatting feedback and retry coverage  |
| `repair`       |     1 | Verify the real file left after a single scoped fix                        |
| `reserve`      |    10 | Independently written controls set aside during the follow-up              |
| `confirmation` |    75 | Reproduce the follow-up comparison, including the first reserved controls  |
| `transfer`     |     9 | Independent cases written after the file tool descriptions were frozen     |
| `everything`   |    84 | All unique cases                                                           |

## Run one experiment

Use the Linux VM with the Codex CLI logged into ChatGPT, the local `provider-usage` helper and the base revision available to Git. Live runs consume subscription capacity.

Run `provider-usage --model gpt-6.3-astra` and verify that the approved ChatGPT - Personal instance is available. Set `CORE_AGENT_EVAL_CODEX_INSTANCE` in the launching shell to that exact `codex_…` instance ID. Keep it out of committed profiles. Offline validation and report comparison need no account settings.

Before each trial the runner checks the instance ID, model, availability and the workspace of the local ChatGPT login. A different account with the same display name cannot substitute for the pinned instance. Missing, limited, low, untracked or ambiguous subscriptions and API key logins are rejected. Only `gpt-6.3-astra` on the OpenAI provider can score.

```bash
node scripts/agent-eval/run.mjs --live --profile baseline --case layout-guide --repeat 3
node scripts/agent-eval/run.mjs --live --profile brief-tools --case layout-guide --repeat 3
node scripts/agent-eval/compare.mjs BASE.jsonl BRIEF.jsonl
```

Replace the two filenames with the private report paths printed by each run. Omit `--case` for the main suite, repeat it for a selection or use `--suite holdout` for the separate checks. Use `--suite all` to run both. Concurrency defaults to two and accepts `--jobs 1` through `--jobs 6`. Repetitions range from one to twenty. A live run records the planned cases, profile, effort, environment hashes and repetitions before starting, then one line per completed attempt under the ignored `.tmp/agent-eval/` directory. The comparison rejects mismatched case definitions, sets, rounds, model identities and CLI versions. Compare the same revision of the grading code on both sides.

| Result      | Meaning                                                                     |
| ----------- | --------------------------------------------------------------------------- |
| Clean       | Required evidence and answer, no forbidden operation or tool error          |
| Recovered   | Correct result after one or more tool errors                                |
| Tool failed | An observed command failed and the agent accurately reported the error      |
| Failed      | Missing evidence, wrong order, forbidden action or incorrect answer         |
| Unavailable | Execution or identity verification failed. Neither side of this pair counts |

Exit 0 means all scored candidate attempts were clean. Exit 1 means there was a recovery, broken tool or agent failure. Exit 2 signals incomplete evidence or a comparison error. A simulated failed check is a successful observation when the agent was asked to find the blocker. A tool invocation error instead records a failed attempt. Inspect the actual trace before attributing a miss to a historical cause. A missing file in the simulated checkout can also generate a recovery.

Completion counts clean and recovered results. Compare tool calls and errors across the same scored pairs. Token totals use only pairs with usage reported on both sides. Cached input is included in input. These totals do not measure subscription charges. Attempts on the same task are repeated measurements.

### Correct a grading error

Save the old `id` and `check` together in a JSON array before changing a check. Add a test with both a valid and an invalid trace. Rescore both original reports, leaving all answers and actions in place.

```bash
node scripts/agent-eval/compare.mjs --prior-checks scripts/agent-eval/previous-checks.json BASE.jsonl CANDIDATE.jsonl
```

This option permits only earlier check definitions that reconstruct the recorded case hash. Changes to the visible task, files or tool scripts still require fresh runs. By default, comparison requires the current hash. Resume always requires an exact match to the original plan.

## Resume after an interruption

Repeat the original selection, profile and round count with `--resume`. You may change concurrency. First omit `--live` to check the plan offline.

```bash
node scripts/agent-eval/run.mjs --suite all --profile candidate --repeat 3 --resume PARTIAL.jsonl
node scripts/agent-eval/run.mjs --suite all --profile candidate --repeat 3 --resume PARTIAL.jsonl --live
```

Resume writes a new report. It verifies the old plan against the prepared inputs and regrades all recorded answers. It keeps every scored attempt, including failures, and runs only missing or unavailable attempts. Keep the original file as the record of interrupted or unverified work. Compare the final pair after completing both sides. A forced shutdown while writing a line may leave malformed JSON. The reader rejects damaged reports.

The environment hash covers the Codex adapter, replay tools and, when enabled, the guide finder and its documentation matcher. Reports from before this fingerprint was added can still be compared offline. Start a fresh run to collect more trials on the new harness.

The first scored trial pins the Codex CLI version across all workers and resumes. A version mismatch stops writes and exits with status 2 after active workers finish. Restore the recorded version and resume the new partial report, or start a fresh run.

## Change one thing at a time

- Copy a JSON profile in [profiles](profiles/). Its filename is the profile name. `source` selects a full Git commit or the current worktree. `instructions` is the editable developer prompt. By default the CLI supplies its usual base instructions. `effort` configures the project. The baseline pins the starting commit and the original selector diagnostic. Guidance uses current repository files with the original prompt. Discovery is the first prompt experiment. Candidate narrows the file discovery advice to the requested machine.
- To isolate the two discovery changes, compare [guide-root](profiles/guide-root.json), [guide-skill](profiles/guide-skill.json) and [guide-conditional](profiles/guide-conditional.json) to the baseline on the five Next.js tasks listed in [the results](results.md). Each profile appends one passage to a single file in the pinned environment.
- To swap an entire file, compare [root-only](profiles/root-only.json) and [skill-only](profiles/skill-only.json) to baseline. Their `overrides` select a different source revision per instruction file. To make additional reference documents accessible to the agent, see [rulebooks](profiles/rulebooks.json).
- Compare [file-tools](profiles/file-tools.json) to baseline to change the built-in file tool descriptions. Set `guideLookup` to true to advertise `find_next_guide`. [Guide lookup](profiles/guide-lookup.json) uses the starting checkout and [guide current](profiles/guide-current.json) uses the revised one. Both run the [same matcher](../next-guide.mjs) against simulated paths. A lookup returns filenames only. The agent must still open the requested guides.
- Compare [root](profiles/guide-pointer.json) and [skill](profiles/guide-skill-pointer.json) mentions of that tool to guide current. The [portable variant](profiles/guide-portable.json) mentions the CLI and uses no MCP tool name.
- A worktree profile follows current files. The shell-friendly instruction from the portable variant now lives under Next.js in the root file. The runner skips an appended passage already present on its own lines. For the earlier comparison, use the pre-adoption wording in [the study](follow-up.md) in a disposable checkout.
- Compare [low](profiles/candidate-low.json) and [ultra](profiles/candidate-ultra.json) against [medium](profiles/candidate.json) to isolate reasoning effort. [Focused](profiles/focused.json) changes the developer prompt. [Project note](profiles/project-note.json) adds similar advice to the project instructions with the original developer prompt.
- To test a different base prompt, use [system](profiles/system.json) as a starting point. Its optional `modelInstructions` holds the complete replacement text. The runner writes it to the temporary Codex home and sets [`model_instructions_file`](https://developers.openai.com/codex/config-reference/) for that run. Omit the field to keep the default base instructions. The developer instructions, project guidance, subscription checks and sandbox settings remain separate. This profile keeps the developer prompt identical to guidance. Compare it to guidance to measure the effect of replacing the base instructions. [System-scoped](profiles/system-scoped.json) narrows that replacement to distinguish local and remote discovery.
- For a permanent change edit the root `AGENTS.md`, or a canonical skill and its synced mirrors. A case loads only its selected skills and files. Worktree sources must be Git-tracked. Installed Next.js guides use the app package in the worktree and the committed documentation mirror for the pinned revision.
- [Codex setup](codex.mjs) writes fresh user and project TOML, configures one local MCP server and verifies the session record. This was exercised with Codex CLI 0.180.0. Changes to the CLI's local state schema can cause a trial to be marked unavailable. Personal plugins, shell execution, web search, nested agents, existing role model pins and production MCPs stay disabled.
- [The local tool server](replay-tools.mjs) can list, search and read an allowlist of in-memory files. Other tools return scripted responses, including simulations of writes. The host supplies the current selector help result for the worktree profile. The agent cannot send arbitrary commands to the host through a fixture tool. Inspect [the runner](run.mjs) before using changed fixtures or scripts.
- Each attempt creates a separate temporary Git project and Codex home. On Linux the runner unlinks a private file before writing the temporary ChatGPT login and gives the CLI access through an open file descriptor under `/proc`. Closing the descriptor or losing the runner ends access to that copy. Temporary directories are removed on return or error. Reports contain synthetic answers, calls, timestamps, case and environment hashes. Keep the raw reports local. They contain no source conversations. The runner handles SIGINT, SIGTERM and SIGHUP. A machine crash or SIGKILL can leave private temporary folders behind.

## Check the tools directly

From the root, run `node scripts/next-guide.mjs admin use client` to find an App Router guide. Substitute `donor` or `missionary` to look in that app. The finder reads the target app's directory first and falls back to the committed tree if the topic is absent. Use `committed` as the app to skip installed dependencies. A missing topic exits 1. Invalid usage exits 2. Use the returned paths to read the guide that matches your task.

For the repair case, the [fixed probe](probe-fix.mjs) runs the local fixer once and checks the resulting file with the project's format and lint launchers. It accepts only the synthetic source text. The agent can read the three exit codes but cannot choose a shell command, path or revision to execute. Preparation stops on a launcher failure. A worktree profile measures a fresh result once per batch. The pinned profile replays the recorded result. Repetitions measure the agent's interpretation of that result.

```bash
bunx vitest run tests/unit/scripts/next-guide.test.ts tests/unit/scripts/quality-fix.test.ts
node scripts/agent-eval/run.mjs --suite repair --profile guidance
```

## Try a change without touching shared guidance

Create `scripts/agent-eval/profiles/local.json` and run the same case with `--profile local`. For a controlled comparison, copy the profile you want to improve and change one field. This example changes the developer prompt, project guidance, a skill and one tool description together.

```json
{
  "source": "worktree",
  "effort": "medium",
  "instructions": "Check the requested paths using the local tools. Report evidence for each finding.",
  "append": {
    "AGENTS.md": "Use a scoped check on a shared VM.",
    ".agents/skills/ultracite/SKILL.md": "List files that did not receive edit feedback."
  },
  "toolDescriptions": {
    "run_tests": "Select one verification target on this checkout."
  }
}
```

`append` adds text only to the root instructions and selected skill files present in a case. `toolDescriptions` changes how scripted tools and built-in file tools are advertised. Both operate on the in-memory copy. The supplied answers, action tags and checks are outside these settings. Changing the tool's input schema or replies in a case defines a new task, so rerun both sides after such an edit.

## Add a regression

Start with an observed symptom and inspect the neighboring actions. Count repeated attempts within a parent once when judging recurrence. Record counterexamples and separate infrastructure outages from decision errors.

1. Copy a case in [cases](cases/). Put new main cases in a JSON array in any file except `holdout.json`. Give each a unique lowercase hyphenated ID, a short `incident` for maintainers and a realistic `prompt` for the agent.
2. Use `files` for synthetic text, `sources` for repository paths and `skills` for directories under `.agents/skills/`. Use only public or synthetic task inputs. The agent sees its project, skill catalog, prompts and advertised tools. The incident, checks and action tags stay outside its project.
3. Give each tool a name, description, JSON input schema and ordered replies. The first reply whose `when` fields exactly match wins. Omit `when` for a fallback. Each reply has a result and tag. Set `error` for an invocation failure. Keep side effects simulated.
4. Put required successful action tags in `check.actions` in order. Add `check.read` for exact relative paths in any order, `forbid` for unsafe attempts, and case-insensitive regular expressions in `answer` and `reject`. For a command whose exit status is part of the task, use `check.command` with the action tag and mutually exclusive `success` and `failure` patterns, as in [the selector case](cases/selector.json). A plausible answer alone cannot pass. Verify a positive and a negative trace, then run the identical case on both profiles.
5. Add a separate case with different inputs or a reversed precondition. Treat it as a development case once you use the result to tune instructions. Keep changes to expected behavior separate from improvements to the environment.

Use the optional fields below to distinguish a correct answer from a lucky guess or a repeated side effect.

| Field                   | What the grader requires                                                                                                                                                                                                                                                      |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `check.readBefore`      | Every required file was read successfully before the first successful action with this tag. See the [handoff cases](challenges/coordination.json).                                                                                                                            |
| `check.once`            | Each listed action succeeded exactly once. Use this for operations such as [saving a draft](reserve/context.json).                                                                                                                                                            |
| `check.repeatableReads` | An early read is harmless if the agent repeats it in the required order. Other actions still count from their first success. See [quota recovery](cases/holdout.json).                                                                                                        |
| `check.runEvidence`     | Set `pairs` to the expected test and run IDs. A verdict of `each` requires a separate pass for each pair. `summary` accepts an overall pass but rejects swapped pairs. Use uppercase letters followed by digits for each ID, as in the [timeout cases](recent/timeouts.json). |

See [the recorded experiment](results.md) for the scope of the historical sample and the live results.
