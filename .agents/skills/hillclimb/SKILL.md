---
name: hillclimb
description: Use only when the user explicitly invokes hillclimb. Runs Anthropic's official eval hill-climbing loop (the claude-api skill's hillclimb subcommand), which iteratively improves a prompt, skill, tool description or other part of a model-powered app against an existing eval, under an approved budget and stopping condition.
disable-model-invocation: true
argument-hint: "[what to improve] [budget]"
---

# Hillclimb

This skill launches the `hillclimb` subcommand of Anthropic's official `claude-api` skill, which Core vendors unchanged in the sibling folder `../claude-api/` (`docs/ai/skills/claude-api/` in the repository). It is the same flow as `/claude-api hillclimb` in Claude Code. It adds no logic of its own: the upstream guide is the procedure, and this file only sets Core's defaults.

The request is everything the user wrote with the invocation. Claude Code passes it as the skill's arguments; in Codex, Cursor and T3 Code it is the rest of the message.

## Workflow

1. Read the `hillclimb` row of the Subcommands table in `../claude-api/SKILL.md`, then read `../claude-api/shared/evals/eval-hillclimb.md` immediately and follow it. With no runnable eval, route to `build-eval` first. Get the plan, budget and stopping condition approved before the loop starts.
2. **Off limits by default.** Unless the user puts them in scope: graders and eval cases, Core's tests and oracles, auth, tenant, payment and webhook code, Eve's governance and model policy, and the factory's trusted gates. A round that would need one of them stops and asks.
3. **State.** Keep the loop's state under `.claude/hillclimb/<flow>/`, which is git-ignored, or a scratch directory. Never commit transcripts or results.
4. **Landing a winner.** The loop edits working files. Landing a kept change follows Core's normal path: TDD for behavior, a feature branch from `develop`, commits only when the user asks, and for product Eve its OpenSpec change and governance gate. A tuned skill or instruction file is edited at its canonical source, then `bun run skills:sync` and `bun run skills:verify`.

## Checklist

- [ ] A runnable eval existed, or `build-eval` made one first
- [ ] The budget and stopping condition were approved and respected
- [ ] Off-limits files were untouched unless the user put them in scope
- [ ] Loop state stayed out of git

Provenance and refresh: `../claude-api/references/upstream.md`. Edit this canonical copy in `docs/ai/skills/hillclimb/` before running `bun run skills:sync`.
