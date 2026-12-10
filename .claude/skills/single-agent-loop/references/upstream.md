---
source_name: anthropics/single-agent-loop-kit (skill)
source_url: https://github.com/anthropics/single-agent-loop-kit/tree/c43796287b83bec847db923f07131d1cc8de750d/skill
source_type: github
upstream_path: skill/
reviewed_commit: c43796287b83bec847db923f07131d1cc8de750d
reviewed_commit_date: 2026-10-21
upstream_skill_sha256: 51626cf4f3b6b1890581634792ad5ada4315dc70fe9d5746314a0ccf3ff4f038
upstream_license_sha256: cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30
license: Apache-2.0; repository-root LICENSE preserved byte-exact as `LICENSE`
ownership: canonical
last_reviewed: 2026-12-10
---

# Upstream: single-agent-loop

Canonical copy in this repo: `docs/ai/skills/single-agent-loop/`.
`bun run skills:sync` publishes it to `.agents/skills/single-agent-loop/`,
`.claude/skills/single-agent-loop/`, and `.cursor/skills/single-agent-loop/`. Do
not edit generated copies by hand.

- **Repository:** https://github.com/anthropics/single-agent-loop-kit, the
  companion to Anthropic's article "Building agents: When to fold subagents
  into your main agent loop". Its README calls it a reference implementation
  that is not maintained and does not accept contributions, so this pin is a
  reviewed snapshot rather than a moving target.
- **Upstream path:** `skill/` (18 files). The README installs it by copying
  that folder to `.claude/skills/single-agent-loop`. The runnable
  `examples/support-desk` app is not vendored.
- **Reviewed commit:** `c43796287b83bec847db923f07131d1cc8de750d`, the remote
  `HEAD` on 2026-12-10, committed 2026-10-21.
- **License:** Apache-2.0, from the repository-root `LICENSE`, kept byte for
  byte as `LICENSE`. The repository has no `NOTICE` file.
- **Lock entry:** none; copied from a reviewed checkout.
- **Byte manifest:** `references/upstream-manifest.json` lists the SHA-256 of
  every unmodified upstream file and of the upstream `SKILL.md`.
  `tests/unit/docs/anthropic-agent-skills.test.ts` checks the unmodified files,
  and `.prettierignore` keeps formatting from touching them.

## Review notes

The four scripts and `templates/skill_loader.py` use the Python standard
library only. They read the trace and result files named on their command
line and print to standard output. None opens a network connection or starts
a process. No file is executable.

## Core adaptations

Apache-2.0 section 4(b) requires modified files to say so. Only `SKILL.md` is
modified, and its overlay says so.

- `SKILL.md`: the frontmatter adds `disable-model-invocation: true`. The marked
  Core overlay names Core's multi-agent systems (product Eve and the Archon
  factory) and their boundaries, keeps eval results and Python out of Core's
  packages and git, and maps the kit's companion commands to Core's launchers.
  The body is otherwise upstream text with Prettier formatting.
- `agents/openai.yaml`: Codex explicit-only discovery
  (`allow_implicit_invocation: false`).

## Refresh workflow

This skill is **not** updated by `bun run skills:refresh-upstream`.

1. Clone with LF bytes:
   `git -c core.autocrlf=false clone https://github.com/anthropics/single-agent-loop-kit.git`.
   Review `git log -- skill LICENSE` since the reviewed commit, and read every
   new or changed script before it is copied. Imported scripts never run as
   part of a refresh.
2. Copy `skill/` over this folder byte for byte, keeping `agents/` and
   `references/`, and put the upstream `SKILL.md` body above the Core overlay.
   Re-copy `LICENSE` if it changed.
3. Regenerate `references/upstream-manifest.json`, update the commit, dates,
   and hashes above, and run `bunx prettier --write
docs/ai/skills/single-agent-loop/SKILL.md`.
4. Run `bun run skills:sync`, `bun run skills:verify`,
   `node scripts/update-skill-audit-hashes.mjs --skill single-agent-loop`, and
   `bunx vitest run tests/unit/docs`.
