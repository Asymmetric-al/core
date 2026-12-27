---
name: oracles
description: "Router for behavior oracles in Core, built with the installed @tanstack/oracles release. Use when writing, changing, reviewing or triaging an oracle file under a workspace's tests/oracles folder, when changing code an oracle owns, when a test:oracles, oracles:gaps or verify:oracles run is red, or when deciding whether a behavior should get an oracle. Names Core's rulebook and the installed skill to read for the task."
metadata:
  owner: core
  last_updated: 2026-12-23
  status: active
  version: "1.1.0"
---

# Behavior oracles

A behavior oracle states an accepted requirement as an executable law and
checks the real code against a result reasoned from that requirement. Core
builds them with TanStack Oracles.

This skill only routes. Core's rules are in one rulebook. The method ships
inside the installed package, so what you read always matches the release
Core pins. Nothing here needs a second agent, a named role or a particular
vendor.

## Before anything else

1. Read `docs/ai/rules/oracles.md`. It decides where Core differs from the
   installed method: which text may back a law, where the prose goes now that
   comments are banned, which commands to run, and how an open gap is listed.
2. Make sure the package is installed. The method is read from
   `node_modules`, which a new checkout or worktree does not have. If
   `node_modules/@tanstack/oracles/package.json` is missing, run
   `bun install --frozen-lockfile` from the repository root first. Do not
   install with `@latest` and do not read a copy from the web: another
   release may describe another API.
3. Read the installed skill for your task in full, from the table below. Its
   relative links resolve inside the package, so open it where it is.

## Route by task

| Task                                                                                       | Read in full                                                             |
| ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| Find where an oracle would help, probe an area, propose laws                               | `node_modules/@tanstack/oracles/skills/oracles-explore/SKILL.md`         |
| Write an oracle; change a law, model, history, driver or check; change code an oracle owns | `node_modules/@tanstack/oracles/skills/oracles-design/SKILL.md`          |
| Review an oracle, or a change to code an oracle owns                                       | `node_modules/@tanstack/oracles/skills/oracles-review/SKILL.md`          |
| Act on review findings about oracle work                                                   | `node_modules/@tanstack/oracles/skills/oracles-evaluate-review/SKILL.md` |
| Explain a law question to a person who has to decide it                                    | `node_modules/@tanstack/oracles/skills/oracles-explain/SKILL.md`         |
| Upgrade the pinned release, or give another workspace its oracle configuration             | `node_modules/@tanstack/oracles/skills/oracles-setup/SKILL.md`           |

Core is already set up: the packages are pinned, the Vitest and lint
configuration, the three commands and the CI steps exist. Use the setup skill
only for the two tasks in its row, and where it says `@latest`, keep Core's
exact pins.

Reference documents that the skills link to, at the same release:
`node_modules/@tanstack/oracles/docs/oracle-checklist.md` (the review
checklist), `node_modules/@tanstack/oracles/docs/guide.md` and
`node_modules/@tanstack/oracles/docs/glossary.md`. For an API detail, the
installed types under `node_modules/@tanstack/oracles/dist` outrank memory:
this is a preview release.

## Run it

From the repository root, with nothing else running:

- `bun run test:oracles [workspace]` runs the laws with the repository's
  fixed seed. Add `--explore` for fresh seeds and more histories.
- `bun run verify:oracles` checks that each law still quotes accepted text and
  that companions and gap ledgers are well formed. `-- --list` prints every
  law with its authority.
- `bun run oracles:gaps [workspace]` changes the owned code one small change
  at a time and fails on a change no law notices and no ledger lists. Run it
  on Linux.

Do not run the tool's own `oracle-gaps` command as a gate: it exits 0 with
gaps open. What each result establishes, and what it does not, is in the
rulebook.

## Checklist

- [ ] Read `docs/ai/rules/oracles.md` and the installed skill for the task
- [ ] Every law quotes accepted text; behavior no accepted text decides is a
      limit or an owner question, never a law
- [ ] The expected result is reasoned from the requirement, not copied from
      the code it judges
- [ ] Every law has a calibration its check rejects
- [ ] The three commands above pass, or the report says which did not run
- [ ] No law, calibration or history was weakened to get a pass
- [ ] After an upgrade of the pin: this table matches the skills the release
      ships, and `references/upstream.md` names the new release
      (`tests/unit/docs/oracles-skill.test.ts` checks both)
