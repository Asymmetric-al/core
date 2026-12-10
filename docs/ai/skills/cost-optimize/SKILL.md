---
name: cost-optimize
description: Use only when the user explicitly invokes cost-optimize. Runs Anthropic's official cost optimization (the claude-api skill's cost-optimize subcommand) to reduce what existing model-calling code costs without lowering output quality, from a token profile to a savings-ranked list of levers, each a proposed diff.
disable-model-invocation: true
argument-hint: "[scope or question]"
---

# Cost optimize

This skill launches the `cost-optimize` subcommand of Anthropic's official `claude-api` skill, which Core vendors unchanged in the sibling folder `../claude-api/` (`docs/ai/skills/claude-api/` in the repository). It is the same flow as `/claude-api cost-optimize` in Claude Code. It adds no logic of its own: the upstream guide is the procedure, and this file only sets Core's defaults.

The request is everything the user wrote with the invocation. Claude Code passes it as the skill's arguments; in Codex, Cursor and T3 Code it is the rest of the message.

## Workflow

1. Read the `cost-optimize` row of the Subcommands table in `../claude-api/SKILL.md`, then read `../claude-api/shared/cost-optimization.md` immediately and execute it in order. Do not summarize it. Its two standing rules hold: every run that exercises a model spends real money and needs the user's approval first, and missing context is worked through with the user.
2. **What it applies to.** Core code that calls a model, chiefly product Eve (`packages/eve-runtime/`), whose model routes and limits live in `packages/api/src/eve/model-policy/`. Eve calls models through the Vercel AI SDK and AI Gateway, so express each lever in those terms and never propose moving it onto the Anthropic SDK unless asked. To measure what the coding agents themselves spend, use `session-report` instead.
3. **Usage data.** Use data the user provides or a usage log the code already writes. Never read, print or ask for a provider key or gateway token, and never call a billing or usage API with one.
4. **Changes.** A lever that earns a place is a proposed diff. A change to Eve's model policy or behavior is a product change: it follows Core's TDD rule, keeps Eve disabled by default, and needs its OpenSpec change and governance gate before it runs live. "No changes recommended" is a valid outcome.

## Checklist

- [ ] The token profile states its data source: measured usage, the app's own logs, or an estimate
- [ ] Levers are ranked by savings, with free wins before tradeoffs
- [ ] No billed run happened without the user's yes, and no credential was read
- [ ] Every lever is a separate proposed diff unless the user asked to apply it

Provenance and refresh: `../claude-api/references/upstream.md`. Edit this canonical copy in `docs/ai/skills/cost-optimize/` before running `bun run skills:sync`.
