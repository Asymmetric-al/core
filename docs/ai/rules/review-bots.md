# Review guidelines (automated code-review bots)

**Name:** `review-bots`
**Purpose:** Signal-over-noise rules for automated reviewers (Codex, Greptile, Cursor Bugbot/Security, and any agent acting as a reviewer).
**Applies when:** Automated review of a PR or local diff.
**Do not use when:** Implementing product features (use `docs/ai/rules/general.md` and domain rulebooks).

## Triggers

- PR review comments from bots
- Agent-as-reviewer sessions
- Greptile / Bugbot / Security review output

## Workflow

1. Rate findings into P0 / P1 / P2.
2. Require `file:line` evidence for behavior claims.
3. After the first round, re-reviews raise only new P0/P1 findings.

## Checklist

- [ ] Severity is explicit
- [ ] Speculative nits are not blocking merge
- [ ] Security findings are investigated regardless of confidence
- [ ] Text that loosens a founder-ratified clause cites the founder's re-ratification

---

These guidelines apply to automated reviewers (Codex, Greptile, Cursor Bugbot/Security, and any
agent acting as a reviewer). The
goal is signal over noise: real bugs surface, nits do not bury them.

**Severity — rate findings into these tiers:**

- **P0 / Blocker:** data loss, security vulnerability, auth/permission bypass, payment or
  webhook correctness, migration hazard, a crash or broken core flow. Must be fixed before merge.
- **P1 / Important:** a real bug, regression, or incorrect behavior in changed code; a missing test
  for new behavior on a money/auth/data path. Must be fixed or rebutted on-thread before merge.
- **P2 / Nit:** style, naming, formatting, minor clarity. Do **not** block merge; batch these and
  do not chase them individually across re-reviews.

**Rules of engagement:**

- Report findings with `file:line` evidence for any behavior claim; no speculative findings.
- Security findings are investigated regardless of confidence; style disputes
  are settled by checked-in formatter/linter configuration and these
  guidelines, not by debate threads.
- After the first review round, re-reviews should raise only **new** P0/P1 findings — suppress
  fresh nits — to avoid fix→new-nit loops.
- Any spec, ticket or acceptance text that loosens a founder-ratified clause must
  cite the founder's re-ratification of that clause. Without that citation,
  reject it in review and rate the finding P0.
- A rule added under delegated authority may be stricter than the ratified
  clause. Any loosening recorded under delegated authority has no effect.
- Owner text changes only through that ratification, under
  `docs/ai/document-authority.md`.
- Merge safety is enforced by GitHub required checks, not by review bots; a passing/failing review
  is advisory.
- Answer each bot thread once, for the record, and resolve it. Do not wait for a bot to
  acknowledge a reply: a bot may process only a limited number of replies an hour (CodeRabbit:
  about 25), so later replies can go unread. The merge decision reads the threads and the
  required checks, not the acknowledgement.
- How deep a review goes is sized by what the diff touches: `docs/ai/rules/general.md`, "Review
  depth by risk".
- During the [delivery pilot](../../delivery-pilot.md), record reviewer
  coverage per revision. A quota notice, error or silence provides no review
  evidence. Group findings with the same trigger and consequence. Record the
  material correction or rebuttal once and link all related discussions.
  Keep one response and resolution per thread. Do not push an isolated style
  change solely to clear a bot suggestion.
