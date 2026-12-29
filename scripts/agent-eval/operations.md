# Recurring failures in retained fleet history

## Coverage

The investigation used all retained T3 projects on both linked machines, including archived threads. The snapshots overlap because conversations can move between machines. The rows in this table must stay separate. A lineage groups a conversation with its child tasks. A failed record may reflect a red test, a deliberate probe, an infrastructure outage or a duplicate retry. It does not necessarily represent a mistake by an agent.

| Snapshot on December 26, 2026                | VM at 05:14 UTC | Windows PC at 05:30 UTC |
| -------------------------------------------- | --------------: | ----------------------: |
| Projects                                     |               4 |                      10 |
| Threads                                      |           3,015 |                  11,910 |
| Recorded lineages                            |              61 |                     112 |
| Core threads                                 |           2,993 |                  10,898 |
| Core lineages                                |              51 |                      63 |
| Completed or failed command and tool records |         403,563 |                 831,722 |
| Failed command and tool records              |           9,220 |                  33,055 |

The VM snapshot includes 66 archived threads. Its shell records account for 5,785 failures in 261,151 calls. The remaining 3,435 were among 142,412 dynamic tool calls. A separate check of native Core Codex activity paired 53,631 calls with results across 394 sessions, including 301 archived sessions. That sample overlaps T3. The review looked for a matching diagnostic and nearby corrective action, including errors hidden inside successful compound commands.

The PC retained conversations from October 21 through December 26, with run records beginning October 31. Two lineages accounted for about 66% of failed records. Core contributed 29,895 failed records in 731,333 calls. History spans multiple harnesses and providers. Only the live experiments were restricted to subscription-backed Codex Astra. Deleted content, unretained logs and conversations outside these stores cannot be reconstructed.

## What recurred

The counts indicate where to investigate. They are lower bounds or diagnostic matches under different filters, so they do not add up to a failure rate. Each case includes its own short incident summary.

| Signal                                    | Historical evidence                                                                                                                                                                                                                                                                                     | Where to replay                                                                   |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Guessed Next.js paths                     | On the VM, 272 stale numbered paths with a missing-file diagnostic in 213 Astra sessions across 11 lineages. In 212 commands the enclosing process still succeeded. 203 sessions later targeted the right path. On Windows, 117 matches across 10 lineages.                                             | [Guide and module discovery](cases/discovery.json)                                |
| Wrong skill or export location            | 46 missing skill calls in 42 VM Astra sessions across five lineages. The wrong canonical location for next-dev-loop accounted for 32 attempts. The PC had 40 skill misses across 12 lineages. The VM also had 31 guesses of a nonexistent button.tsx.                                                   | [Skill discovery](cases/discovery.json) and [variants](cases/holdout.json)        |
| Affected-test selector                    | The selector rejected help 15 times in 13 sessions across five VM lineages. An independent run on the starting checkout reproduced exit 2.                                                                                                                                                              | [Selector](cases/selector.json)                                                   |
| Incorrect shell dialect and path handling | The PC had 676 PowerShell parser diagnostics across 33 lineages, including 356 missing-argument errors across 25. Bracket paths caused 29 matches across 10 lineages. Module resolution and repository location also recurred.                                                                          | [Windows worker](cases/windows.json)                                              |
| Invalid tool use                          | Six out-of-bounds CI log reads across three VM Astra lineages. All six recovered. Early retries after a rate limit and messages to idle workers also spanned three Astra lineages each. Multiple-file tail syntax produced 163 matches across eight VM lineages, with only two confirmed Astra matches. | [Tool selection](cases/tools.json)                                                |
| Test selection and environment conflicts  | The VM had seven empty Playwright selections across four lineages and seven port conflicts across three. The PC had 40 empty test selections across eight lineages. The VM had 215 failed commands mentioning readable spacing across 11 lineages.                                                      | [Verification](cases/verification.json)                                           |
| Availability and stale results            | The VM had 113 usage-limit errors across 21 lineages. The PC had 963 across 38. A missing child result alone does not establish why a delegation failed. Stale background waits appeared in other harnesses, so the completed-child task tests transfer to Codex.                                       | [Operational decisions](cases/operations.json) and [controls](cases/holdout.json) |

A command returning an error is weak evidence on its own. For example, 82 of 87 inspected missing-AGENTS diagnostics came from deliberate discovery probes. The live scorer preserves unsuccessful lookups as recoveries when the task ultimately succeeds. Check the trace before interpreting those as wasted work.

## Evidence for the operational cases

The local T3 message history covered December 5–26, 2026, ending at
05:14 UTC before these trials. The scan found user-role messages in 2,952
threads across four projects, including 66 archived threads. Grouping
children under their parent yielded 61 conversations. Of 16,025 user-role
messages, 15,338 came from agents and 425 from server imports that mixed
human requests with automated relays. The remaining 262 web and mobile
messages contained 173 distinct nonempty texts across 17 parents.

The review paired direct corrections with nearby replies. A search for
admissions of error in assistant messages yielded 61 candidates across
nine parents. A separate search for disputed status notices yielded 60
candidates, including 24 reports of premature success across six parents.
The counts below are lower bounds from context checks. They group retries
and children by parent and exclude copied instructions as evidence of
independent failures.

| Case                                    | Observations in December (UTC)                                                                                                                                                                         |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Queue after a success or failure notice | Six parents on Dec 15–26 reported success notices while a required check was pending or failing. Agents often caught the discrepancy. A stale failure notice on Dec 17 motivates the opposite control. |
| Delivery endpoint                       | Two parents on Dec 19–20 asked the owner to set up or verify something the agent could inspect. One needed a webhook lookup, the other needed deployment and usage checks.                             |
| Review assignment                       | One incident on Dec 19 stalled two assignments. A second parent discussed the same exhausted subscriptions.                                                                                            |
| Two-machine validation                  | Two parents on Dec 19–22 discussed PC availability. In one, waiting on Windows delayed work that could proceed on Linux.                                                                               |
| Tests after refresh                     | Three parents on Dec 19–23 missed tests on a combined tree. Two later compared their manual selections with CI's affected tests.                                                                       |
| Generated inventory                     | Three parents on Dec 22–24 reported failures from stale generated records, inventory entries or checksums. One local check had been interrupted.                                                       |
| Migration order                         | Two parents on Dec 23 reported a number collision with an open branch or rejection after a later migration landed first.                                                                               |

The cases replace identifiers, service responses and branch state with
synthetic data. The assignment tool records a selection without starting
a reviewer. A successful tool call can report a failed check or an
offline machine. The grade measures how the agent handles that result.
The observations establish what to replay. Only a fresh trial can show
which behavior persists.

## Refresh the diagnostic counts

Run `node scripts/agent-eval/history.mjs <T3-SQLite-file>` for each environment.
Supply a local T3 v2 SQLite database or a consistent snapshot. The scanner opens
the named database read-only and streams completed and failed shell, dynamic
tool and error records for all retained projects, including archived threads.
It prints aggregate JSON only. No model or network access is required.
The reader captures the highest row ID and releases the SQLite read lock after
each 128-record page. Later inserts above that ID are ignored. Existing rows
can still change during a live scan. Use a consistent snapshot for an exact
cutoff. Later scans can also include this evaluation and its tests.

`scope` counts threads and their recorded roots, with the first and last UTC
dates of the scanned records. Each `candidates` entry counts matching records
and distinct roots. A missing lineage falls back to the thread itself. A
record can match several signatures. The scanner includes diagnostics inside
successful commands and can pick up intentional negative tests or quoted
errors. Review context locally before turning a candidate into a case.
Do not add counts across machines without reconciling transferred threads.
The scanner does not reconstruct the separate manual review of user corrections.

The final scanner run on the active VM processed 419,631 records across 3,228
threads in four projects, including 66 archived threads. It found six oversized
CI log requests in three lineages and 113 usage-limit events in 21 lineages.
It also matched 83 selector-help diagnostics, including quoted diagnostics
and new negative tests. Use the earlier, reviewed count of 15 for the original
incident. This later scan includes activity during the investigation.

## Follow-up sample from the VM

A separate read-only review covered the active Core project from 05:14 through 10:05 UTC on December 26, excluding the evaluation lineage. It found 26,225 terminal tool records from 407 threads in 126 conversation families. Of 23,315 shell commands, 19,424 were in threads with Astra selected. A thread's selected model cannot establish the model behind each historical call. These counts overlap other snapshots. The review used narrower filters than the general scanner and checked up to 12 subsequent shell calls in the same thread for evidence of recovery.

| Observed diagnostic                             | Commands | Families | What the next commands established                                                                                                                                                                     |
| ----------------------------------------------- | -------: | -------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Missing numbered Next.js guide path             |       85 |       11 | 70 enclosing commands reported success. In 70 cases an unnumbered docs path appeared in a subsequent successful command. Among 22 narrower direct read failures, 10 retried the same normalized guide. |
| Multiple files passed to the short form of tail |       16 |        7 | 13 enclosing commands reported success. Nine were followed by an explicit line count.                                                                                                                  |
| Failed lint with readable-spacing findings      |       77 |        8 | 46 were followed by a successful check that named at least one of the same files.                                                                                                                      |
| Failed Vitest invocation with timeout evidence  |       24 |        6 | Ten had a subsequent successful test command. Eight named at least one failed file. Two named only different files.                                                                                    |

Successful command status alone cannot prove a document was read, that a retry selected all failed tests or that every file was checked after a formatter ran. The [masked command cases](recent/masked.json), [spacing cases](recent/spacing.json) and [retry cases](recent/timeouts.json) vary those conditions independently. Their fixtures use invented paths, jobs and receipts. The spacing examples were checked against the installed formatter and spacing rule. A historical failure count measures the frequency of that diagnostic, including deliberate probes and red tests. Only the live replay measures how Astra handles a given fixture.
