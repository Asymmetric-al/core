## Approach

Anthropic ships the six optimization capabilities as subcommands of one skill,
not as standalone skills. Core vendors that skill whole rather than splitting
its guides, because the guides cross-reference each other and its scripts.
`SKILL.md` stays byte-identical so the vendored and bundled copies share a
name, trigger and procedure. Claude Code's documentation does not say which
copy wins on a name collision; identical content makes the answer immaterial.
The only change inside the tree is the secret-scanner comment that
`skills:sync` already adds to lines naming a password, with an Apache-2.0
modification notice, following the `ui-sdk` precedent.

Explicit launchers make each capability discoverable by name in every client
(`/prompt-audit`, `$prompt-audit`) without a second copy of any guide. They
are explicit-only because the audits produce large reports and the cost,
latency, eval and hill-climbing flows spend model tokens. `claude-api` keeps
upstream's model-invoked trigger, which Claude Code already applies to Core
sessions and which skips projects working on another provider.

`single-agent-loop` and `session-report` keep every file but `SKILL.md`
byte-identical. Their overlays bind them to Core's boundaries: product Eve
stays disabled by default and its behavior changes need their OpenSpec change
and governance gate, the factory's trusted gates are untouched, eval results
and reports stay out of git, and no Python enters a Core package.

## Verification

A structural test checks each pin, license, byte manifest, scanner-only
adaptation, explicit-only policy, launcher route and mirror. Run the skill
sync and non-mutating verify, the docs test suite, OpenSpec validation and
the fast CI preflight.
