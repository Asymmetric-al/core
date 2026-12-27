# Replay recurring agent failures

## Why

Repeated corrections and failed tool calls in the fleet give us concrete tests for changes to Core's coding environment. We need to distinguish a historical incident from a failure that a fresh agent still makes.

## What Changes

- Extract recurring failures into small, editable tasks with synthetic resources and independent checks.
- Run the same tasks through direct subscription-backed Codex before and after changing the environment.
- Keep the trials opt-in and record which failures persist, recover, or could not be tested.
- Test an app-scoped Next.js guide finder and repair the false success reproduced when formatting introduces new spacing findings.

## Capabilities

### Modified Capabilities

- `agent-instruction-system` gains a repeatable evaluation of coding-agent behavior.
- `code-quality-toolchain` verifies the file left by a scoped repair.

## Impact

Agent tooling, guidance, focused tests and local reports only. Product Eve, production services, user configuration and deployment are outside scope. Revert the tooling and guidance changes to roll back. No data migration is needed.
