## Context

An audit of develop at `46c337912fed` found that passing the root commands did not establish that every intended file and check ran. The repository already has one lint policy and a source-comment ban. Strengthen those controls in place.

## Decisions

1. Read the runtime version from the executable used for installation and verification. Check the paired TSRS and native compilers through their launchers. Preserve the classic compiler API for dependencies that import it.
2. Separate Node scripts and tests, browser fixtures and Next application tests. This lets the environment types reflect each program. Require real compiler errors from invalid inputs in each promoted program. Exclude only recorded cases, including the retired factory and intentional negative examples.
3. Keep the Query and UI checks that exercise plugin behavior outside the native engine. Accept only the approved options and ledger for each pass. Compare exception changes with the target revision, including before a production promotion. A candidate cannot authorize its own new exception simply by rewriting the counts.
4. Preserve the source-comment ban. The Ultracite rule `anti-slop/require-safety-comment-for-type-assertion` asks the author to add a sentence containing SAFETY. That sentence would itself violate the ban and would provide no evidence that a value has the promised shape. Keep Decision 6.1, use producer types and runtime validation, and retain the checks for unsafe, chained and widened assertions.
5. Keep optional Query option builders off for now (AL-3300). A paginated query must preserve cancellation and page state. An invalidation uses the cache key alone. Requiring a shared options object for both offers no additional guarantee. Keep the five native rules and both typed checks.
6. Keep import sorting and class sorting off independently (AL-3301). The audit counted 3,199 files for imports and 414 for classes. Initialization order in setup modules and the results of class merging require separate review before automatic rewrites. Neither change is needed to enforce lint.
7. Make the first edit verifiable without relying on host trust or hook delivery. Explicit checks remain mandatory. Use local test doubles and per-test loopback permissions for unit tests, leaving real service checks to integration environments.
8. Amend the runner classification in #2180 only for the `windows-toolchain` job in `windows-toolchain.yml` on GitHub's literal `windows-2025` image. Two suites previously timed out on a fresh Windows install. Run them before type generation and again on the same workspace, with failures preserved. The separate read-only workflow runs on selected same-repository pull requests and manual dispatches. Revert the workflow and its narrow policy amendment together to withdraw this qualification.

## Risks and recovery

The largest risks are rejecting a legitimate targeted repair, hiding a browser test outside its lint scope, and accidentally changing the meaning of a fixture. Pair each bad example with a valid one, test the installed tools and run affected real suites. A missing comparison base in a required check fails closed. If a tool upgrade fails its examples, retain the last verified pins, patch and lockfile together. A release follows the production runbook and preserves expanded schema and recorded data on application rollback.
