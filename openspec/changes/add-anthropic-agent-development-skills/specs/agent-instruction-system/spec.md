## ADDED Requirements

### Requirement: Agent-Development Skills Are On Demand And Spend-Gated

Anthropic's `claude-api` skill and Core's agent-development launchers and
packages SHALL reach every supported client from one canonical source each.
Every one except `claude-api` MUST activate only on explicit invocation. None
MAY spend model tokens, change product Eve's behavior, or commit eval state or
usage reports without the user's authorization.

#### Scenario: A request matches a launcher's wording without invoking it

- **WHEN** a request resembles `prompt-audit`, `harness-audit`,
  `cost-optimize`, `latency-optimize`, `build-eval`, `hillclimb`,
  `single-agent-loop` or `session-report` but does not invoke it
- **THEN** Claude Code, Cursor and Codex do not load it implicitly
- **AND** `claude-api` keeps upstream's own trigger, identical to Claude
  Code's bundled copy

#### Scenario: A user asks for one of Anthropic's optimization capabilities

- **WHEN** a user invokes `prompt-audit`, `harness-audit`, `cost-optimize`,
  `latency-optimize`, `build-eval` or `hillclimb` in any supported client
- **THEN** the agent follows the matching guide in the vendored `claude-api`
  skill, unchanged
- **AND** Core's launcher adds only scope, ownership and spend rules

#### Scenario: A flow would run a model

- **WHEN** a cost, latency, eval, hill-climbing or subagent-folding flow
  reaches a run that spends model tokens
- **THEN** the agent states its size and estimate and waits for the user's yes
- **AND** for product Eve it also needs the governance gate, and Eve stays
  disabled by default

#### Scenario: An audit finds instruction text to change

- **WHEN** `prompt-audit` reports a finding in an agent instruction file
- **THEN** the finding names the canonical source, never a generated mirror
- **AND** text vendored from upstream changes only through its marked Core
  overlay
- **AND** nothing is edited unless the request asked for edits

#### Scenario: A flow produces eval state or a usage report

- **WHEN** a flow writes transcripts, traces, results or a session report
- **THEN** they stay out of git, in the ignored `.claude/hillclimb/` or a
  scratch directory
