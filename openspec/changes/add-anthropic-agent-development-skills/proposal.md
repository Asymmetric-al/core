# Add Anthropic's agent-development skills

## Why

Core's coding agents had no reviewed procedures for auditing prompts and
agent harnesses, cutting model cost and latency, building evals, or tuning a
prompt against one. Anthropic publishes these as the `prompt-audit`,
`harness-audit`, `cost-optimize`, `latency-optimize`, `build-eval` and
`hillclimb` subcommands of its official `claude-api` skill, which Claude Code
bundles but Codex, Cursor and other T3 Code providers do not have. Anthropic
also publishes a measured method for folding subagents into one agent loop,
and a report of Claude Code's own token use. Product Eve is a multi-agent
system with evals, and Core runs many coding agents, so both apply.

## What Changes

- Vendor Anthropic's `claude-api` skill at a pinned commit with its entrypoint
  unchanged, so every client gets the same procedures and Claude Code's
  bundled copy and the vendored copy behave alike.
- Add six explicit-only Core-authored launchers named after the subcommands.
  Each reads the upstream Subcommands row and guide, and adds only Core's
  scope, ownership and spend rules.
- Vendor `single-agent-loop` (from `anthropics/single-agent-loop-kit`) and
  `session-report` (from `anthropics/claude-plugins-official`) as
  explicit-only skills with marked Core overlays.
- Record all nine in the routing catalog, source audit, inventory test and
  maintenance log, git-ignore `.claude/hillclimb/` eval state, and add a
  structural test for pins, bytes, launcher routes and mirrors.

## Not added

OpenAI's curated Codex skills were reviewed. `define-goal` drives Codex's own
goal tool, `gh-fix-ci`, `gh-address-comments` and `skill-creator` duplicate
routed Core skills, and `security-threat-model` overlaps Core's security
audit, so none fills a gap. Anthropic's `claude-md-management`,
`claude-security`, `feature-dev`, `ralph-loop`, `hookify` and `plugin-dev`
plugins overlap existing Core routes or are Claude Code plugin tooling only.

## Impact

The change adds agent instructions, provenance, generated skill mirrors, one
ignore entry, Prettier ignore entries for byte-identical upstream files, and
their checks. It changes no product runtime, dependency, credential or CI
job, and nothing it adds runs on its own or spends model tokens without the
user's yes.
