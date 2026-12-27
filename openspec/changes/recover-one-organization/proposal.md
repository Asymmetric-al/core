# Recover One Organization

## Why

All organizations share one database. A restore point brings all of them back to
the same moment. When one organization has lost records, the only recovery today is
to restore the whole database and switch to it. Then every other organization loses
what it did since the restore point.

Phase 45 of the roadmap and ADR-0245 ask for a repair of one organization that does
not roll the shared database back, never crosses to another organization, and never
brings back access or a suppression that somebody ended.

## What Changes

The work has two steps. This change describes both. Only step 1 is built now.

**Step 1: put back what is missing.**

- The backup is restored beside the live database, into a copy that nothing uses.
- An operator's command compares one organization in the copy with the live
  database and says, for each table, how many records are missing, changed or new.
- A person strikes out what was deleted on purpose. The command then adds the
  missing records to the live database. It changes and removes nothing else.
- Records come back by kind, each with its own rules. The first kind is ministry
  updates with their comments and reactions, which people can delete for good in
  Core. They wait for a review before anyone else sees them.
- Nothing is switched, closed or paused. A donor can stop a monthly gift at any
  moment, and a repair can't undo it.

**Step 2: replace changed records.** This needs the organization's other writers to
wait. The design says how: a recorded recovery with the status `restoring`, checked
where commands enter and in `platform.set_tenant_status`, and never in the way of a
donor's stop. `inventory.md` lists the commands that no such check would reach today.

## Non-goals

- A second backup system for each organization.
- Triggers on every table that hold writes back. They were tried on a branch and
  dropped.
- Bringing back access, invitations, consent, suppressions, waiting mail or
  requests to a payment provider.
- A screen.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `platform-boundaries`: gains the rules for repairing one organization.

## Impact

- A new command, `scripts/ops/organization-recovery.mts`, and a section in
  `docs/ops/scale-observability-reliability.md`. No migration, no route, no screen.
- Like the other recovery tools, it reaches databases on the same machine only.
  Using it on a hosted database needs the owner's approval of the hosted rehearsal.

## Rollback

Remove the command. Records it has put back stay, and each has an audit entry.
