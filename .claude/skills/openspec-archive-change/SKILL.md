---
name: openspec-archive-change
description: Archive a completed OpenSpec change in the experimental workflow. Use when the user wants to finalize and archive a change after implementation is complete. Also use when the user says "openspec archive" or "opsx archive".
allowed-tools: Bash(openspec:*), Bash(bun:*)
license: MIT
compatibility: Requires openspec CLI.
metadata:
  author: openspec
  version: "1.0"
---

<!-- CORE-OVERLAY-START -->

## This repository (Asymmetric-al/core)

These repo-owned sections sit above the official OpenSpec skill. Reconcile this
overlay after upstream refreshes before running `bun run skills:sync`.

Use the locally pinned CLI only: `bun run openspec -- <command>`. Do not invoke
`@latest`. Core does not use Stores. Pass an explicit change ID before any
mutating OpenSpec operation. Follow `AGENTS.md` and `docs/ai/rules/openspec.md`.
Do not bypass TDD, exact `base-maia`, data-access boundaries, security, or
repository checks. Do not archive unmerged or incomplete work. Do not run
`openspec update` against the live customized repository. Do not treat product
runtime Eve as a coding agent.

Allowed-tools metadata includes `Bash(bun:*)` so the local wrapper can run.

### Triggers

- The matching OpenSpec workflow is requested: Explore, Propose, Update, Apply,
  Verify, Sync, or Archive.
- Numbered commands `/1-start-project` through `/4-close-project` wrap these
  workflows.

### Workflow

1. Read `openspec/config.yaml`, `openspec/project.md`, and the relevant specs
   or active change.
2. Invoke `bun run openspec --` with the explicit change ID for mutating work.
3. Keep Core TDD, UI, data-boundary, and Guardian rules in force.
4. Confirm the implementation was merged into the target branch, every applicable
   task and artifact is complete, strict validation and independent verification
   passed, and critical findings are resolved. Stop before sync or archive when
   any evidence is missing. Use the lifecycle-aware archive steps below for
   merged, accepted work. If a completed action fails after the move, report the
   archive path and failed action. Check its effects before retrying the action.

### Checklist

- [ ] Local pinned CLI used via `bun run openspec --`
- [ ] Explicit change ID used for mutating operations
- [ ] Stores were not introduced
- [ ] Incomplete or unmerged work was not archived
- [ ] `openspec update` was not run against the live repo
- [ ] Product Eve was not treated as a coding agent

<!-- CORE-OVERLAY-END -->

Archive a completed change in the experimental workflow.

**Project check:** Before writing, run `bun run openspec -- list --json` and confirm the root is the Core checkout containing its local `openspec/` tree. A missing root, Store declaration, or external root is a configuration error: stop before writing and report it. Do not initialize a root or select an external Store.

`<capability-path>` is the spec directory relative to `specs/` (for example, `user-auth` or `identity/user-auth`). Preserve the full path from each delta spec when resolving its main spec.

**Input**: Optionally specify a change name. If omitted, check if it can be inferred from conversation context. If vague or ambiguous you MUST prompt for available changes.

**Steps**

1. **Select the change**

   If a name is provided, use it. Otherwise:
   - Infer from conversation context if the user mentioned a change
   - Auto-select if only one active change exists
   - If ambiguous, run `bun run openspec -- list --json` to get available changes and ask the user to select one

   When prompting, show only active changes (not already archived).
   Include the schema used for each change if available.

   Always announce: "Using change: <name>" and how to override (e.g., `openspec-archive-change <other>`).

   **Load current archive inputs before the existing archive checks:**

   After resolving the selected change and planning root, run this once for the archive:

   ```bash
   bun run openspec -- instructions archive --change "<name>" --json
   ```

   Core requires the pinned CLI archive inputs. If the lookup fails or returns invalid JSON, report the failure and stop before syncing specs or moving the change.

   A successful response may omit every optional field. Treat `context` as a
   required prompt-level input: read and consider it, and apply relevant project
   facts, conventions, and constraints. Treat `operationGuidance` as optional
   additive advice: read and consider every entry, and follow entries that are
   applicable and compatible with the built-in archive workflow.

   Keep both fields separate from built-in steps, explicit user choices, resolved
   paths, CLI checks, and command contracts. If context conflicts with one of those
   controlling inputs, report the conflict and preserve the controlling value. If
   guidance is inapplicable or conflicts with a controlling input, do not follow it
   and explain why. Do not infer replacement paths, skipped prompts, or flags from
   either field, and do not copy their text verbatim into specs, change artifacts,
   or archive summaries unless the user separately asks for it. These are
   prompt-level behavior contracts, not enforceable checks.

   The response may also include `lifecycle` (`before`, `completed`,
   `handling`) or `lifecycleError`: project lifecycle actions for this archive.
   Older CLIs omit both. When both are absent, skip every lifecycle step below.

2. **Check artifact completion status**

   Run `bun run openspec -- status --change "<name>" --json` to check artifact completion.

   Parse the JSON to understand:
   - `schemaName`: The workflow being used
   - `planningHome`, `changeRoot`, `artifactPaths`, and `actionContext`: path and scope context
   - `artifacts`: List of artifacts with their status (`done`, `skipped`, or other)

   **If any artifacts are neither `done` nor `skipped`** (skipped artifacts satisfy the requirement - the change declares skip_specs):
   - Display warning listing incomplete artifacts
   - Stop before syncing or archiving. Leave the change active and report the incomplete work.

3. **Check task completion status**

   Run `bun run openspec -- list --json` with the same selected-root flags and find the
   entry in `changes` whose `name` exactly matches the selected change.
   Require exactly one match and nonnegative integer `totalTasks` and
   `completedTasks`, with `completedTasks <= totalTasks`. The CLI resolves
   the schema's tracked task files, including custom artifact names, output
   paths, and globs.
   Incomplete tasks = `totalTasks - completedTasks`.

   Do not infer task completion from artifact status or the absence of a
   top-level `tasks.md`. If the lookup fails, returns invalid JSON, omits or
   duplicates the selected change, or returns invalid counts, report the problem
   and stop before syncing or archiving.
   The CLI counts only `x`/`X` checkbox markers as complete;
   other markers, including unfamiliar ones, remain incomplete.

   **If incomplete tasks found:**
   - Display warning showing count of incomplete tasks
   - Stop before syncing or archiving. Leave the change active and report the incomplete work.

   **Confirm the tracking state before every archive:** Run `bun run openspec -- instructions apply --change "<name>" --json` for read-only task evidence. Ignore Apply lifecycle fields. If `taskTrackingConfigured` is true, require `state: "all_done"`, a nonempty task list, complete matching counts and no unavailable tracking files. A 0/0 total from a prose-only tracking file cannot prove completion. For a schema that explicitly disables tracking, record its status and rely on independent whole-change verification. On a blocked, missing, contradictory or unreadable result, leave the change active and stop before syncing or moving it.

4. **Assess delta spec sync state**

   If `lifecycleError` is present: report its `issues` and `fix`, and stop before syncing specs or moving the change. Archiving never reaches `lifecycle.completed` on a broken config.

   **Check the archive target first:** Record the target name as `<target-name>`: use the change name as-is when it already starts with a `YYYY-MM-DD-` prefix; otherwise prepend the current date as `YYYY-MM-DD-<change-name>`. Never stack a second date (same rule as `bun run openspec -- archive`).

   If `<planningHome.changesDir>/archive/<target-name>` already exists, stop before writing any main spec. Report the collision, name any main specs this run already synced, leave `changeRoot` where it is, and suggest renaming the existing archive or this change.

   Use `artifactPaths.specs.existingOutputPaths` from status JSON as the only
   delta-spec source. If the `specs` entry is missing or
   `existingOutputPaths` is empty, skip sync and continue at the archive target recheck below.
   The before actions still apply. Do not infer delta specs from other artifacts.

   **If delta specs exist:**
   - Compare each delta spec with its corresponding main spec at `<planningHome.root>/openspec/specs/<capability-path>/spec.md` (use the store-aware `planningHome.root` from step 2, not a hardcoded repo path)
   - A missing main spec is **not automatically** "already synced". For a new capability, the main spec is an _output_ of the sync, not an input:
     - If the delta has MODIFIED or RENAMED requirements, report that only ADDED requirements can create a new main spec and mark that capability as sync-blocked. Never invent a requirement that has no current version.
     - Otherwise, if the delta has only REMOVED requirements and the change's `.openspec.yaml` declares `retire_capabilities: true`, the capability is already retired: count it as already synced, warn that there is nothing left to remove, and do not recreate the main spec. Apply this rule both now and when verifying a completed sync.
     - Otherwise, if the delta has no ADDED requirements, report that no sync is possible and mark that capability as sync-blocked. For a REMOVED-only delta, warn that there is no main spec to remove from and leave the main-spec tree unchanged. `bun run openspec -- archive` refuses the unmarked REMOVED-only case with `Spec must have at least one requirement`.
     - Otherwise, count the capability as needing sync and name it in the summary (`<capability-path>: new main spec will be created`). If the delta also has REMOVED requirements, warn that they will be ignored because there is no main spec to remove from. The sync creates the main spec from only the delta's ADDED requirements, exactly as `bun run openspec -- archive` does.
   - Determine what changes would be applied (adds, modifications, removals, renames)
   - Continue assessing the remaining capabilities even when one is sync-blocked. Show a combined summary before prompting.

   **Prompt options:**
   - If any capability is sync-blocked: report the blockers and stop before writing or archiving
   - Otherwise, if changes needed: "Sync now", "Cancel"
   - Otherwise, if already synced: "Archive now", "Sync anyway", "Cancel"

   Route on the answer:
   - "Cancel" — stop, do not archive
   - "Archive now" (all deltas already synced) — skip sync and continue through the checks below
   - "Sync now" or "Sync anyway" — select sync, then continue through the checks below. Do not start any sync while a capability is sync-blocked; explain the blocker and repeat the available choices.
   - Anything else — ask again rather than archiving

   After a pause, reuse the archive inputs from step 1 without fetching them again. Check the archive target again now. If `<planningHome.changesDir>/archive/<target-name>` exists, stop before writing any main spec, leave `changeRoot` where it is, and suggest renaming the existing archive or this change.

   **Only if syncing was selected**, run
   `bun run openspec -- instructions specs --change "<name>" --json` once with the same
   selected-root flags. Require a zero exit status and valid artifact-instruction
   JSON. If the lookup fails or returns invalid JSON, report the error and stop
   before writing any main spec or moving the change. A valid response with omitted
   `rules` is the no-rules case. Apply returned `rules` only to the content and
   form of main specs produced by this merge; do not use them as archive guidance,
   change CLI behavior, or copy the rule text into any output file.

   If `lifecycle.before` is present, handle it once following `lifecycle.handling`, whether or not you are syncing. If an action pauses, recheck the archive target before writing.

   If syncing was not selected, skip sync and its verification and proceed to step 5.

   Then run the `openspec-sync-specs` workflow inline (stop before writing if the required skill is unavailable) for change '<name>', passing the delta spec analysis and the fetched specs-rule snapshot from above, and wait for it to finish. The inline sync must reuse that snapshot without fetching `specs` instructions again. Do not delegate it to a background task — step 5 would move `changeRoot` out from under a sync that is still reading it, leaving the change archived and the main specs never updated. If your agent can only run it by delegation, delegate synchronously and wait for the result.

   If the sync reports any stop or blocking condition, treat the sync as failed.
   Stop the archive immediately. Do not perform the post-sync content comparison and do not move its `changeRoot`.
   Nothing has moved, so the user can fix the blocking condition or re-run the sync.

   After the sync writes each main spec, verify its structure against the canonical sync contract:
   - A new main spec starts with a `# <capability> Specification` title. An existing main spec keeps its title exactly as it is.
   - Preserve existing `## Purpose` sections completely untouched for established main specs.
   - For a new main spec, copy the delta `## Purpose` verbatim. Warn only if the purpose text is shorter than standard validation expects. Do not regenerate or rewrite existing authored purpose. If no usable `## Purpose` is provided, use the existing TBD Purpose behavior and warning.
   - Verify that no delta-style section headers (`## ADDED Requirements`, `## MODIFIED Requirements`, `## REMOVED Requirements`, `## RENAMED Requirements`) remain in the main spec, adhering strictly to the sync workflow formatting rules.
   - Requirement blocks the sync wrote or changed use `### Requirement:` headings, and their scenarios use `#### Scenario:` headings, under the spec's `## Requirements` section. Leave content the delta does not mention exactly as it is.

   Then re-run the comparison from the top of this step, including the explicitly retired, missing-spec case, against every capability that has a delta spec in `artifactPaths.specs.existingOutputPaths` — not only the ones the sync reports it touched. A successful sync leaves nothing left to apply, so each capability must now read as already synced:
   - ADDED requirements present
   - MODIFIED requirements carrying the scenario and description changes named in the delta, with their other scenarios intact
   - REMOVED requirements gone — and where this sync retired a capability (removed its last requirement, leaving `## Requirements` empty), its main spec deleted rather than left empty.
   - RENAMED requirements present under the new name and absent under the old one

   If the sync failed, or any capability does not match, report what differs and stop — do not archive. Nothing has moved and `changeRoot` is intact, so the user can fix the mismatch or re-run the sync and start the archive again.

5. **Perform the archive**

   Create an `archive` directory under `planningHome.changesDir` if it doesn't exist:

   ```bash
   mkdir -p "<planningHome.changesDir>/archive"
   ```

   Use the `<target-name>` recorded in step 4, unchanged.

   **Check again immediately before the move:**
   - If the target now exists: Fail with error, leave `changeRoot` where it is, report any main specs step 4 synced, and suggest renaming the existing archive or this change
   - If not: Move `changeRoot` to the archive directory

   ```bash
   mv "<changeRoot>" "<planningHome.changesDir>/archive/<target-name>"
   ```

   After the move, if `lifecycle.completed` is present, handle it once following `lifecycle.handling`, whether or not specs were synced. The change now lives at its archive path.

6. **Display summary**

   Show archive completion summary including:
   - Change name
   - Schema that was used
   - Archive location
   - Whether specs were synced (if applicable)
   - Accepted warnings and separately tracked follow-ups

**Output On Success**

```markdown
## Archive Complete

**Change:** <change-name>
**Schema:** <schema-name>
**Archived to:** the archive path derived from `planningHome.changesDir`/<target-name>/
**Specs:** <"✓ Synced to main specs" only if the step 4 verification passed; otherwise "No delta specs" or "Already synchronized">

<Report completed tasks, applicable artifacts and accepted warnings.>
```

**Guardrails**

- Announce the selected change; prompt for selection when it is ambiguous
- Use artifact graph (openspec status --json) for completion checking
- Report accepted warnings and follow-ups. Unmerged work, incomplete tasks or artifacts, and unresolved critical findings block archive.
- Preserve .openspec.yaml when moving to archive (it moves with the directory)
- Show clear summary of what happened
- If sync is requested, run the `openspec-sync-specs` workflow inline and wait for it to finish
- Preserve the sync safeguards. Delete a spec whose last requirement the delta removes only if the change's `.openspec.yaml` declares `retire_capabilities: true`, the spec has no other authored sections, and its path resolves inside the real specs root; otherwise stop before writing. After the merge, run `bun run openspec -- validate --specs` with the same selected-root flags, and treat a failure as a failed sync: stop and leave `changeRoot` where it is
- Never archive while a spec sync is still in flight — run the sync inline and verify the main specs before moving `changeRoot`
- If delta specs exist, always run the sync assessment and show the combined summary before prompting
- Apply relevant runtime context and report conflicts; operation guidance remains advisory
- Consider every guidance entry and explain any inapplicable or conflicting advice
- Existing CLI checks, resolved paths, prompts, and command contracts are unchanged
- Artifact rules constrain only the specs being written and are never operation guidance
- Never copy runtime context, operation guidance, or artifact-rule text verbatim into output files
- Take lifecycle actions only from the step 1 archive-inputs read, never from `bun run openspec -- lifecycle actions`. What an action does, including pausing for input, comes from its own `instructions`
