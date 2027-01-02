# Tasks

## 1. Step 1: put back what is missing

- [x] 1.1 The command compares one organization in a restored copy with the live
      database, table by table, and writes a plan of the missing ministry updates.
- [x] 1.2 The command puts back the updates that the plan names, with their comments
      and reactions, to wait for review.
- [x] 1.3 The guide says when to use it, what it can't do and what to delete after.
- [x] 1.4 A real-database test restores a backup beside the live database, repairs one
      organization, and shows that every record of the other one is as before.
- [x] 1.5 `verify-files` reads every media file and receipt that one organization's
      records in a restored copy need, from the second copy of stored files. A
      real-database test shows that a missing or changed file fails it.

## 2. More kinds

- [ ] 2.1 Places on the map, views and the settings of Support, when somebody needs
      one of them. Each answers the four questions of the design first.

## 3. Step 2: replace changed records

- [ ] 3.1 Name a real case. Without one, this step is not built.
- [ ] 3.2 The recorded recovery, the status `restoring` and the check in
      `platform.set_tenant_status`.
- [ ] 3.3 The check in the commands of `inventory.md`, by group.
- [ ] 3.4 A donor's stop during a recovery, and the replay of the outside journal
      before the recovery ends.

## 4. Acceptance

- [x] 4.1 `bun run openspec -- validate recover-one-organization --strict` and
      `bun run verify:openspec-deltas` pass.
- [ ] 4.2 The hosted rehearsal of #2683 has run, and the command may reach a hosted
      database.
