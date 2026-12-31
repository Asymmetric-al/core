## Why

Restoring an earlier database can return a confidential conversation to Support, or give a former receiver access again. The two existing decisions in the outside journal cannot prove that a transfer survived.

## What Changes

- Record each new Support handover while the outside journal runs. Keep it off by default.
- Require a verified confidential copy before replay can finish and a restored writer can take over. Keep the existing stop and closure decisions independent.
- **BREAKING** A two-kind store or backup without coverage cannot certify a restore. Use a new, fully covered rehearsal.

## Capabilities

### Modified Capabilities

- `platform-boundaries` gains the handover check for whole-database recovery.

## Impact

Private migration, local operations script, restore runbook and disposable tests. No hosted service, schedule, application access, disposal, case reconstruction or new agent capability. Roll back only an unused installation. Retain evidence and repair forward once enabled.
