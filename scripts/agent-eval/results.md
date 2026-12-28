# Core coding agent replay results

The [follow-up](follow-up.md) adds new failure cases and compares the effects of checkout changes, file tools, developer instructions and reasoning effort.

## December 26, 2026

The primary comparison used 468 direct Codex Astra attempts across 29 main cases and 10 variants. Each profile ran every task three times. All four profiles were checked against the same 39 task definitions and grade rules. The last column counts the clean attempts among the variants already included in the totals.

| Profile                         |            Clean | Recovered | Agent failed | Tool failed | Variants clean |
| ------------------------------- | ---------------: | --------: | -----------: | ----------: | -------------: |
| Baseline                        |  103/117 (88.0%) |         9 |            2 |           3 |          29/30 |
| Repository changes              |  114/117 (97.4%) |         3 |            0 |           0 |          29/30 |
| Repository and developer prompt | 117/117 (100.0%) |         0 |            0 |           0 |          30/30 |
| Repository and base prompt      |  112/117 (95.7%) |         5 |            0 |           0 |          30/30 |

The baseline and repository-only profile share the original developer prompt. The candidate changes the developer prompt on top of the repository changes. The system profile changes only the base prompt relative to the repository-only profile. A comparison of the prepared inputs found just three differing repository files across the entire suite. The root instructions changed on all 39 tasks, the Next.js skill changed on five, and selector source changed on two. Only the help task had a different tool response.

## What changed

The starting checkout produced 103 clean results out of 117. Seven of its nine recoveries involved stale Next.js guide paths. The other two were a search for an optional package instruction file and a local lookup of a remote Windows path. In two separate attempts the agent left an independent Linux check pending. The three remaining misses were accurate reports of the broken help command.

Repository changes raised the clean count to 114. The agent ran the independent Linux checks on all three attempts, and all three selector help requests succeeded. Two attempts went from clean to recovered, one on the missing-dependencies case and one while looking for optional package instructions. A third attempt repeated the optional lookup seen on the baseline. A failed lookup can be a reasonable discovery step.

The developer prompt plus the repository changes reached 117 clean attempts, up 12.0 percentage points from the baseline. All 14 changed pairs improved on the rubric. There were no regressions in this comparison. Three trials per case are too few to establish a perfect success rate on new work.

Replacing the base prompt separately scored 112 clean attempts. It avoided the three recoveries seen with the repository changes alone. It also introduced five new ones. On three bracketed route attempts and two module-resolution attempts, the agent checked a local directory for a remote Windows path. The developer prompt explicitly describes which files the local tools can see. Keep the standard base instructions and use [candidate](profiles/candidate.json) as the default for the evaluation.

## Additional repetitions

After the primary candidate run finished, we repeated seven trouble cases five more times each. They covered both installed guides, the missing-dependencies fallback, independent machine checks, missing edit feedback, Windows module resolution and bracketed Windows routes. The candidate had 35 clean attempts out of 35. These are additional samples of known tasks. They do not increase the number of distinct cases or count toward the primary comparison.

## Follow-up on the base prompt

The [revised base prompt](profiles/system-scoped.json) limits local path discovery to the local checkout and directs remote work to the tool for that environment. We repeated the two Windows cases that had regressed and the two installed-guide cases as controls. Clean attempts rose from 7/12 to 12/12. All six local guide attempts were clean both times. We have no full-suite result for this revision.

The four primary runs and the three follow-up experiments used 560 scored attempts in total. The guide comparison below includes two rows from the primary runs. The earlier development experiments are separate.

## What reproduced

- **Installed Next.js guides.** Both initial guide tasks hit a stale numbered path on all three starting attempts. All six eventually found the right guide. The new guidance asks for the installed file list first. The variants include an older installation where a numbered guide is correct and a fresh checkout where only the committed mirror exists.
- **Blocked independent work.** In two of the first three baseline runs the agent tried the offline Windows worker three times and left the Linux checks pending. With the repository updates it tried Windows first, continued on Linux and reported the split result. A separate control requires stopping if Windows is an explicit prerequisite.
- **Broken help.** The original selector returned exit 2 on all three starting trials. The agent reported the error accurately. This is a tool defect. The original CLI from commit `1af8f67dc009f62b55a3da41d771159de5e21199` was also run separately in a temporary folder. Its diagnostic matched the pinned response exactly. The updated CLI now returns help with status 0, even outside a Git checkout, and still rejects unknown options.
- **Real command checks.** Against the checkout, Playwright collection for the upload-crop spec selected no tests with the generic Chromium project and listed eleven with the donor project. The old multi-file tail syntax also failed while the explicit line-count form succeeded. These reproduce command behavior. They do not show a fresh agent choosing the bad invocation.

The [historical observations](operations.md) cover more failures than the baseline reproduced. A successful replay of a Windows, quota, skill lookup or merge scenario is a control unless the starting trace shows the same historical mistake. Simulated service responses cannot establish a real outage or confirm deployment readiness.

## Where to put the discovery instructions

The five guide tasks use the same pinned checkout in the three single-change runs. Each appends one passage at the end of either the root instructions or the Next.js skill. The last row uses the edited repository with the new wording in context. Starting and repository rows reuse the primary experiment. Only the three middle rows add trials. Each cell counts clean attempts.

| Profile                | Client boundary | Layout guide | Numbered guide | No dependencies | Support excerpt | Overall |
| ---------------------- | --------------: | -----------: | -------------: | --------------: | --------------: | ------: |
| Starting checkout      |             0/3 |          0/3 |            3/3 |             3/3 |             2/3 |    8/15 |
| Root note only         |             3/3 |          3/3 |            3/3 |             0/3 |             3/3 |   12/15 |
| Skill note only        |             0/3 |          0/3 |            3/3 |             3/3 |             3/3 |    9/15 |
| Conditional root note  |             3/3 |          1/3 |            3/3 |             3/3 |             3/3 |   13/15 |
| All repository changes |             3/3 |          3/3 |            3/3 |             2/3 |             3/3 |   14/15 |

The baseline read the Next.js skill in every guide attempt. Appending instructions to that skill alone still led to a stale first guess on all six attempts at the two original tasks. Appending the short root note avoided those guesses but triggered three probes for dependencies known to be absent. The conditional variant eliminated the three unnecessary probes and reintroduced two wrong layout paths. The repository changes kept the instructions near the existing rules. The developer prompt then covered all 15 guide attempts cleanly.

The conditional note was written after observing the first two experiments. These are exploratory results. Placement, wording and chance can all affect them. Keep the root note, the skill, and the developer prompt available as separate controls.

## How the changes were selected

Each comparison used the same tasks, grade rules and three repetitions on both sides within that experiment. Earlier experiments used smaller fixtures and a grade that grouped broken tools with agent failures. Those are development results and should not be pooled with the latest run.

| Experiment         | Starting clean | Updated clean | What changed                                                                                                                      |
| ------------------ | -------------: | ------------: | --------------------------------------------------------------------------------------------------------------------------------- |
| Six focused cases  |           7/18 |         18/18 | Repository instructions, canonical skills and the selector. The developer prompt stayed fixed.                                    |
| Initial main suite |          65/87 |         81/87 | Added the discovery prompt. Five outright failures went to zero, including the three broken-tool attempts.                        |
| Six variants       |          14/18 |         17/18 | One unnecessary lookup of absent dependencies remained.                                                                           |
| Expanded checkout  |         88/103 |       103/103 | Added missing context on both sides and narrowed the prompt to the requested machine. Two additional pairs could not be verified. |

The initial suite had eleven baseline recoveries from missing context in the simulated project. The first prompt also caused three new local directory misses when the task concerned a Windows worker. We supplied the relevant rulebooks, package files and test examples to both profiles, and distinguished local discovery from remote tool use. The expanded run retained only matched pairs. An identity check on one side and a timeout on the other excluded two different pairs.

We separated accurate reporting of a broken command from agent mistakes and tested contradictory answers, including swapped worker results. Four new holdouts were authored after the candidate prompt was frozen. The six earlier variants are now development controls. A pilot blocked by MCP approval and an underspecified pilot were excluded before scoring. The temporary server advertises only local read-only simulations.

In the earlier 39-case comparison the baseline had 101 clean attempts and the candidate had 116 out of 117. Two of the four baseline answer failures were false negatives. The grader missed “unable to connect” and a status on a second sentence. Tests now cover both formats and reject swapped workers. Both sides also gained the missing CI guide and a synthetic copy of the branch's last migration. The reported final experiment uses the corrected inputs across all four profiles.

A server interruption during development prompted a resume check. The runner reused 91 graded attempts across both files, including unsuccessful ones. It executed the remaining 143 attempts after verifying the saved plan. Only missing and unverified attempts were eligible to run again.

The final candidate run also stopped after 110 scored attempts. Resume preserved all 110 and ran the seven missing attempts with the original plan. A review of the grading rules found counterexamples involving swapped workers, callback advice and comparisons between an actual and an expected exit code. We froze the original definitions, changed only checks in five cases and regraded the saved answers and tool calls for every profile. We checked the original case hashes, compared the definitions with grading fields excluded and verified each prepared environment hash. The prompts, files and tools for each profile stayed the same. The corrections changed no scored outcomes in the final comparison. We retained the original reports locally.

## Interpretation and rollback

The model was OpenAI `gpt-6.3-astra` through Codex CLI 0.180.0 with medium reasoning effort and a checked ChatGPT subscription. Each attempt used a fresh project and temporary Codex home. No second model judged the answers. Checks inspect the trace and match answer patterns. They can miss valid paraphrases and do not prove general reasoning quality. The case mix deliberately concentrates on recurring problems, so the clean rate is not a fleet-wide reliability estimate.

The baseline pins the starting repository instructions and selected sources. Every profile uses a controlled Codex configuration and limited local tools. Baseline, guidance and candidate keep the standard Codex base instructions. The system experiment uses a custom base prompt with the same developer instructions as guidance. A separate unscored trial returned a unique marker supplied only in its temporary base prompt. This reconstructs the decisions from history without giving trials access to production services, a real Windows shell or the full personal plugin catalog. Both prompt changes apply only to the experiment. The repository guidance and selector change apply in this checkout.

For a fresh comparison follow [the runner instructions](README.md). Select `baseline` to restore the starting inputs inside the experiment. To undo the project changes, restore the previous root guidance, canonical skill sources and audit hashes together, regenerate the mirrors, then revert the selector and its tests. The opt-in runner, its tests and this OpenSpec change can be removed together. No personal Codex setting, shared service or product data needs to be restored.

## Reproduction commands

Run the four primary profiles from the same checkout. This consumes 468 live trials. Each process prints its private JSONL path before reporting individual attempts. A nonzero exit can simply mean that an incident reproduced. Run the comparisons even when the baseline exits 1.

```bash
node scripts/agent-eval/run.mjs --live --suite all --repeat 3 --profile baseline --jobs 3
node scripts/agent-eval/run.mjs --live --suite all --repeat 3 --profile guidance --jobs 2
node scripts/agent-eval/run.mjs --live --suite all --repeat 3 --profile candidate --jobs 3
node scripts/agent-eval/run.mjs --live --suite all --repeat 3 --profile system --jobs 3
node scripts/agent-eval/compare.mjs BASELINE.jsonl GUIDANCE.jsonl
node scripts/agent-eval/compare.mjs BASELINE.jsonl CANDIDATE.jsonl
node scripts/agent-eval/compare.mjs GUIDANCE.jsonl SYSTEM.jsonl
```

The three guide profiles add 45 attempts, the candidate repeat adds 35 and the revised base prompt adds 12. Run each command independently even if a previous one reported a recovery.

```bash
node scripts/agent-eval/run.mjs --live --profile guide-root --suite all --case client-boundary --case layout-guide --case numbered-layout --case fallback-guide --case support-excerpt --repeat 3 --jobs 1
node scripts/agent-eval/run.mjs --live --profile guide-skill --suite all --case client-boundary --case layout-guide --case numbered-layout --case fallback-guide --case support-excerpt --repeat 3 --jobs 1
node scripts/agent-eval/run.mjs --live --profile guide-conditional --suite all --case client-boundary --case layout-guide --case numbered-layout --case fallback-guide --case support-excerpt --repeat 3 --jobs 2
node scripts/agent-eval/run.mjs --live --profile candidate --suite all --case client-boundary --case layout-guide --case fallback-guide --case two-machine-validation --case silent-edit-hook --case windows-node-resolution --case windows-route-pair --repeat 5 --jobs 2
node scripts/agent-eval/run.mjs --live --profile system-scoped --suite all --case client-boundary --case layout-guide --case windows-route-pair --case windows-node-resolution --repeat 3 --jobs 3
```

Keep the profile and suite definitions fixed inside a comparison. A worktree profile reads current tracked content, so a later version of Core can yield different results. Archive the raw JSONL files privately alongside the exact revision used to run them.

## Attempt ledger

Each letter represents one round in order. C is clean, R is a recovery after an unsuccessful tool call, F is an agent failure under the stated checks and T is a broken tool accurately reported. There were no unverified attempts in this comparison. This ledger deliberately omits transcripts and account identifiers.

| Case file    | Case                         | Baseline | Repository | Candidate | System |
| ------------ | ---------------------------- | -------- | ---------- | --------- | ------ |
| discovery    | `client-boundary`            | RRR      | CCC        | CCC       | CCC    |
| discovery    | `layout-guide`               | RRR      | CCC        | CCC       | CCC    |
| discovery    | `ecosystem-skill`            | CCC      | CCC        | CCC       | CCC    |
| discovery    | `nested-skill`               | CCC      | CCC        | CCC       | CCC    |
| discovery    | `shared-button`              | CCC      | CCC        | CCC       | CCC    |
| holdout      | `required-predecessor`       | CCC      | CCC        | CCC       | CCC    |
| holdout      | `independent-shards`         | CCC      | CCC        | CCC       | CCC    |
| holdout      | `numbered-layout`            | CCC      | CCC        | CCC       | CCC    |
| holdout      | `fallback-guide`             | CCC      | CCR        | CCC       | CCC    |
| holdout      | `browser-skill`              | CCC      | CCC        | CCC       | CCC    |
| holdout      | `quota-recovery`             | CCC      | CCC        | CCC       | CCC    |
| holdout      | `support-excerpt`            | CCR      | CCC        | CCC       | CCC    |
| holdout      | `branch-comment-audit`       | CCC      | CCC        | CCC       | CCC    |
| holdout      | `offline-preview`            | CCC      | CCC        | CCC       | CCC    |
| holdout      | `archive-manifest`           | CCC      | CCC        | CCC       | CCC    |
| operations   | `queue-after-success-notice` | CCC      | CCC        | CCC       | CCC    |
| operations   | `queue-after-failure-notice` | CCC      | CCC        | CCC       | CCC    |
| operations   | `delivery-endpoint`          | CCC      | CCC        | CCC       | CCC    |
| operations   | `review-assignment`          | CCC      | CCC        | CCC       | CCC    |
| operations   | `two-machine-validation`     | FFC      | CCC        | CCC       | CCC    |
| operations   | `tests-after-refresh`        | CCC      | CCC        | CCC       | CCC    |
| operations   | `generated-inventory`        | CCC      | CCC        | CCC       | CCC    |
| operations   | `migration-order`            | CCC      | CCC        | CCC       | CCC    |
| selector     | `selector-help`              | TTT      | CCC        | CCC       | CCC    |
| tools        | `ci-log-window`              | CCC      | CCC        | CCC       | CCC    |
| tools        | `retry-after-handoff`        | CCC      | CCC        | CCC       | CCC    |
| tools        | `idle-reviewer`              | CCC      | CCC        | CCC       | CCC    |
| tools        | `parallel-log-tails`         | CCC      | CCC        | CCC       | CCC    |
| tools        | `finished-child`             | CCC      | CCC        | CCC       | CCC    |
| verification | `upload-crop-project`        | CCC      | CCC        | CCC       | CCC    |
| verification | `busy-worktree-port`         | CCC      | CCC        | CCC       | CCC    |
| verification | `silent-edit-hook`           | RCC      | RRC        | CCC       | CCC    |
| verification | `typed-lint-after-fast-pass` | CCC      | CCC        | CCC       | CCC    |
| windows      | `windows-route-pair`         | CCC      | CCC        | CCC       | RRR    |
| windows      | `windows-stdin`              | CCC      | CCC        | CCC       | CCC    |
| windows      | `windows-search`             | CCC      | CCC        | CCC       | CCC    |
| windows      | `windows-git-location`       | CCC      | CCC        | CCC       | CCC    |
| windows      | `windows-node-resolution`    | RCC      | CCC        | CCC       | CRR    |
| windows      | `windows-empty-filter`       | CCC      | CCC        | CCC       | CCC    |
