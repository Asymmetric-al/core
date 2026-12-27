# Design

## Context

- The live schema has 336 tables with an organization's records.
- 479 commands of the database write to them. 277 check the organization where they
  enter. 31 read its status in their own way. 171 check nothing
  ([inventory.md](./inventory.md)). Beside them the server key can still write 103 of
  the tables directly.
- Core keeps nearly everything. Money, people and consent are changed or ended, not
  deleted. What a person can delete for good is a short list: ministry updates with
  everything on them, comments, reactions, requests to follow, places on the map,
  views, and the settings of Support.

So there are two kinds of loss, and they need different care. A **missing** record can
be put back without touching anything that exists. A **changed** record can't: it may
hold the damage, or a decision somebody made after it.

## Decisions

### 1. Repair the live database, never switch to the copy

The restore runs into a separate database that no application uses. The command reads
there and writes to the live one. The other organizations stay where they are. Their
records are not read, and nothing they do has to be carried across.

The runbook for restoring the whole database stays, for a loss that hit everyone.
Rejected for one organization: that restore, with the others' work carried across. Every
gift, message and stop since the restore point would have to be found and repeated.

The roadmap speaks of a logical snapshot of each organization (Phase 45). This change
reads the one organization out of the platform's own backup instead. The outcome is the
same, and there is no second backup to run and to prove. Snapshots would add something
only if one organization needs a backup that is kept longer than the platform's. That
stays open for the owner.

### 2. Add what is missing, report what has changed

A repair only adds records. If a record is there, it stays as it is. So nobody has to
stop working, no command has to be refused, and no state is needed for step 1:

- A donor's stop changes a record that exists. The repair never writes to such a
  record, so a stop made before, during or after it holds.
- Each update goes back in a transaction of its own, whole or not at all. The repair
  shares the organization's lock with a donor's stop and holds it for one update at a
  time. In one long transaction, a change of status or the protection of a worker would
  wait for the whole repair, and a stop behind them too.
- Two repairs at once, or the same one again, add each update once. A repair that breaks
  off is finished by running it again.
- An update that can't go back is named with the reason, and the others go on.

What has changed is counted for each table, so that nobody takes the repair for
complete. Staff correct it with the commands they always use, until step 2 exists.

### 3. By kind, not by table

A table does not say what it means to bring a record back. So the command knows kinds
of records, and refuses everything else. A new kind needs four answers first:

1. Which records make it whole, and in which order do they go back?
2. Which later decisions went with it, and where are they still written down?
3. Does adding it send, charge or publish anything, or give anyone access?
4. In which state does it return, and who looks at it before others see it?

Some kinds never come back this way: access and roles, invitations and links, consent
and suppressions, waiting mail, and requests to a provider. A lost one is made again
with its own command, by the person who may.

### 4. The first kind: ministry updates

| Question        | Answer                                                                                                                                                                                                                                               |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Whole           | The update, its comments with their replies, likes, prayers and fires. The counts are taken from what came back                                                                                                                                      |
| Later decisions | The audit log names every comment that staff deleted. It stays away, with its replies. It also has the last decision on the update: rejected or withdrawn stays so, with the reason. An update that was deleted on purpose is struck out by a person |
| Effects         | None. Adding an update sends nothing. The rule that hides a protected worker's updates runs on it as on a new one, with the worker's protection of today                                                                                             |
| State           | An approved update comes back as `submitted` and waits for staff. Its pictures get their record of use when staff approve it. One without a known author is refused, because nobody could approve it                                                 |

A comment or reaction of a person whose login is gone stays away, and so do the replies
to such a comment. The command says how many.

If an update still exists, nothing on it is put back. A reaction that is missing there
was taken back by the person who gave it.

### 5. A person decides

The comparison writes a plan: the missing updates with their title and date, and from
the audit log when each was deleted and by whom. The organization says which ones were
lost. The operator takes the others out of the plan. The command only puts back what
the plan names, and only if the copy holds it for that organization.

### 6. A closed organization stays closed

The command refuses an organization that is closed. Its status is never part of a
repair. A suspended one can be repaired, because its donors still have their records.

### 7. What is recorded

One audit entry for each update that came back, in the same transaction, with the
counts of what came with it.

### 8. Step 2: replacing changed records

Not built. It needs a real case first, because it can undo good work. When it comes:

- **State.** `platform.tenant_recoveries` holds one record for each recovery: who
  started and ended it, when, why, and the status before. At most one is open for an
  organization. While it is open, the status is `restoring`.
- **Where it is checked.** Every check that asks for an active organization closes by
  itself, because `restoring` is not `active`. That is most of the 308 commands with a
  check. A test has to find those that ask for something else. The 171 without one in the
  inventory get the check by group: what people call is refused, what claims waiting
  work skips the organization, and what stores a provider's message goes on storing
  it. Direct writes with the server key to the tables a recovery replaces have to move
  behind a command first.
- **`platform.set_tenant_status`** refuses other changes while a recovery is open.
  Closing is accepted and ends the recovery. Otherwise the end brings back the status
  from before.
- **A donor's stop is always accepted.** `tenant_guard.begin_donor_stop_command`
  accepts a suspended organization today and accepts one in recovery too. The stop
  is also a decision in the outside journal (#2683). The recovery replays the journal
  before it ends, so a stop holds on a record that was replaced after it. The same
  goes for an unsubscribe.
- **Rejected:** a trigger on every table. The recovery itself would have to pass
  hundreds of them, every write of every organization would pay for them, and a
  migration during a recovery would be refused.

## Risks

- **The copy holds everything.** It has every organization's records and must be as
  closed as the live database. The guide says to delete it afterwards.
- **A title in the plan can name a protected worker.** The plan is a file on the
  operator's machine. The command prints counts, not titles, and the guide says to
  delete the plan.
- **An older copy.** If a migration ran after the backup, the command compares and
  carries only the columns both have. A new column gets its default.
- **Changed between backup and deletion.** An update comes back as the backup has it.
  A later edit is lost, and a reaction that somebody took back returns. An edit may have
  removed something for a worker's safety, so staff look at every update before anyone
  else does. The same is true of a comment that staff corrected: nothing records such a
  correction, and approving an update shows its comments too. The command and the guide
  tell staff to read them first.
