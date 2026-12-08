# OpenSpec Workflow Rule

**Name:** `openspec-workflow`
**Purpose:** Route non-trivial project work, behavior changes, and multi-step planning through OpenSpec before implementation.
This keeps durable project context, intended behavior, and active change scope visible to every agent.

**Applies when:** Planning or implementing non-trivial feature work, behavior changes, repo workflow changes, or any task that should leave durable context behind.
**Do not use when:** The task is a small local edit with no durable behavior change and no project-level planning value.

---

## Triggers

- new feature work
- behavior changes
- multi-step project work
- repo workflow or instruction-system changes
- work that spans multiple files, systems, or review cycles

---

## Workflow

1. **Read durable context first.**
   - Open `openspec/config.yaml` for injected planning context.
   - Open `openspec/project.md` for the detailed index.
   - Read the relevant specs under `openspec/specs/**`.
   - Read every referenced `openspec/contracts/<capability>.md#contract-...`
     section in full. These repository-root references unconditionally bind
     the complete clauses to the requirement and all its scenarios; concise
     descriptions do not narrow them. See `openspec/contracts/README.md`.
   - Read any active change under `openspec/changes/**` that already covers the
     task.
   - Distinguish intended behavior (active change, specs, ADRs) from current
     reality (code, tests, runtime).
   - Follow `docs/ai/document-authority.md` for ratified owner amendments and
     canonical authoring sources. Regenerate declared projections from their
     source; do not independently edit generated OpenSpec requirements.
   - Run `bun run verify:openspec-deltas` to check active deltas against the
     current durable requirements; structural validation alone cannot detect
     every stale MODIFIED target or changed ADDED collision. The gate also
     verifies binding contract references before and after merging.

2. **Create or update a change before major behavior work.**
   - Use an explicit change ID.
   - Use the OpenSpec router (`docs/ai/skills/openspec/SKILL.md`) for general
     OpenSpec questions or status checks; prefer Explore when requirements are
     unclear and Propose when intent is clear
     (`docs/ai/skills/openspec-explore/SKILL.md`).
   - Keep proposal, spec delta, design, and tasks aligned with the intended
     change.
   - Do not invent a custom schema or enable Stores.
   - When a request names an issue or task IDs inside a larger change, apply
     and verify that slice together with the dependencies it needs, and check
     the consumers it affects. Leave the remaining tasks unchecked and report
     them as not applied. A finished slice is never whole-change completion.

3. **Use the locally pinned OpenSpec CLI.**
   - Always: `bun run openspec -- <command>`
   - `bun run openspec -- list`
   - `bun run openspec -- show <item>`
   - `bun run openspec -- validate <item> --strict`
   - `bun run openspec:validate` for all current specs, active changes, and
     lifecycle configuration
   - `bun run openspec:audit-archive` for archived changes
   - After implementation has merged and become accepted repository reality,
     use `docs/ai/skills/openspec-archive-change/SKILL.md` for one named
     change. It reads the archive actions before synchronizing or moving files.
   - An upgrade moves one reviewed cohort in one change: the exact pin in
     `package.json` and `bun.lock`, the tag in
     `scripts/refresh-upstream-skills.mjs`, the imported OpenSpec router and
     seven workflow skills through that script's scoped refresh, their
     source-review records in `docs/ai/skill-source-audit.json`, and the pin
     constants in `tests/unit/docs/openspec-modernization.test.ts`. Try the new
     release in a scratch checkout first. Do not relax `--strict` to get there.

4. **Keep repo-owned instruction files hand-maintained.**
   - Do not run `openspec update` or `openspec init` against this live
     customized repository. OpenSpec 2.x tells users to run the updater. From
     2.1 it replaces each built-in skill folder whole, which would drop Core's
     overlays, and in a terminal it offers to move the project's skills to a
     per-machine install. It also asks to migrate and delete
     `openspec/project.md`, which Core keeps as its index. Refresh the skills
     through `scripts/refresh-upstream-skills.mjs` instead.
     `skillsScope: project` in `openspec/config.yaml` records that the skills
     stay in this repository; it does not make the updater safe.
   - This repository owns `AGENTS.md`, Cursor rule and command files, and
     Copilot instruction files.
   - Canonical OpenSpec skills are imported under `docs/ai/skills/openspec/`
     and `docs/ai/skills/openspec-*` and mirrored by `bun run skills:sync`.

5. **Reflect durable workflow changes in both layers.**
   - Update OpenSpec when project behavior or workflow meaning changes.
   - Update the checked-in instruction files that agents read every day.
   - Run OpenSpec Verify before claiming the change is complete.
   - Product-runtime Eve may review OpenSpec read-only. It has no write, sync,
     or archive authority.

## Lifecycle actions

The Apply and Archive skills read `before` and `completed` instructions from
`openspec/config.yaml`. Inspect them without running them with
`bun run openspec -- lifecycle actions --at change.apply.before --json`.
An operation's JSON can contain `lifecycleError` even when the command exits
successfully. Stop the operation, correct the configuration, then read fresh
instructions before resuming. Verify uses Apply's context files read-only.

For an issue or named task slice, hand off its verified task IDs, evidence,
and remaining work. Run the whole-change Apply completion actions only when
the change's implementation is complete. Before a standalone Sync writes any
capability, verify every applicable task and artifact, confirm the entire
change is present on the accepted target branch, pass strict validation and
obtain independent whole-change OpenSpec Verify evidence.

A delivery milestone is decided by the evidence for it: the review verdicts,
the check results on the exact head, publication and a confirmed merge.
Lifecycle actions provide agent instructions and grant no review, merge,
factory or deployment authority. When the factory delivers a change, it
scopes issues, reads governing files at the recorded commit and records that
evidence (`scripts/archon-factory/pack/README.md`).

---

## Checklist

- [ ] Read `openspec/config.yaml` and `openspec/project.md`
- [ ] Read the relevant spec files in `openspec/specs/**`
- [ ] Read or created the matching change under `openspec/changes/**`
- [ ] Used `bun run openspec --` with an explicit change ID for mutations
- [ ] Validated with `bun run openspec -- validate <change-id> --strict`
- [ ] Avoided `openspec update` and any moving latest npm dist-tag for OpenSpec
- [ ] Left the change active until implementation is accepted repository reality
