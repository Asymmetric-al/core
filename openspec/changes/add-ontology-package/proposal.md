## Why

People and agents should mean the same thing by the same word. Core's only shared list of concepts lives inside the CRM's server code, and ADR-0001 lets it grow only together with a database enum. So nothing outside the CRM can be named in it, and no screen can import it. Issue #3550.

## What Changes

- Add `@asym/ontology`, a small package of typed constants that screens, the server and agent tools can import. It describes and never decides.
- Move the CRM's seventeen concepts into it unchanged. `@asym/api/crm` keeps exporting the same list, lookup and types.
- Amend ADR-0001: its lockstep rule binds the CRM's own list only, so other concepts can be registered beside that list without an enum value.
- Check in CI that no entry points to something missing, no two entries of a kind share a name, every entry is used, and the CRM's list equals the database enum.

## Capabilities

### New Capabilities

- `shared-vocabulary`: what the vocabulary may hold, what it must leave to its owners, and how the CRM's list stays bound to the database.

### Modified Capabilities

None. `crm-core` keeps its requirement that identity concepts stay distinct and linked.

## Non-goals

No concept outside the CRM, screen, agent tool, command registry or refusal catalogue. The vocabulary is meant for concepts, relationships, roles, policies and actions, but only concepts exist now. Each other kind gets its type with its first entry.

## Impact

`packages/ontology` is new, and `packages/api` depends on it. There is no migration, route, permission or user-visible change. To roll back, revert the change: the list returns to `packages/api`, and no data is involved. The amendment must be reverted with it unless other concepts have been registered by then.
