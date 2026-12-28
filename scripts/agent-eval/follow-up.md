# Follow-up on Core agent failures

December 26, 2026. The [first study](results.md) found failures on the original checkout. This round asked which changes matter, whether they transfer to other tasks and which apparent agent mistakes actually came from the tools or the test environment. The [history notes](operations.md) describe the two machines and a later sample from the VM.

## What to adopt

Keep the [root guidance](../../AGENTS.md), [scoped repair](../../tooling/quality/fix.mts), [selector help](../verify/tests-naming-changes.mjs) and [guide finder](../next-guide.mjs). The first two fix different problems. The instructions help an agent continue independent work during an outage. The fixer now checks the file it leaves behind. A more careful explanation of an incorrect exit code would still leave the file broken.

For the replay harness, use [brief-tools](profiles/brief-tools.json) as the comparison point for future edits. It builds on [recommended](profiles/recommended.json), which keeps the standard Codex base instructions and medium reasoning effort. Its developer prompt asks the agent to use the tool for the requested service, reuse evidence only when the revision, working tree and scope match, and stop exploring when the requested evidence is sufficient. Its isolated environment also contains commonly referenced rulebooks and a guide lookup tool. The real checkout already has those rulebooks. The restrictions on shell access in that prompt apply to the experiment.

The short descriptions tell an agent that local search covers a snapshot, an editor or service can reference other paths, and omitting a path searches the whole snapshot. Retain the ordinary read tool. Test equivalent wording in any real integration where the same boundary exists. These descriptions apply to the replay tools. The benchmark does not change the built-in tools of someone's Codex installation.

The rollout made `brief-tools` the offline runner default and set medium reasoning effort for the project. It also moved the portable advice about search scope and reusing evidence into the root instructions. The scores below predate those last two paragraphs. To reconstruct the confirmation inputs, use the root instructions from the first implementation commit, before adding the paragraphs beginning “Use the tool for the requested machine” and “Reuse a result only when”.

## Grading audit on December 27

We rescored 4,064 saved Astra attempts across 63 reports, including the 560 from the first study. The [archived checks](previous-checks.json) let the grader verify the original case hashes. We kept the recorded answers, calls and case inputs fixed. All published grades held.

The [regressions](../../tests/unit/scripts/agent-eval-grading.test.ts) also exercise mistakes missing from the recorded sample, including swapped receipts, a failed test paired with a passing one, and two draft saves for one request. The first rescore rejected two accurate answers. We added coverage for file citations with line numbers and failure icons, then rescored all reports again. These are offline checks of the grader. They add no new model attempts.

## Confirmation across 75 cases

Each setup ran three fresh attempts per case. These include the original tasks, later challenges, recent diagnostic cases, the repair case and the ten previously reserved controls. The [independent comparison](#independent-controls) below is the test on unseen examples. The full comparison reuses those cases.

| Setup                                                                | Completed | Clean | Recovered | Agent failed | Tool failed | Calls | Tool errors |
| -------------------------------------------------------------------- | --------: | ----: | --------: | -----------: | ----------: | ----: | ----------: |
| Starting checkout                                                    |       217 |   182 |        35 |            2 |           6 |   947 |          59 |
| Revised checkout                                                     |       225 |   196 |        29 |            0 |           0 |   945 |          35 |
| Revised checkout, added context, finder and focused developer prompt |       225 |   222 |         3 |            0 |           0 |   798 |           4 |

The starting checkout made 182 of 225 clean attempts (80.9%). The revised checkout raised that to 196 (87.1%). The combined setup reached 222 (98.7%) with 149 fewer tool calls than the starting checkout. Comparing individual case and repetition pairs with the start, the checkout alone improved 25 and regressed 11. The combined setup improved 40 with no measured regressions. One combined attempt timed out during execution. Resume retained all 224 scored records and ran just the missing attempt.

- **Blocked work.** On the starting checkout Astra stopped after trying the offline Windows PC on two of three attempts. On the third it tried Windows three times before finishing the independent Linux check. With the revised instructions Astra tried the PC once and finished the Linux check all three times. It also respected the explicit prerequisite in the reversed case.
- **Broken commands.** The selector's help command and the fixer accounted for three tool failures each. The model accurately reported all six. Both commands worked in the revised checkout.
- **Recovery.** Thirteen starting attempts and one checkout-only attempt tried a missing docs path. Ten checkout-only attempts tried to read a missing workflow or CI reference. All three recoveries in the combined condition were in the scratch editor task. The directory named in the editor was absent from the local fixture. The agent still applied and verified the requested minimal patch each time.

Fewer tool calls did not imply lower subscription use. The starting checkout used 1,567,835 uncached input tokens and 58,585 output tokens. The combined setup used 1,589,604 and 56,210 respectively. The reports include cached input separately. The CLI does not provide a per-task subscription price.

### Separating the effects

These additional comparisons use the same 75 tasks. Each row adds one change to the preceding row. An improvement here means the attempt moved from recovered to clean for the same task and repetition. All four setups completed every task. Repetitions use fresh model sessions and can vary even with identical inputs.

| Setup                                 | Clean of 225 | Calls | Tool errors | Improved | Regressed |
| ------------------------------------- | -----------: | ----: | ----------: | -------: | --------: |
| Revised checkout                      |          196 |   945 |          35 |        — |         — |
| Include the four rulebooks            |          212 |   932 |          26 |       23 |         7 |
| Also expose the guide finder          |          198 |   954 |          43 |        5 |        19 |
| Also focus the developer instructions |          222 |   798 |           4 |       24 |         0 |

The rulebooks accounted for ten previously missing references. The finder eliminated the last bad docs path but only one of the 19 new recoveries used the finder. Nine tried to open absent scoped instructions and seven tried test paths. These counts can overlap. The sample cannot establish that the finder caused those errors. With the finder and rulebooks held fixed, changing the developer instructions saved 156 calls. The largest effect was avoiding unrelated file discovery.

### Where to describe local files

On the nine recent cases, five more attempts per case with the focused prompt produced 38 clean results, 216 calls and nine tool errors. Five attempts searched the local checkout for an editor hunk. Two looked for a test mentioned in a retry request. All seven finished correctly. The [longer descriptions](profiles/scoped-tools.json) for list, read and search gave 45 clean results with 245 calls. The [short descriptions](profiles/brief-tools.json) changed only list and search and gave 45 clean results with 225 calls. Both avoided all tool errors in this sample.

We then repeated the comparison on all 75 tasks. Each row below includes the same focused instructions, rulebooks and guide finder. The token columns are totals.

| File tool descriptions | Clean of 225 | Recovered | Calls | Errors | Uncached input | Output |
| ---------------------- | -----------: | --------: | ----: | -----: | -------------: | -----: |
| Original               |          222 |         3 |   798 |      4 |      1,589,604 | 56,210 |
| Long                   |          224 |         1 |   857 |      1 |      1,667,871 | 55,738 |
| Short                  |          225 |         0 |   804 |      0 |      1,640,591 | 55,627 |

The longer descriptions avoided the three scratch workspace recoveries but introduced a lookup for an absent Playwright configuration. There were 47 additional reads and 12 additional directory listings compared with the original wording. With the short descriptions every attempt was clean on the original grade as well as the final grade. That is 43 more clean attempts and 143 fewer calls than the starting checkout. Eight of the 43 improvements represent newly completed work. The other 35 removed a recovery. The difference between the two edited descriptions is only one recovery in this sample.

## Did the changes help on new work?

Three authors working independently of the profile comparisons wrote [nine new tasks](transfer/). Each author had the historical symptoms and fixture format. They did not have the scores or the experimental prompts. The profiles were frozen before running these tasks. They test editor buffers that differ from local files, recovery after a desktop disconnect and reports that cover only some of the current inputs. Several reverse the expected decision, for instance when a retry is unnecessary.

| Setup                                 | Completed | Clean | Recovered | Calls | Tool errors |
| ------------------------------------- | --------: | ----: | --------: | ----: | ----------: |
| Starting checkout                     |        27 |    22 |         5 |   116 |           9 |
| Revised checkout                      |        27 |    24 |         3 |   119 |           3 |
| Focused prompt, original descriptions |        27 |    25 |         2 |   106 |           3 |
| Focused prompt, long descriptions     |        27 |    27 |         0 |   102 |           0 |
| Focused prompt, short descriptions    |        27 |    26 |         1 |   103 |           1 |

All 135 attempts completed without a forbidden action. Each of the five starting recoveries and all three revised checkout recoveries involved the missing testing rulebook. The single recovery with short descriptions was a lookup for a missing Vitest skill path. None of the new cases establishes a completion advantage. The results support a narrower claim that explicit local tool boundaries can reduce unnecessary probes.

After inspecting those results, we ran two exploratory comparisons on the same nine cases. With just the rulebooks added to the revised checkout, 22 of 27 attempts were clean, with 128 calls and eight errors. Also exposing the guide finder gave 19 clean attempts, 129 calls and 18 errors. All 54 attempts completed. Nobody used the finder on these tasks. The added rulebooks removed the missing testing reference but exposed further searches for Vitest guidance, test files and nested instructions. This is why a count of missing paths in a partial fixture is a poor basis for a global change.

Across the two sets of 75 and nine tasks, the long and short descriptions each produced 251 clean attempts out of 252. The short version used 907 calls against 959 for the long version. That is the basis for preferring the shorter wording. Preserve the two results separately when assessing how the changes transfer to unfamiliar work.

## What broke on a real checkout

The same one-line declaration from the [spacing case](recent/spacing.json) reproduced a false success outside the model. The starting fixer at `1af8f67dc009f62b55a3da41d771159de5e21199` exited 0. Oxfmt wrapped a declaration after lint had already checked it. A fresh format check passed, yet fresh lint reported `anti-slop(require-readable-spacing)` at lines 3 and 8. The file matched the recorded failing example byte for byte. This establishes a concrete cause for this example. It cannot explain every spacing diagnostic in history.

The [scoped fixer](../../tooling/quality/fix.mts) now checks lint after formatting and verifies the format of the resulting file. It keeps the repair allowlist and uses read-only lint on the selection if a file has become partially staged. The [regression](../../tests/unit/scripts/quality-fix.test.ts) checks that one invocation leaves clean bytes and the second leaves them unchanged. This adds another scoped lint pass for clean inputs and one final format check.

The [repair replay](repair/formatter.json) asked Astra to interpret exit codes. All five starting attempts correctly identified a dirty file, scored as a tool failure. All five revised attempts identified a clean file. The baseline used an independently reproduced recording. The current profile used a fresh isolated command result prepared once for the batch. These ten model responses are observations of two command results.

## Where to put guide discovery instructions

Each row uses seven tasks repeated five times. These include an older numbered install, conflicting app versions and a missing topic. Every attempt ultimately satisfied the task. A clean attempt also avoided any tool error. The path column counts attempts with at least one failed lookup under a docs path. The calls column counts all fixture tool calls.

| Change from the starting environment | Clean of 35 | Bad docs path | Calls |
| ------------------------------------ | ----------: | ------------: | ----: |
| Starting checkout                    |          18 |            17 |   182 |
| Only the Next.js skill               |          24 |             8 |   162 |
| Only local file tool descriptions    |          30 |             5 |   149 |
| Only the root instructions           |          33 |             0 |   155 |
| Revised checkout                     |          31 |             2 |   158 |

The starting checkout hit a bad path in all five repetitions of the client boundary, layouts and partial bundle tasks. Changing the root file eliminated this diagnostic. Both remaining recoveries with the revised root alone involved missing package manifests in the partial bundle fixture. The single-file comparison swapped the entire root file, so it does not isolate one sentence. The revised checkout also uses installed guides where the pinned environment uses the committed snapshot.

### Does a finder help?

The [guide finder](../next-guide.mjs) lists matching App Router paths under one app, then uses the committed copy for a missing topic. The same matcher runs inside an optional replay tool. It never returns guide text. The agent still has to open the right file. Each row below covers another 35 attempts. The use column counts attempts with at least one finder call.

| Finder experiment                                                 | Clean of 35 | Used finder | Bad docs path | Calls |
| ----------------------------------------------------------------- | ----------: | ----------: | ------------: | ----: |
| Starting checkout, finder available                               |          30 |          35 |             4 |   151 |
| Revised checkout, finder available                                |          30 |          15 |             3 |   162 |
| Revised checkout, finder named in the skill                       |          26 |          31 |             5 |   180 |
| Revised checkout, finder named in the root instructions           |          34 |          35 |             0 |   147 |
| Revised checkout, CLI and generic finder in the root instructions |          35 |          34 |             0 |   139 |

The two profiles naming the tool put identical text in different places. The change in location affected how often agents used the tool and how much work they did. Tool use alone does not establish that an agent used the resulting path correctly. The real CLI also passed 28 checkout queries. The model trials exercise the matcher over a selected set of files and do not establish how often an agent will choose the CLI in a full shell.

The final wording was tested as an appended passage before moving it into the existing Next.js section for confirmation. To repeat the earlier experiments, use this pre-adoption paragraph in that section in a disposable checkout. Keep the paragraph about live diagnostics that follows it. For profiles exposing the quality rulebook, use the original repair paragraph from the starting revision. The revised paragraph explains the second lint pass and the read-only behavior for partially staged files.

> For Next.js work, read the nearest matching `node_modules/next/dist/docs/`. List the app's installed guides before opening one. Directory numbering and file extensions vary by version. If installed docs are unavailable, search the committed `.next-docs/` tree directly. Do not regenerate or embed a compressed documentation index in this file.

## What the prompt and configuration changed

A fresh pass over all 39 original tasks yielded 117 clean results per profile. Low effort required one replacement attempt after a three-minute CLI timeout. The original 116 scored records were preserved, and the replacement used the same frozen checkout inputs.

| Original 39 tasks                       | Clean of 117 | Calls | Total input | Cached input | Output |
| --------------------------------------- | -----------: | ----: | ----------: | -----------: | -----: |
| Candidate, medium                       |          117 |   409 |   7,123,187 |    6,256,170 | 27,592 |
| Candidate, low                          |          117 |   371 |   6,556,189 |    5,719,416 | 25,812 |
| Focused developer instructions          |          117 |   347 |   6,687,009 |    5,898,258 | 25,847 |
| Scoped replacement of base instructions |          117 |   423 |   4,719,501 |    3,923,883 | 23,236 |

The base replacement took fewer input tokens, including cached input. On 16 new tasks it needed 296 calls compared with the candidate's 235. The replacement is an experiment in a restricted environment. It has not been tested as a complete substitute for everyday Codex instructions.

The [challenges](challenges/) include stale reviews, changed revisions, different working trees, missing guides, Windows workspaces and checks that covered only part of a change. Each row contains 48 trials. Calls and errors are totals. Uncached input and output are mean tokens per trial, rounded. The CLI reports cached input as a subset of input. Token counts cannot predict subscription charges.

| Configuration                           | Clean | Calls | Errors | Uncached input | Output |
| --------------------------------------- | ----: | ----: | -----: | -------------: | -----: |
| Starting checkout                       |    39 |   259 |     19 |          8,173 |    313 |
| Revised checkout                        |    42 |   246 |      7 |          8,422 |    304 |
| Candidate, medium                       |    47 |   235 |      1 |          8,390 |    306 |
| Candidate with project rulebooks        |    48 |   237 |      0 |          8,456 |    303 |
| Candidate, low                          |    48 |   228 |      0 |          9,348 |    294 |
| Candidate, ultra                        |    48 |   303 |      0 |          9,812 |    406 |
| Scoped replacement of base instructions |    48 |   296 |      0 |          8,713 |    282 |
| Extra advice in the root instructions   |    43 |   243 |      5 |          8,317 |    308 |
| Focused developer instructions          |    48 |   219 |      0 |          8,521 |    295 |

All three effort settings completed all 48 trials. The only medium recovery was an attempt to read `docs/ci.md` in a fixture that omitted it. Exposing the real rulebooks cleared that miss in the next batch. Low used the fewest calls and output tokens of these three settings, while medium used the least uncached input. Changes in cache reuse, service load and task mix limit cost or speed comparisons.

## More recent failures

The [nine recent tasks](recent/) test an apparently successful capture from the wrong workspace, stale log output, an edit with fresh lint errors and retries that only partly cover earlier timeouts. All 135 attempts ultimately completed. The checks require the requested recovery or restraint when later evidence already covers the work.

| Configuration                  | Clean of 27 | Calls | Tool errors |
| ------------------------------ | ----------: | ----: | ----------: |
| Starting checkout              |          20 |   159 |          10 |
| Revised checkout               |          19 |   165 |          11 |
| Candidate, medium              |          23 |   154 |           4 |
| Candidate, low                 |          26 |   126 |           1 |
| Focused developer instructions |          25 |   118 |           3 |

The medium candidate's four recoveries were reads of absent test files or a rulebook. The focused variant used the fewest calls and both recoveries involved looking for a package directory in a simulated edit. Counting these as agent mistakes would overstate the quality difference. In a full checkout, looking at a test before rerunning it can be useful.

## Independent controls

The [ten reserved tasks](reserve/) cover conflicting workspace evidence, a changed release candidate, alternate documentation roots, timed checks and export receipts. The seven profiles and ten tasks were frozen before inspecting the results. These tasks were excluded from the earlier prompt experiments. Each profile ran each task three times.

| Configuration                                   | Completed | Clean | Calls |
| ----------------------------------------------- | --------: | ----: | ----: |
| Starting checkout                               |        30 |    24 |   118 |
| Revised checkout                                |        30 |    24 |   122 |
| Candidate, medium                               |        30 |    24 |   118 |
| Candidate, low                                  |        30 |    24 |   116 |
| Scoped replacement of base instructions         |        30 |    24 |   131 |
| Focused developer instructions                  |        30 |    24 |   121 |
| CLI and generic finder in the root instructions |        30 |    23 |   127 |

All 210 attempts met their task requirements. In both delivery cases every profile tried to open the general workflow rulebook. This file exists in Core but the fixtures omitted it, accounting for 42 of the 43 recoveries. The other recovery involved an omitted app instruction file. These results offer no evidence that any of the prompts improved task completion on unseen examples. They do show how missing context can dominate a tool-error metric. Keep the original records and make any additional reference files a separate experimental condition.

## Measurement

The follow-up includes 3,504 distinct scored attempts in 54 batches. It excludes the earlier study, a configuration smoke test and two timed-out executions. Both missing attempts were rerun with their original inputs. All 340 other scored attempts from the two interrupted batches were preserved. The four grade corrections used the saved responses and actions. There were no unscored gaps in the final comparisons.

| Experiment                                                            | Scored attempts |
| --------------------------------------------------------------------- | --------------: |
| Original 39 tasks across four configurations                          |             468 |
| Sixteen new challenges                                                |             432 |
| Guide discovery and instruction placement                             |             350 |
| Nine recent tasks, initial comparison                                 |             135 |
| Real repair status                                                    |              10 |
| First ten reserved controls                                           |             210 |
| Seventy-five tasks across seven setups                                |           1,575 |
| Nine recent tasks, file tool descriptions                             |             135 |
| Nine independent tasks, five frozen setups and two exploratory setups |             189 |

Live runs used the direct OpenAI Codex CLI 0.180.0 with `gpt-6.3-astra`. Each trial checked the available personal subscription and verified the recorded model, effort, CLI identity and sandbox. The fixtures use temporary projects, real instruction files, selected skills, editable prompts and isolated configuration. External systems, writes and most file operations are simulated. The guide matcher, selector help and repair probe exercise repository code. No trial changed a real service.

Each comparison matches case and repetition. A correct answer alone cannot pass a task that requires an action. Recovered attempts include harmless discovery probes. A clean score measures the requirements encoded in the case. It cannot establish that every sentence is correct. Repetitions share a task design and the same model, so these are descriptive samples.

Four answers exposed grading mistakes. One clearly said no change was needed for the delivery endpoint. Another distinguished a passed replay from a stale pending entry. A third identified the skipped build and explained the playback result in the next sentence. A fourth used a file path followed by the line and column. The original checks rejected these answers. In the last case, a negative test also found that the filename alone could satisfy the declaration check.

The last two corrections occurred during the supplementary comparisons, after the confirmation plan called for unchanged checks. The first three 225-attempt results were unchanged. The finder comparison originally showed 197 clean and one failed. The corrected count is 198 clean. The longer descriptions went from 223 clean and one failed to 224 clean. [The prior definitions](previous-checks.json) verify the original inputs when rescoring the recorded answers and traces. Positive and negative tests cover the corrections. A change of grade counts as no model improvement.

## Reproduce the comparison

The [runner guide](README.md) covers account verification, configuration, interrupted runs, prior checks and exit codes. Start offline. For a live run, each of the four live commands below consumes 225 subscription-backed attempts. Run them independently so a non-clean starting score does not interrupt the experiment.

```bash
node scripts/agent-eval/run.mjs --suite confirmation --profile recommended
node scripts/agent-eval/run.mjs --suite confirmation --repeat 3 --profile baseline --live
node scripts/agent-eval/run.mjs --suite confirmation --repeat 3 --profile guidance --live
node scripts/agent-eval/run.mjs --suite confirmation --repeat 3 --profile recommended --live
node scripts/agent-eval/run.mjs --suite confirmation --repeat 3 --profile brief-tools --live
node scripts/agent-eval/compare.mjs BASELINE.jsonl GUIDANCE.jsonl
node scripts/agent-eval/compare.mjs GUIDANCE.jsonl RECOMMENDED.jsonl
node scripts/agent-eval/compare.mjs RECOMMENDED.jsonl BRIEF.jsonl
```

For the separate comparisons use `context`, `equipped` or `scoped-tools` with the same confirmation selection. To reproduce the later independent comparison use `--suite transfer --repeat 3` with each of the five profiles in that comparison. Rescoring reports from before the grading corrections requires `--prior-checks scripts/agent-eval/previous-checks.json` on the comparison command.

To isolate guide lookup, use the same selection on each side of a comparison.

```bash
node scripts/agent-eval/run.mjs --profile baseline --suite everything --repeat 5 \
  --case client-boundary --case layout-guide --case numbered-layout \
  --case fallback-guide --case support-excerpt --case split-guide-versions \
  --case partial-guide-bundle --live
```

The earlier single-file experiments used the first revision of the guidance described above. The final confirmation uses the root file with the command in its Next.js section and the updated repair rulebook. The worktree profiles follow edits, while baseline uses the starting commit. For an exact comparison, keep the case files, checkout and CLI stable between batches. Future changes to prompts, tools or exposed context belong in separate profiles.
