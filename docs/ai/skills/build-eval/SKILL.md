---
name: build-eval
description: Use only when the user explicitly invokes build-eval. Runs Anthropic's official eval builder (the claude-api skill's build-eval subcommand), an interview that sources prompts, chooses a grading method and produces a runnable eval script with a measured cost, after the user signs off on each.
disable-model-invocation: true
argument-hint: "[what to evaluate]"
---

# Build eval

This skill launches the `build-eval` subcommand of Anthropic's official `claude-api` skill, which Core vendors unchanged in the sibling folder `../claude-api/` (`docs/ai/skills/claude-api/` in the repository). It is the same flow as `/claude-api build-eval` in Claude Code. It adds no logic of its own: the upstream guide is the procedure, and this file only sets Core's defaults.

The request is everything the user wrote with the invocation. Claude Code passes it as the skill's arguments; in Codex, Cursor and T3 Code it is the rest of the message.

## Workflow

1. Read the `build-eval` row of the Subcommands table in `../claude-api/SKILL.md`, then read `../claude-api/shared/evals/build-eval.md` immediately and run its interview in order. Get the user's explicit sign-off on the inputs, the grading method and the cost before producing the eval.
2. **Reuse Core's harness.** Product Eve already has evals under `packages/eve-runtime/evals/`, run by the package's `eval` script (`eve eval`). Extend that harness and its conventions before writing a new runner, and read `packages/eve-runtime/AGENTS.md` first. Product Eve stays disabled by default, so a live eval run needs its governance gate as well as the user's yes.
3. **Not a test suite.** An eval measures model quality and costs money per run. It does not replace Core's deterministic tests or behavior oracles (`bun run test:unit`, `docs/ai/rules/oracles.md`), and it never runs inside them or in CI unless the user asks.
4. **Data.** Keep transcripts, results and traces out of git. `.claude/hillclimb/` is git-ignored for this purpose. Never put secrets, tenant data or production records in a prompt set. Synthesize or anonymize instead.

## Checklist

- [ ] The user signed off on the inputs, the grading method and the measured cost
- [ ] The eval extends an existing harness where one exists
- [ ] No eval results, transcripts or private data were committed

Provenance and refresh: `../claude-api/references/upstream.md`. Edit this canonical copy in `docs/ai/skills/build-eval/` before running `bun run skills:sync`.
