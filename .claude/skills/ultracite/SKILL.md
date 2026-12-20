---
name: ultracite
description: Diagnose Core's Ultracite and Oxlint findings, Oxfmt differences, or mismatches between editor, hook and CI results. Use when repairing these findings or reviewing changes to Core's lint and format policy.
---

# Ultracite in Core

Follow root and scoped `AGENTS.md` and `docs/ai/rules/code-quality.md`. Core
selects and adapts Ultracite presets. The repository scripts own execution.
Skip upstream initialization, upgrades, setup hooks and global skill installs.

## Workflow

1. Identify the reporting command, file and rule. Check `oxlint.config.mts`
   for the applicable preset, scope and exceptions. For formatting, read
   `oxfmt.config.mts` and `scripts/lib/format-options.mts`.
2. Reproduce from the root. Use `bun run lint:fast -- <paths>` for untyped
   findings and `bun run format:check <paths>` for layout. For a typed
   finding use `node tooling/quality/lint.mts --typed <paths>`. A clean
   Oxlint run can still leave a bridge failure.
3. Match the bridge to the diagnostic. Use `bun run lint:query` for the two
   typed Query checks, `bun run lint:ui` for shadcn and `bun run lint:residual`
   for oracle, JavaScript directive/alias and remaining React checks.
4. Fix the cause. Narrow an unknown value at its boundary. For a hook
   dependency change, test when the effect runs and what it observes.
   Keep negative tests and real assertions intact. Check the rulebook's
   manual repairs before using `bun run fix -- <paths>`. Review its diff,
   then run `bun run typecheck` and affected tests.
5. Recheck the original diagnostic. Root `bun run lint` runs typed Oxlint
   and all three bridges. Follow `docs/ai/rules/general.md` for the checks
   before handback, including `bun run ci:preflight -- --fast`.

## Checklist

- [ ] Checked the root policy and verified any directive with typed lint.
- [ ] Preserved custom Vitest messages when moving `await` to `.resolves`.
- [ ] Added no suppression file, wider exception or `SAFETY:` comment.
- [ ] Distinguished a launcher failure (exit 2) from findings (exit 1).
- [ ] Reported the commands run, their scope and any checks still outstanding.

## Provenance

See [upstream and refresh workflow](references/upstream.md) for the pinned
official skill, MIT notice and Core adaptations.
