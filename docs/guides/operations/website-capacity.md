# Website capacity

[`packages/lib/cms/capacity-profile.ts`](../../../packages/lib/cms/capacity-profile.ts) is the one list of limits for Web Studio, publishing and public websites. Read the numbers there. This page explains how to use the list and does not repeat them.

## What the list holds

Each limit has a name, a lane, a unit, a number, the file or database function that enforces it, and the reason for the number:

- `decided`: someone chose the number. The source says where.
- `measured`: a measurement set the number. The entry gives the date, commit, machine and command.
- `inherited`: the code already had the number. The source names the issue that added it. Nobody has measured it for capacity.

The lanes keep different kinds of work apart, so that one cannot be used to excuse another:

| Lane         | Work                                        | Who answers for it                          |
| ------------ | ------------------------------------------- | ------------------------------------------- |
| `public`     | What visitors read and send                 | The owner of the public website             |
| `staff`      | Editing, uploading and publishing           | The owner of Web Studio                     |
| `background` | Clean-up and other work with nobody waiting | The owner of the scheduled job that does it |

Web Studio reads the page tree in batches of up to `studio.listRows` rows, stopping at `studio.sitePages` pages per website. The same page limit applies when someone reorders a whole level.

Web Studio reads up to `folder.treeRows` folders per website and checks for one extra row. At the limit, staff can still use the complete tree and remove folders. If a larger tree already exists, Web Studio asks staff to contact support and refuses to show or change a partial tree.

Page and menu history show up to `history.pageRows` entries at a time. Each summary compares the entry with its previous saved version, even across batches. The service accepts up to `history.protectedVersions` publication times or protected versions for a document. Menu cleanup counts physical rows against `history.batchRows`. It keeps events for one save together and takes an oversized save on its own.

The profile also sets how long to keep page history, how many items can move together between folders, and how much work each dashboard, menu preview, address search and picture check can request.

A website or an organization cannot change a limit. The list names no hosting provider. Provider limits, plans and costs belong to task 9.2 of the `add-web-studio-cms` change.

## What happens at a limit

The place named as owner refuses the work and says what to do. One request is shortened instead: a read of documents by ID that asks for too many rows gets as many as one list may show, because Payload’s own lists ask that way for names. The list supplies the number only. For content limits, saving still works: a person can save a page that is too long, and publishing it is refused with the section to change. The live page and its menu stay as they were.

`withinBudget` treats a missing, negative or endless value as over the limit. A limit must be a positive safe integer. A broken limit admits nothing, even a request for zero.

`budgetLimit` reads a broken limit as 0, so that a page or a job can still load. Ask what 0 would do in the new place:

- If 0 could mean "no limit", "the smallest amount", "skip the check" or "nothing is there", read the number with `requireLimit`. It throws an error that names the limit, and the work does not start.
- If 0 would block urgent work, such as taking a page or picture offline, or would hide something that is live, read the number with `safeLimit`. It uses a fixed number while the limit is broken, never "no limit". `SAFE_LIMITS` in the profile holds these numbers. A test keeps each one equal to the list, so change both. Every limit that a visitor's request reads belongs here. Another test follows the code from the public website and fails if it finds one that is read in another way. That test names the few limits on the way that only staff and clean-up jobs need.
- Otherwise the code must refuse the work at 0.

What people notice while one of these limits is broken:

| Broken limit                                                                                                         | What happens                                                                                                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `studio.dashboardRows`                                                                                               | The dashboard opens. Its three lists say that they could not be read.                                                                                                                                                                                                                                    |
| `studio.listRows`, `studio.sitePages`                                                                                | The page list of a website shows a failed read, not a website without pages. To take a page offline during that time, open it by its link.                                                                                                                                                               |
| `save.editLockSeconds`                                                                                               | Saving a page, menu, form or picture, deleting a page, menu or form and restoring a page fail with a server error. A picture stays too: Studio says that it could not check who is editing it. The words stay in the form. Autosave repeats the save five times, waits longer each time and then pauses. |
| `save.departureMinutes`                                                                                              | Leaving a page works. Old notes about closed editors stay.                                                                                                                                                                                                                                               |
| `save.retryTime`                                                                                                     | The browser waits as long as the server asks, up to one minute.                                                                                                                                                                                                                                          |
| `purge.batchRows`, `purge.leaseSeconds`                                                                              | The picture purge fails before it opens a run or deletes a file.                                                                                                                                                                                                                                         |
| `purge.parallelRuns`                                                                                                 | The same, before the job starts its work.                                                                                                                                                                                                                                                                |
| `publish.reasonCharacters`, `picture.reasonCharacters`                                                               | Pages, menus and pictures can still be taken offline. A reason can be as long as the database allows.                                                                                                                                                                                                    |
| `publish.confirmationRequestTime`, `publish.confirmationRetryTime`, `publish.confirmationTime`                       | The browser still sends a publication or withdrawal, waits for the answer and tries again as usual. It does not say too early that nothing happened.                                                                                                                                                     |
| The limits that a visitor's request reads: `public.…`, `menu.…`, `form.…`, `page.address…` and the sizes of pictures | People who use the website keep seeing what is live: names, texts, pictures, menus, forms and Give buttons. An old address still leads to the new page. Texts and pictures cannot get longer or larger than usual.                                                                                       |

The limits live in the code. To repair a broken one quickly, put the earlier application back.

`cards.items` is safe only because of something else, so keep that in mind when you change the code around it. The field reads 0 as no limit. The check of the section refuses the cards (`apps/admin/src/cms/page-repeaters.ts`).

A few numbers live in two places, because a database function cannot read the list and `packages/auth` and `packages/database` cannot import it. A test compares each pair, so a change to one without the other fails.

## Change a number

1. Change the number in the profile and in every other place that holds it. The tests that compare the pairs name them.
2. Raise `version` by one.
3. Add a migration that sets the default of `public.site_releases.capacity_profile` to the new version. Write a plain number, such as `SET DEFAULT 5`. An expression, such as `5::smallint` or `'5'`, is recorded as 0. Update the matching default in the field-policy manifest.
4. Add the fingerprint of the new version to `tests/unit/cms/capacity-profile.test.ts`. Keep the older lines.
5. Say why in `basis`. For a measured number, add the measurement to `docs/ops/phase-evidence/`.

Before you lower a content limit, check the published pages against it. A live page above the new limit stays live, but nobody can publish it again until it is shorter.

## The version on a release

Each release records the version in force when it was made. An empty version means that the release is older than the profile. A page that moves with its parent also gets the current version, although its content was not checked again.

During a deployment the database can be some minutes ahead of the application. A release made in that time carries the version of the database.

For a completed publication, match the tenant and `intent_id` in the `site_release.published` audit event to the publication intent. Use the event’s `page_release_id` and `navigation_release_id` to read `capacity_profile` on each corresponding release with the same tenant and intent. Use those immutable releases even if a newer version is live. Visitors and signed-in browser sessions cannot read the version.

When recording any operation as capacity evidence, include the exact build and its `CAPACITY_PROFILE.version` from `packages/lib/cms/capacity-profile.ts`. Keep the qualification attachment digest with the deployment evidence. During a rollout record the database version separately. A refusal or an unfinished operation has no release to look up. If the serving build is unknown, mark the application version unknown. The current profile and a later successful retry cannot establish which limits ran.

## The version in the record of an operation

Each operation in this table writes its version into the record it already keeps, in the same transaction. The side whose limits decide writes the number.

| Operation                                                 | Record                                                                               | Field                      | Written by      |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------ | -------------------------- | --------------- |
| Take a page or menu offline, by a person or a restriction | `public.audit_logs`, `site_release.withdrawn`                                        | `details.database_profile` | The database    |
| Repair or replace an old address                          | `public.audit_logs`, `site_address.repaired`, `site_address.replaced`                | `details.database_profile` | The database    |
| Take a picture offline                                    | `public.audit_logs`, `media_asset.contained`                                         | `details.database_profile` | The database    |
| Create or rename a website                                | `public.audit_logs`, `site_created`, `site_identity_updated`                         | `details.database_profile` | The database    |
| Create or change a project                                | `public.audit_logs`, `organization_fund_created`, `organization_fund_updated`        | `details.database_profile` | The database    |
| Prepare a large move                                      | `private.site_branch_preparations`                                                   | `database_profile`         | The database    |
| Upload a picture                                          | `private.cms_media_intakes`, when the upload starts and at each checked step         | `database_profile`         | The database    |
| Prepare an uploaded picture                               | `private.cms_media_intakes`, for the latest attempt                                  | `app_profile`              | The application |
| Purge deleted pictures                                    | `public.media_purge_runs`, when the run finishes                                     | `app_profile`              | The application |
| Change folders                                            | `cms.library_folder_audit`                                                           | `app_profile`              | The application |
| Remove old versions of a page or menu                     | `cms.publish_capacity_audit`, phase `history_cleaned`, only if something was removed | `app_profile`              | The application |

A number is the version when the record was written. An operation that is running while the version changes therefore records the new one. An upload names the version of its last checked step. The version at its start is not kept, although the limits for open uploads and for continuing later were applied then.

In `database_profile`, 0 means that the version could not be read. The operation went on. An empty field means an older record, an earlier application, an upload whose picture is not prepared yet or a purge that did not finish. A purge that stopped halfway can have deleted files. Never fill in old records: nobody knows which limits ran.

`/api/health/migrations` names the version of the running application as `release.capacityProfile`, only to a caller with the protection header. Visitors see no version.

These operations keep no version:

- saving a draft, ordering pages and removing old save receipts
- switching a whole website on or off
- changing the default visibility of an organization or its publication policy
- each step for a web address of its own, from adding it to using it
- closing, hiding or showing a project, pinning it, and changing its code or shortcuts
- allowing a removed version to be shown again
- saving or confirming the answers about a picture, and withdrawing permission to use it
- deleting a picture, although `purge.delayDays` decides when its files go

To use a test run as proof of these records, run the suites on the exact commit against a local PostgreSQL. Only the guard at the top of a suite, which checks that it has a database, may be skipped. A suite without its database address skips everything and passes. Write down the date, the commit, both versions, the command and the number of skipped tests in `docs/ops/phase-evidence/`. The [run of 2 January 2027](../../ops/phase-evidence/2027-01-02_website-capacity-versions.md) is an example.

### Trace a publication attempt

Apply Payload migrations `20270101_000200_publish_capacity` and `20270102_000100_operation_capacity` before rolling out the application. Without the second one, folder changes fail and old history stays. An operator can read `cms.publish_capacity_audit` with the database owner role. The runtime can only append. Filter by `tenant` and `site_id`, then by `request_key` or `intent_id`. Use the resulting `attempt` IDs to retrieve every phase in order of `recorded_at`, including rows written before an intent existed. Leave out rows with the phase `history_cleaned`. They record the removal of old versions and not a publication. For a request without a key, start with the document ID and time.

Each authenticated, in-scope publication with valid input records `started` before publication checks, then `intent` before delivery if it opens an intent. Failure to record either step stops that attempt. A terminal row records `published`, `refused`, `replay` or `unknown`. A missing final row or an unknown outcome calls for checking the Core receipt. A failed final audit write leaves the publication result intact. Every retry has a separate attempt ID, including a replay of an earlier result.

`build` holds the serving commit SHA or null if unavailable. `app_profile` comes from that process. `database_profile` samples the release column default at each event. For the version actually stamped on a release, use the release itself. Keep earlier attempts when a later build succeeds. Rollback refuses to drop recorded evidence.

### Take the migration back

If people cannot take a page offline and the error names `fill_database_profile`, run `rollback_20270357366969_al1416_operation_capacity.sql` first. It removes only the triggers and their function. It keeps every recorded version, and none of them can stop it. If another session holds one of the tables for five seconds, it stops and changes nothing. Run it again. The migration can run again later. Until then, new records of the operations in the table above name no version of the database, and an upload that is already running keeps its last number.

Keep the Payload migration `20270102_000100_operation_capacity` when you put an earlier application back. The earlier application works with it. Going back is refused once a folder change or a removal has recorded its version.

`rollback_20270357366903_al1416_capacity_profile.sql` works only until the first release records a version. After that it refuses and changes nothing, because the version is written once and exists nowhere else. It also refuses a role that may not see every release.

When it refuses, keep the column and repair forward:

1. If the application is the problem, put the earlier application back and leave the database as it is. No application code reads the column.
2. If the limit on open confirmations is the problem, add a new migration that replaces `private.limit_open_publish_intents()` or drops the `publish_intents_open_limit` trigger. Do not touch `capacity_profile`. If the number changes, follow [Change a number](#change-a-number).
3. If the version on new releases is wrong, add a new migration that sets the right default. Leave the versions of earlier releases as they are. Record which releases are affected in the change that corrects it.

## What nobody has measured

The profile describes three sizes of organization: `minimum`, `typical` and `measuredMaximum`. Each lane lists what must be known about each size: the workload, how fast, correct and fresh the answers are, recovery, fairness between organizations, spare room and cost, in ordinary use and in bursts, cold starts and failures. Every result says "not measured". `cohortSupport` therefore answers no for all three. Do not tell a customer that a size is supported until it answers yes.

A yes needs a result from production for every entry, with its target, date, commit, environment, command and number of samples. Each entry is one measurement. For example, the number of pictures, their bytes and their pixels are three entries, and one result cannot fill two of them. A local measurement can help to choose a limit. It never counts as a result for a size.

The visitor limits for loading, response and layout shift are fixed by the D33 contract, for phones and for computers. A profile can set a stricter target. A weaker target, or a result over the fixed limit, never counts as support. These results need field data from real visits, which task 9.3 covers.

### What is still missing

| What is missing                                                           | Who can supply it                                                         |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| The workload of each size, with its distribution, its growth and its date | The product owner, with the design partners                               |
| A target for each outcome                                                 | The product owner                                                         |
| Production results for each entry                                         | Whoever may run the hosted environment (task 9.1 of `add-web-studio-cms`) |
| Loading, response and layout shift from real visits                       | The field measurements of task 9.3                                        |
| The cost of one unit of work                                              | The qualification of the hosting provider in task 9.2                     |

Two targets are decided and not yet in the list: the public search in `openspec/contracts/web-studio-cms.md` and the 15 ms to find the website of an address in `openspec/contracts/multi-site-management.md`. The types in the profile have no field yet for a distribution or for growth.

When these numbers exist, they need a new version, its fingerprint and a migration. Follow [Change a number](#change-a-number). Never fill a gap with an estimate.

See [the local measurements for page size](../../ops/phase-evidence/2026-12-29_website-capacity.md) for how the content limits were chosen.
