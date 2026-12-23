# @asym/eslint-config

Shared custom lint rules, comment ratchet metadata, and design-system bridge
helpers for the monorepo.

## Overview

General repository lint policy lives in root `oxlint.config.mts` (see
`docs/ai/rules/code-quality.md`). Per-workspace `eslint.config.mjs` files are
retired and rejected by `bun run verify:eslint`.

This package owns the custom rule implementations and bridge modules used by
Oxlint JS plugins and the narrow ESLint bridges:

- `design-system.mjs`, `lint.mjs`, `health.mjs`, `suppressions.json`, and
  `reui-data-grid-exceptions.mjs` — loaded by the standalone UI bridge
  (`tooling/quality/eslint-ui.config.mjs`, run via `bun run lint:ui`) across
  `apps/{admin,donor,missionary}`, `packages/ui`, and
  `packages/missionary`. See
  [the canonical UI lint workflow](../../docs/ai/skills/moai-library-shadcn/references/design-system-lint.md).
- `oracles.mjs` — loaded by the residual ESLint bridge
  (`tooling/quality/eslint-residual.config.mjs`, run via `bun run lint:residual`).
  It enforces the plugin's recommended rules except `oracle/law-block`, which
  requires an opening comment in each oracle file; the reason is in
  [the oracles rulebook](../../docs/ai/rules/oracles.md).
- `no-comments.mjs` and `comment-baseline.json` — `core/no-comments` rule and
  ratchet baseline loaded by `oxlint.config.mts` (via
  `tooling/quality/no-comments.mjs`) and `bun run verify:comments`.
- `own-api.mjs` and `tenant-navigation.mjs` — Core architecture rules loaded by
  `oxlint.config.mts` (via `tooling/quality/{own-api,tenant-navigation}.mjs`).

## Comment Ban

`core/no-comments` (`no-comments.mjs`) bans comments in TypeScript and
JavaScript under `apps/`, `packages/`, `scripts/`, `tests/`, `tooling/`, and
the repository root. Directives that a tool reads stay legal;
`inCommentBanScope` and the directive lists in `no-comments.mjs` are the exact
definition.

`comment-baseline.json` records how many comments each file held when the ban
began. The rule allows a file that many and reports every comment in a file
that has more. `bun run verify:comments` checks every banned tree, including
paths not linted directly: no file may hold more comments than its version on
the base branch, and the baseline must match the tree.

- After deleting comments: `bun run verify:comments -- --write`, and commit the
  baseline.
- Progress by area: `bun run verify:comments -- --report`.
- To clear a section: `docs/ai/skills/delete-comment/SKILL.md`.

No flag raises a count. A new directive form needs a pattern in
`no-comments.mjs` and a case in
`tests/unit/scripts/no-comments-lint-rule.test.ts`.
