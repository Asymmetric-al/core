---
name: harness-audit
description: Use only when the user explicitly invokes harness-audit. Runs Anthropic's official agent-harness audit (the claude-api skill's harness-audit subcommand) over loop limits, tools and tool results, context management, subagents, injected reminders and request settings, and reports code written for older models with a proposed diff.
disable-model-invocation: true
argument-hint: "[scope] [target model]"
---

# Harness audit

This skill launches the `harness-audit` subcommand of Anthropic's official `claude-api` skill, which Core vendors unchanged in the sibling folder `../claude-api/` (`docs/ai/skills/claude-api/` in the repository). It is the same flow as `/claude-api harness-audit` in Claude Code. It adds no audit logic of its own: the upstream guide is the procedure, and this file only sets Core's defaults.

The request is everything the user wrote with the invocation. Claude Code passes it as the skill's arguments; in Codex, Cursor and T3 Code it is the rest of the message.

## Workflow

1. Read the `harness-audit` row of the Subcommands table in `../claude-api/SKILL.md`, then read `../claude-api/shared/harness-audit.md` immediately and execute it in order. Do not summarize it. Its rules on what it may read and run come before anything below.
2. **Core's harnesses.** When the request names no scope, the harness is product Eve (`packages/eve-runtime/`, built on the `eve` framework; its installed docs are `node_modules/eve/docs/`). State that assumption. The Archon software factory (`scripts/archon-factory/`) is audited only when named, and its trusted gates under `pack/.shared/` are never weakened by a proposal.
3. **Provider.** Eve calls models through the Vercel AI SDK and AI Gateway, with routes set by `packages/api/src/eve/model-policy/`. Express each finding in those terms. Never propose moving Eve onto the Anthropic SDK unless the request asks.
4. **Boundaries.** Product Eve stays disabled by default and internal to platform operators (`packages/eve-runtime/AGENTS.md`). A proposal that changes its behavior is a product change: it needs its OpenSpec change, governance gate and Core's TDD rule before anyone applies it.
5. **Edits.** The audit proposes. Apply edits only when the request asks for them, test-first, then run the package's checks.

## Checklist

- [ ] Both deliverables exist: the report with `file:line` findings and the proposed diff
- [ ] Scope, target model and provider are stated at the top of the report
- [ ] No proposal weakens a factory gate or Eve's disabled-by-default and operator-only boundaries
- [ ] Nothing was edited unless the request asked for it

Provenance and refresh: `../claude-api/references/upstream.md`. Edit this canonical copy in `docs/ai/skills/harness-audit/` before running `bun run skills:sync`.
