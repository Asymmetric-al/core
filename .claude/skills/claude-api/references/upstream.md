---
source_name: anthropics/skills (claude-api)
source_url: https://github.com/anthropics/skills/tree/c82f95bc9d46711013adb11f692bcd915f559ce0/skills/claude-api
source_type: github
upstream_path: skills/claude-api/
reviewed_commit: c82f95bc9d46711013adb11f692bcd915f559ce0
reviewed_commit_date: 2026-12-04
upstream_skill_sha256: d5907e45353aa67e513b800cc7c68a7f869e254f3a3bbd94e295b459e4fd9118
upstream_license_sha256: bc6b3af2f331cbc7fb0da1344efb2cbe5877a31498b4d70dbc7000f3405a1362
license: Apache-2.0; full text preserved byte-exact as `LICENSE.txt`
ownership: canonical
last_reviewed: 2026-12-10
---

# Upstream: claude-api

Canonical copy in this repo: `docs/ai/skills/claude-api/`. `bun run skills:sync`
publishes it to `.agents/skills/claude-api/`, `.claude/skills/claude-api/`, and
`.cursor/skills/claude-api/`. Do not edit generated copies by hand.

- **Repository:** https://github.com/anthropics/skills
- **Upstream path:** `skills/claude-api/` (117 files)
- **Reviewed commit:** `c82f95bc9d46711013adb11f692bcd915f559ce0`, the remote
  `HEAD` on 2026-12-10, committed 2026-12-04.
- **License:** Apache-2.0, from the skill's own `LICENSE.txt`, kept byte for
  byte.
- **Lock entry:** none. The tree was copied from a reviewed checkout, not
  installed by the Skills CLI, so `skills-lock.json` does not track it.
- **Byte manifest:** `references/upstream-manifest.json` lists the SHA-256 of
  every upstream file. `tests/unit/docs/anthropic-agent-skills.test.ts` fails
  when an installed file differs from it, and `.prettierignore` keeps
  formatting from touching the tree.

## What Core uses it for

Anthropic ships these capabilities as subcommands of this one skill, not as
separate skills: `prompt-audit`, `harness-audit`, `cost-optimize`,
`latency-optimize`, `build-eval`, and `hillclimb`, plus `migrate`, `upgrade`,
`api-version`, and `preserved-thinking-migration`. Its eval guides also cover
`eval-audit` and cost hill-climbing. Claude Code bundles the same skill as
`/claude-api`. Codex, Cursor, and T3 Code's other providers have no bundled
copy, so Core vendors it to give every client the same procedures.

Core-authored launchers in `docs/ai/skills/<subcommand>/` expose the six
optimization subcommands by name (`/prompt-audit`, `$prompt-audit` in Codex,
and so on). Each launcher reads its row of this skill's Subcommands table and
then the matching guide under `shared/`, so the guides exist once.

## Core adaptations

`SKILL.md` is unchanged, which keeps the frontmatter, name, and triggers
identical to Claude Code's bundled `/claude-api`. Apache-2.0 section 4(b)
requires modified files to say so, and four files are modified in one way
only: `bun run skills:sync` appends the secret scanner's allowlist comment to
each line that names a credential field, and Core keeps the canonical copy in step
with its mirrors, so each of these carries those comments and a closing
"Modified by Asymmetric-al/core" notice:

| File                                                      | Change                    |
| --------------------------------------------------------- | ------------------------- |
| `shared/latency-optimization/latency_probe.py`            | scanner comments + notice |
| `shared/managed-agents-onboarding-from-url.md`            | scanner comments + notice |
| `shared/preserved-thinking-migration/drop_block_probe.py` | scanner comments + notice |
| `shared/tool-use-concepts.md`                             | scanner comments + notice |

`references/upstream-manifest.json` keeps their upstream hashes under
`modifiedFiles`, and the test checks that removing the comments and the notice
gives back those exact bytes. Every other file is upstream, byte for byte. Claude Code's documentation does not say which copy
wins when a project skill shares a bundled skill's name; because the two are
the same upstream skill, either one behaves the same, and the bundled copy may
be newer than this pin. The model-invocable trigger is upstream's own,
including its rule to skip projects that call another provider.

Core's routing, scope, and spend rules live outside the tree: the six
launchers, the routing catalog entry in `docs/ai/rules/agent-skill-routing.md`,
and this file. Only this file and `references/upstream-manifest.json` are Core
additions.

How each client reaches it:

- **Claude Code:** `/claude-api <subcommand>` or the launchers, such as
  `/prompt-audit`. The skill also loads on its own trigger.
- **Codex:** `$claude-api <subcommand>` or `$prompt-audit` and the other
  launchers.
- **Cursor:** `/claude-api` or a launcher by name.
- **T3 Code:** the launchers by name, in any provider's thread.

## Refresh workflow

This skill is **not** updated by `bun run skills:refresh-upstream`.

1. Clone with LF bytes: `git -c core.autocrlf=false clone --filter=blob:none
   --sparse https://github.com/anthropics/skills.git`, then
   `git sparse-checkout set skills/claude-api`. Review
   `git log -- skills/claude-api` since the reviewed commit, including the
   `LICENSE.txt`, every new or removed file, and any new executable script.
   Imported scripts never run as part of a refresh.
2. Check that the six subcommands still exist in the Subcommands table and
   that each launcher's guide path is still right. Update a launcher when
   upstream renames or retires its guide.
3. Replace the tree byte for byte, keeping `references/`. Regenerate
   `references/upstream-manifest.json` from the new files, and update the
   commit, dates, and `upstream_skill_sha256` above. Then run
   `annotateSecretScannerMentions` (`scripts/lib/skill-scanner-annotations.mjs`)
   over the tree, append the modification notice to each file it changes,
   move those files to `modifiedFiles` in the manifest, and update the table
   above.
4. Run `bun run skills:sync`, `bun run skills:verify`,
   `node scripts/update-skill-audit-hashes.mjs --skill claude-api`, and
   `bunx vitest run tests/unit/docs`.
