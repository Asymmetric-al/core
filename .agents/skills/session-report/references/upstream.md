---
source_name: anthropics/claude-plugins-official (session-report)
source_url: https://github.com/anthropics/claude-plugins-official/tree/4e594c24ccc40b701c7e2966896132f353cb8503/plugins/session-report
source_type: github
upstream_path: plugins/session-report/skills/session-report/
reviewed_commit: 4e594c24ccc40b701c7e2966896132f353cb8503
reviewed_commit_date: 2026-12-09
upstream_skill_sha256: ef0fbc4259a41b7fd61b517fb1c9a95f02b83ea3c79ba0b3afbeee4942570397
upstream_license_sha256: cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30
license: Apache-2.0; plugin LICENSE preserved byte-exact as `LICENSE`
ownership: canonical
last_reviewed: 2026-12-10
---

# Upstream: session-report

Canonical copy in this repo: `docs/ai/skills/session-report/`.
`bun run skills:sync` publishes it to `.agents/skills/session-report/`,
`.claude/skills/session-report/`, and `.cursor/skills/session-report/`. Do not
edit generated copies by hand.

- **Repository:** https://github.com/anthropics/claude-plugins-official
- **Upstream path:** `plugins/session-report/`. The plugin holds one skill
  (`skills/session-report/`: `SKILL.md`, `analyze-sessions.mjs`,
  `template.html`), its `LICENSE`, and `.claude-plugin/plugin.json`, which is
  packaging and is not vendored.
- **Reviewed commit:** `4e594c24ccc40b701c7e2966896132f353cb8503`, the remote
  `HEAD` on 2026-12-10, committed 2026-12-09.
- **License:** Apache-2.0, from the plugin's `LICENSE`, kept byte for byte.
- **Lock entry:** none. This is a Claude Code plugin skill, not a Skills CLI
  install, so `skills-lock.json` does not track it.
- **Byte manifest:** `references/upstream-manifest.json` lists the SHA-256 of
  every unmodified upstream file and of the upstream `SKILL.md`.
  `tests/unit/docs/anthropic-agent-skills.test.ts` checks the unmodified files,
  and `.prettierignore` keeps formatting from touching them.

## Review notes

`analyze-sessions.mjs` imports only Node's `fs`, `os`, `path`, and `readline`.
It reads `*.jsonl` transcripts under `--dir` (default
`~/.claude/projects`) and prints a summary or JSON to standard output. It
opens no network connection, starts no process, and writes no file. The
template's only external references are its Google Fonts links. No file is
executable.

## Core adaptations

Apache-2.0 section 4(b) requires modified files to say so. `SKILL.md` and
`analyze-sessions.mjs` are modified, and each says so.

- `SKILL.md`: the frontmatter adds `disable-model-invocation: true`. The marked
  Core overlay points the analyzer at the active profile's transcripts through
  `CLAUDE_CONFIG_DIR`, moves its output from `/tmp` and the working tree to the
  scratch directory, escapes `<` as `\u003c` before the JSON goes inside the
  template's `<script>` element, forbids committing or sharing the report, and
  states that Codex and Cursor usage is not counted. The body is otherwise upstream text
  with Prettier formatting.
- `analyze-sessions.mjs`: line 2, upstream's blanket `/* eslint-disable */`, is
  removed because `bun run verify:eslint` rejects a disable comment without named
  rules and a ticket. No workspace lints this file, so the comment had no effect.
  An appended comment records the change. The manifest keeps the upstream hash,
  and the test restores the line before comparing it.
- `agents/openai.yaml`: Codex explicit-only discovery
  (`allow_implicit_invocation: false`).

## Refresh workflow

This skill is **not** updated by `bun run skills:refresh-upstream`.

1. Clone with LF bytes and a sparse checkout:
   `git -c core.autocrlf=false clone --filter=blob:none --sparse https://github.com/anthropics/claude-plugins-official.git`,
   then `git sparse-checkout set plugins/session-report`. Review
   `git log -- plugins/session-report` since the reviewed commit, and read the
   analyzer for new imports, network use, or writes before it is copied.
   Imported scripts never run as part of a refresh.
2. Copy `analyze-sessions.mjs` and `template.html` byte for byte, then reapply
   the `analyze-sessions.mjs` change described above. Put the upstream
   `SKILL.md` body above the Core overlay, and re-copy `LICENSE` if it changed.
3. Regenerate `references/upstream-manifest.json`, update the commit, dates,
   and hashes above, and run `bunx prettier --write
docs/ai/skills/session-report/SKILL.md`.
4. Run `bun run skills:sync`, `bun run skills:verify`,
   `node scripts/update-skill-audit-hashes.mjs --skill session-report`, and
   `bunx vitest run tests/unit/docs`.
