---
name: latency-optimize
description: Use only when the user explicitly invokes latency-optimize. Runs Anthropic's official latency optimization (the claude-api skill's latency-optimize subcommand) to reduce how long existing model-calling code makes people wait without lowering output quality, by answering a question, trying a named change, or finding where the time goes.
disable-model-invocation: true
argument-hint: "[scope, question or change to try]"
---

# Latency optimize

This skill launches the `latency-optimize` subcommand of Anthropic's official `claude-api` skill, which Core vendors unchanged in the sibling folder `../claude-api/` (`docs/ai/skills/claude-api/` in the repository). It is the same flow as `/claude-api latency-optimize` in Claude Code. It adds no logic of its own: the upstream guide is the procedure, and this file only sets Core's defaults.

The request is everything the user wrote with the invocation. Claude Code passes it as the skill's arguments; in Codex, Cursor and T3 Code it is the rest of the message.

## Workflow

1. Read the `latency-optimize` row of the Subcommands table in `../claude-api/SKILL.md`, then read `../claude-api/shared/latency-optimization.md` immediately. The guide says when to open its reference files and `latency_probe.py`. No change counts as a win without the eval, nothing billed runs without the user's yes, and "no changes recommended" is a valid outcome.
2. **What it applies to.** Core code that calls a model, chiefly product Eve (`packages/eve-runtime/`), whose model routes live in `packages/api/src/eve/model-policy/`. Eve calls models through the Vercel AI SDK and AI Gateway, so express each change in those terms and never propose moving it onto the Anthropic SDK unless asked. Page and bundle speed are not this skill's job: use Core's Next.js performance skills for those.
3. **Probes.** `latency_probe.py` calls the Anthropic API with a key from the environment. Run it only with the user's yes, from the skill folder, with the key already set by the user. Never read, print or ask for the key.
4. **Changes.** Each change is a proposed diff. A change to Eve's behavior or model policy follows Core's TDD rule, keeps Eve disabled by default, and needs its OpenSpec change and governance gate before it runs live.

## Checklist

- [ ] Every claimed win is backed by the eval, not by latency alone
- [ ] No billed run or probe happened without the user's yes, and no credential was read
- [ ] Each change is a separate proposed diff unless the user asked to apply it

Provenance and refresh: `../claude-api/references/upstream.md`. Edit this canonical copy in `docs/ai/skills/latency-optimize/` before running `bun run skills:sync`.
