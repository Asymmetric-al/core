# Release job

The release job is the only path that migrates a hosted database and the only
path that deploys production. It implements section 7.4 and 7.5 of
[the target architecture](../audits/core-crm-cms-database-target-architecture.md)
and the release-pipeline part of WP1 (issue #2674, slice 1.3).

The [WP11 production bootstrap proposal](production-bootstrap.md) describes a separate, disabled path for an empty candidate. It has no hosted job or authority to move the marker.

**State.** Release 14 serves all three domains (28 December 2026, `40e7203b72`, run 52399606808). It follows release 12 on 17 December and release 13 on 21 December. The [implementation record](../audits/core-crm-cms-database-implementation-record.md#release-14) lists its open checks. See the [release history](#what-still-needs-a-hosted-run). Production still reads development until WP11. Its marker changed to `shared` on 28 December 2026 (run 50877000460). Use ordinary releases only. The separate [preview database rehearsal](#pull-requests-that-carry-a-migration) is active. The Vercel preview for migration pull requests remains deferred. Inngest registration is on.

The [2 December decision](../../openspec/changes/adopt-tenant-owned-domains/design.md) reserves sign-in, callbacks, session cookies, dashboards and signed-in checkout for Core domains. Active organization domains can serve public pages and hand visitors to Core. Public guest giving has a separate opening gate.

## An ordinary release, in order

Follow these steps in order. **14 only** marks the upgrade from release 14. Record the time, result and responsible person for each check. Keep operational evidence private. Stop before pushing if a required check fails or proof is missing. After a push, follow the run through recovery. Never cancel a migration or use GitHub's **Re-run** on a Release run.

**Before**

1. Choose a candidate on `develop`. Compare the changes, migration headers and live callers with the commit in production. List the pending files in order, their rollback dependencies and both target heads. **14 only.** Start from [release 14's heads](#database-contract) and 667 Supabase migrations. Check the complete difference from `40e7203b72`, including other teams' changes. Record the comparison with the accepted requirements and report it to the owner.
2. **14 only.** Before even the disposable rehearsal, [check older deployments and outside readers](#before-upgrading-from-release-14) for each database. Complete the [starting counts](#checks-on-each-database). Do not put the candidate on shared development.
3. [Pin the source branch](production-release.md#standard-path) at the reviewed commit. [Rehearse that commit](#pull-requests-that-carry-a-migration) on disposable preview. Require the database rehearsal pass naming it. **14 only.** Check the ending counts, both heads and the marker there.
4. Run [full preflight in a built checkout](#switching-it-on). After exit 0, open the draft into `production` and verify all six checks at that SHA. Check `release-source-gate` on `pull_request_target`. Require successful CI and CI Integration runs on `pull_request`, including `test-e2e`, `test-e2e-cms`, `test-e2e-data-tools`, `instant-nav` and `e2e-gate`.
5. Compare [Core hosts](#the-core-surface-hosts), [release settings](#what-it-does), [Site presentations](#site-presentations-wp6-rest-pull-request-1) and [deployment prerequisites](deploy-checklist.md#1-pre-deploy). Run the settings check against the live commit. Record the newest restorable backup, its range and the result of an isolated restore. Compare [scheduled runs](#switching-it-on) with capacity. Stop for the owner's decision on any shortfall.
6. Wait for outstanding Release runs. Record the SHA from `git ls-remote origin refs/heads/production`, [the marker and both heads](#database-contract) and [all three live deployment IDs](#if-a-promotion-fails-part-way). Confirm a quiet machine, [authenticated GitHub access and no blockers](production-release.md#release-blockers), and a clean checkout at the chosen SHA.
7. **14 only.** Repeat the checks on shared development immediately before the release, including deployment and reader evidence, counts, settings and the backup. The command pushes automatically after two local passes. Allow for that time and the queue. Keep old builds out of service throughout.
8. When changing the signup handler for FR-114, [check for earlier password forms](#changing-the-signup-form) before the push and again at promotion.

**The run itself**

1. Start [`bun run release:production`](production-release.md#what-the-release-command-enforces) only when cleared. If conditions change before the push, interrupt the command and confirm it and its children have stopped. Check the production SHA. If it moved or the stop is uncertain, check Actions immediately. Follow the Release push run at the chosen SHA. Ordinary pushes skip `owner-approval`.
2. Watch [replay, preflight and migration](#what-it-does). Match starting heads and pending files to the record. Check both ledgers, the gates, the schema fingerprint and both recorded heads. **14 only.** Require the [ending counts and migration checks](#checks-on-each-database). On a stop, use [the failed file's recovery instructions](#if-the-upgrade-stops).
3. Verify the [build plan, staged IDs, health and route probes](#what-it-does) for each selected app. Match each [live promotion](#if-a-promotion-fails-part-way) to its staged ID. With paths off, expect admin, missionary, then donor among selected apps.
4. With [job registration](#what-it-does) enabled, look for `Job functions registered` after an admin build. If recovery skipped a promoted admin and registration is enabled, [dispatch again with `apps: all`](#if-a-promotion-fails-part-way).

**Right after**

1. [Sign in first](#switching-it-on). Check landings, organization, navigation, feeds, sign-out and return on all three domains. Leave unavailable tests open with a named owner. Obtain permission for any test writes or mail.
2. **14 only.** Check [the changed pages](#checks-after-promotion). Keep the [outstanding checks of release 14](../audits/core-crm-cms-database-implementation-record.md#release-14) separate. A later test proves only the version tested.
3. Complete [step 7 checks 2–9](#switching-it-on). Verify [hosts](#the-core-surface-hosts) and [Site counts](#site-presentations-wp6-rest-pull-request-1), both verifier results and the Inngest inventory. Check [Eve access](#switching-it-on) against all four responses in step 7. Leave [email paused](#eve-notices-operators-only-and-no-email-yet-al-2910-20270312004000).

**Within the next days**

1. **14 only.** Finish any outstanding [issuer zones](#gift-dates-in-the-issuers-tax-time-zone-al-2671-fr-01-20270257010000-and-20270257020000). With owner-supplied access, complete both [full giving backfills](#donor-giving-backfill), donors then months, before moving a reader to those totals. Require `coverage: complete` for every organization on each pass.
2. After production proof, [refresh development](#switching-it-on), verify each alias serves its new ID with healthy heads and repeat sign-in there.
3. Review the first cycles and check again the next day. Inspect failed steps even in completed runs, [Giving readiness](#when-a-giving-contract-check-fails-al-695), [posting and receipt queues](#turns-for-due-gifts-and-receipt-files-al-2671-fr-33-20270315010000) and [import purge reports](#import-file-and-staging-purge-al-2671-20270258010000). Leave deletion off.
4. Update the public [implementation record](../audits/core-crm-cms-database-implementation-record.md) with only the run ID, commit, heads, outcomes and open checks. Keep tenant and deployment IDs, counts of people or gifts, backup gaps and setting values private.

## Changing the signup form

Apply this check on each database when moving from the old signup handler
to the one shipped with `20270357366625` (AL-2671, FR-114). Repeat it on
a retry even if the database migration has already committed.

The previous handler could retain a session and save a temporary password
before the person's choice was accepted. The new handler requires the saved
password on a retry. It cannot tell those two passwords apart. Do not
change a password, clear a link or end a session to pass this check.

1. Let people finish on the previous version. Pick a quiet window for
   registration and invitations on the donor, staff and missionary apps.
   Account for every route to the old handler, including old deployments.
   Drain requests in progress and keep new submissions off those handlers
   until all three apps serve the new version. If this cannot be assured,
   defer the upgrade.
2. As the migration role, require zero before the release and immediately
   before promotion. A failed or filtered read stops the release. Record
   only the count and time.

```sql
BEGIN READ ONLY;
SET LOCAL row_security = off;
SELECT count(*) AS earlier_signup_sessions
  FROM public.protected_action_links
 WHERE kind IN ('registration', 'invitation')
   AND status = 'redeemed' AND seal_version = 3
   AND landing_expires_at > pg_catalog.statement_timestamp();
COMMIT;
```

3. The migration checks again while it holds the table lock. If it stops
   with `23514`, this file rolls back. Keep the previous version serving
   the existing forms. If a session appears after migration, hold promotion
   and let it finish on the old version. Recheck before continuing. A link
   that has only been mailed or pressed, a password recovery, a completed
   form and an expired landing do not block this change.

## Release 11 domain preflight and read-back

**The release 11 cutover is complete. Do not repeat the global sign-out. Keep using the host comparison and read-back in step 2.**

1. **Before release**, inventory the assigned domains on the donor, admin and missionary Vercel projects in each target environment. Compare them with the approved Core surface and operations names and the website names and states in `site_domains`. Account for reserved names and deployment aliases. Stop for an unknown assignment, unproved ownership or a DNS mismatch. Confirm inactive and unregistered organization names return 404. Keep onboarding closed for every organization, including operators.
2. **Before starting the production release**, verify the presence and server-only scope of `SUPABASE_SECRET_KEY` on all three projects without reading its value into the log. Keep `CORE_SERVE_UNDER_PATHS` off and the provider's “Password changed” notification off. Compare the configured app origins with the approved environment inventory. The migration `20261212010100_n5_2_core_link_hosts.sql` creates an empty mapping table, and the release fills it: `migrate` takes the three production hosts from `scripts/release/core-surface-hosts.json`, refuses a missing or invalid entry before it migrates anything, writes the three rows right after `supabase db push` and reads them back. Unless the table then holds exactly those three pairs, and the `donor_account_zone` of the entry or no zone if it names none, `release-database` fails and `release-deploy`, which needs it, never starts ([The Core surface hosts](#the-core-surface-hosts)). The operator still checks two things. Before the push, compare the file's `production` entry with the production domains assigned to the donor, admin and missionary Vercel projects: the step can only check the form of a name, not that it is the right one. After the release, read the mapping back with this read-only check:

   ```sql
   SELECT surface, host, account_zone FROM private.core_surface_hosts ORDER BY surface;
   ```

   Require exactly one row for each of `donor_account`, `staff` and `missionary`, each equal to the file's `production` entry. `account_zone` is empty unless that entry names `donor_account_zone`; then the `donor_account` row holds it. A missing or mismatched pair fails the check.

3. **Immediately after the build containing #2927 has been promoted on all three apps**, the release owner performs the global sign-out. This revokes pre-release sessions, including those issued while the old cookie behavior was still serving traffic.
4. **After Release 11 succeeds**, record the Release run ID and time, migration head, deployed commit from each app, and redacted surface-to-host comparison. Count active organization names from the hosted inventory. Check a public page and its handoff, confirm any return stays on a public page of the same organization, and verify organization names refuse callbacks and session issuance or refresh. Inspect response headers for absence of session `Set-Cookie`. Check protected doorway headers and Core-only link destinations, the staff/missionary tenant and assignment scope, and the donor portal’s ambiguous-membership refusal.
5. Record guest giving and receipt-file rendering as off and record the public release flag against its separate approval. Keep a failed or unobserved check open. Use the [partial-promotion procedure](#if-a-promotion-fails-part-way) for an interrupted release. Enter hosted results in the implementation record only after the release executes.

## Before upgrading from release 14

The [change to direct reads](../../supabase/migrations/20270357366598_al2671_close_direct_reads.sql) (#3859) needs two proofs. A merge proves neither. Check preview before its rehearsal and the shared database before the production push. Record the evidence for each separately. Stop if either proof is incomplete.

### Wait for older builds and pages

1. Match the serving ID and commit from health to the deployment on each domain. Verify that `1059bafe55` (#3747) is an ancestor of every serving commit and no later change restored the old reads. Check the admin job registration and sync. Include old workers, delayed retries, pinned runs and outside schedules.
2. Inventory all deployments and aliases on all three projects, including previews, branches, staged and queued builds, protected and generated addresses and shared development. Establish which database each can reach. A protected address or one without an alias can still serve someone. Retire incompatible targets or prove they can no longer serve. Treat unknowns as a stop.
3. For each project, read the current and earlier Skew Protection settings. Wait the longest applicable pin lifetime from the **last possible response from an incompatible build**, unless the target is proved unable to serve. Check cached pages, active sessions, direct links and work in flight separately. Check the logs by deployment. No traffic alone proves nothing.
4. The first reading gave 12 hours on all three projects. Production changed at 22:50 UTC on 28 December 2026. Shared development changed last, at 04:12:24 UTC on 29 December. That puts the earliest application on the shared database at **16:12:24 UTC on 29 December 2026**, subject to both proofs. Recalculate for any later response or longer lifetime.

### Check for outside readers

Before running the migration's own check, capture the statement and function counters without resetting them. Repeat just before the push. Check the six retired functions, 16 columns across seven tables, both policies and the pledge reader's changed result. Include reads of all columns, views, embedded rows and consumers that use column positions. A call of the surviving reader alone is expected.

- Record the time covered, tracking settings, resets, evictions and unreadable entries. A missing count is unknown. Distinguish checks and internal work from real callers. A shared role or a cumulative counter cannot establish who called or when.
- Verify continuous API logs for seven full days ending at the check. Count every method and status for REST, RPC and GraphQL in intervals below the result limit. Separate calls before and after release 14. Account for every match. Inspect database logs too. Obtain equivalent evidence for gaps.
- Ask the owners of reports, direct connections, integrations and scheduled jobs, including monthly and dormant ones, to confirm that they have moved. Logs alone cannot cover these. Require **zero unresolved incompatible callers**. Keep the evidence private.

### Checks on each database

Before rehearsal and again before the push, record these readings for both targets. Compare each with its actual starting version. Check the result again on each target after migration. Preview can already contain a change from another rehearsal. Only preview may be rebuilt.

- **Flat page inventory (#1354, #1355).** Before the first address or page tree migration, pause writes and run the [Web Studio page inventory](../guides/development/web-studio-runbook.md#page-inventory-before-the-tree-upgrade) on each existing flat store. Keep the full private report for comparison after migration. Check the totals before proceeding.
  - Exit 0 permits the upgrade. Links in drafts, menus and live releases never block it. Drafts with missing, invalid or reserved addresses and draft conflicts in closed organizations are listed only. Review them and unmatched links separately. Keep unassigned history as recorded. Never edit past releases.
  - Exit 1 blocks the upgrade. Use the guide's table for each address in `blocking`. Resolve competing drafts and claims on past addresses in open organizations. Correct static and legacy owners. Have the data owner reconcile missing or conflicting pages, versions, sites, languages and live releases, including live releases in closed organizations. Rerun with writes paused.
  - Stop on exit 2 or mismatched totals. Check the target, flat schema, read access and input file. Use the pre-upgrade backup if migration has started. If output is too large, arrange a complete read. Never approve a partial inventory.
- **Ledgers and Sites.** Start shared at the [recorded heads](#database-contract). On shared, subtract 667 from the number of forward files in the candidate to get the pending Supabase count. On `develop` at `abbbdb0a95` four Payload migrations are new since release 14: `20261228_151623_save_receipts` (#4163), `20261228_212910_al1353_articles`, `20261229_025838_page_forms` and `20261229_030000_page_tree`. Compare the candidate for later ones. Afterwards match both ledgers to every source file, both heads to the candidate, and the marker to `disposable` on preview or `shared` on development. Compare Sites with their presentations and require none missing or mismatched. Check that `cms_runtime` can read `cms.save_receipts`.
- **Giving readers.** Run the read-only check between `Check begins` and `Check ends` in `20270357366598`. Require false before first application and true afterwards. Run both reader checks against the candidate, `bun run verify:data-boundary` and `bun run verify:wp5-column-references`.
- **People (#4164).** Before `20270357366596`, require `SELECT count(*) FROM public.crm_audit_events` to return zero. Count staged donor rows with a value over 200 characters containing U+200C or U+200D. Resolve any matches before proceeding. A previously checked import that stops with `invalid_staged_row` needs review, not a blind retry. Follow [the name migration](../../supabase/migrations/20270357366597_al620_name_joiners.sql) before stopping the batch. Stopping can take back earlier rows. Examine every outcome and submit only unapplied rows with corrected names. The People team owns the later check of previously stored names.
- **Settings.** Keep the switches for public sites, guest giving, private uploads, receipt files, settlement, books and both deletions off. Keep payments in test mode. Check for enabled, unpaused Eve email channels before and after. Require none.

```sql
SELECT count(*) FROM public.eve_notification_channel_configs
 WHERE channel = 'email' AND enabled AND NOT paused;

SELECT count(*) FROM private.import_rows AS r
 WHERE r.kind = 'donor'
   AND EXISTS (SELECT 1 FROM pg_catalog.jsonb_each_text(r.payload) AS v(key, value)
                WHERE pg_catalog.char_length(v.value) > 200 AND v.value ~ E'[\u200C\u200D]');
```

Before the database job, count online gifts already posted. Expect zero.

```sql
SELECT count(*) FROM public.posted_gifts WHERE posting_kind = 'online_intake';
```

If there are any, compare each current total with the original payment including any covered fee, less confirmed refunds and lost disputes. Reconcile any excess before proceeding. Keep online corrections paused from migration until the new Mission Control is live and staff have reloaded the page.

Check for callers of the old `POST /api/admin/contributions/relink` route before dropping the five-argument function. Release 14 still exposes that route, although its Contributions screen uses the six-argument public wrapper. Move direct clients to the confirmed action at `/api/admin/contribution-operations/actions` and drain pending calls. A direct request to the old route after migration fails without changing the donor. Never supply confirmation on a caller's behalf.

Check the current definition, owner and grants of `authz.assignment_capabilities(uuid)` against the last deployed version before the database job. Reconcile any difference before replacing the function. While the release 14 admin app is still serving, Finance may see a refund or approval action that the old app refuses. Reload Mission Control after promotion and verify the result before retrying.

Count organizations by `ownership_mode` in `public.contribution_approval_policies` before and after. Compare the count in the header of `unchosen_approval_mode` with the number moved to one approver. Afterwards its check must return zero. Chosen policies and waiting requests must be unchanged. Compare the body, owner and grants of `authz.assignment_capabilities(uuid)` with the Finance migration at its place in the sequence, including any earlier change in this release. Two later files replace the body again, `20270357366768` and `20270357366789`. At the end of the upgrade the body is the one from `20270357366789`, or from a later file in the candidate.

Before the donor address migration, read the surface mapping with this query. An earlier database can lack the zone column. Once the migration has run, read `account_zone` directly as in the post-release check and confirm that the column exists.

```sql
SELECT h.surface, h.host, pg_catalog.to_jsonb(h)->>'account_zone' AS account_zone
FROM private.core_surface_hosts AS h ORDER BY h.surface;
```

Leave `DONOR_ACCOUNT_ZONE` unset across all environments and overrides, and omit `donor_account_zone` from the release configuration. Check for an empty database zone wherever the column exists. After migration require one current label per organization and no zone. The shared address still serves donors. Make no DNS or sign-in changes.

Count separate donor logins wherever the table exists. Require zero before and after. Move no accounts. The [environment guide](environments.md) covers the later switch. Once a separate login is bound, keep the zone and login mapping and repair forward, even after returning a moved account.

### If the upgrade stops

Check the failed step, the actual serving IDs and both ledgers. A timeout can follow a successful promotion. For each file compare its read-only header check with its ledger row. If it committed and cannot run twice, use [the missing ledger row procedure](#if-the-migration-committed-but-its-ledger-row-is-missing). Never edit a head or replay a committed file on a guess. After a confirmed rollback, clear the cause. Wait for the run to finish, verify the production head and use a fresh [dispatch](#dispatched-operations) for the remaining work. A change to code needs another reviewed release.

Reverse newest first across the whole release, not only within a row. Later files replace functions of earlier ones. Some rollbacks check for this and stop. Others overwrite the later definition without a warning, so the order matters. Each file's own conditions apply. If one refuses, find the cause. Correct the order or wait where that is the cause. Otherwise repair forward. The table does not list every file. For any other, follow its header and its rollback file.

| Files in migration order within each change                                                                                              | What a stop means                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Notes and support search, `20270357366584` and `20270357366585`                                                                          | Neither can run twice after commit. For a reviewed reversal follow the [notes and search order](#rollback-order-for-crm-notes-and-search).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Payment history, `20270357366587` to `20270357366591`                                                                                    | An interrupted concurrent build can leave an invalid index. The first four files clear it on retry. Require each index valid before counting it as applied. The reader change cannot run twice. Reverse readers before indexes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Refunds and disputes, `20270357366593`                                                                                                   | A committed file stops on a duplicate trigger. Check the header before dispatch. A reversal leaves returned messages in their turns. Correct booked money through the ledger.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| People, `20270357366594` to `20270357366597`                                                                                             | Only the second can run twice. On `55000` in the third, preserve the history and prepare a forward data migration. The last checks seven functions. Reconcile any unexpected definition before retrying. Reverse newest first only before the first write, or repair forward.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Giving readers, `20270357366598`                                                                                                         | Five seconds is the wait per lock. A timeout rolls back this file. A definition mismatch needs review of the pledge reader, owner, settings, grants and both policies. Rehearse both directions again. The unchanged file can run twice. After commit keep all apps at release 14 or later.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Import files, `20270357366599`                                                                                                           | A second application stops at table creation. Check for `public.imports_migration_uploads`. Roll back the app first. Reverse only before the first upload is recorded. After that, repair forward.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Support assignments, `20270357366653`                                                                                                    | A second application stops at table creation. Check for `authz.assignment_support_grants`. Roll back the app, then the Finance capability change before this file, in the order of the row on approvals. The rollback refuses if any participant, end or grant row exists.                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Payload save receipts, `20261228_151623_save_receipts`                                                                                   | Cannot run twice after commit. Check the Payload ledger and table before recovery. Leave the table for older apps. Down would delete receipts. Check Menus before resubmitting an open form after an app rollback.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Payload articles, page forms and page tree, `20261228_212910_al1353_articles`, `20261229_025838_page_forms`, `20261229_030000_page_tree` | None can run twice after commit, and none has a header check. Check the Payload ledger and the new columns, tables and enum values first. Leave them in place for older apps and repair forward. Down for articles refuses while an article, article date or template detail exists. Down for forms refuses while a form or a saved placement exists. Down for the page tree refuses while a page has a parent, but it drops the parents kept in saved versions and does not restore renamed addresses.                                                                                                                                                                                                                   |
| Imported claims, `20270357366623`, `20270357366624`, `20270357366625`                                                                    | Retry an interrupted concurrent index build and verify validity. The claim and registration files cannot run twice. Repair forward if `private.import_address_confirmations` has any rows or any `public.protected_action_links.names_giving_history` is true, even after withdrawal or use. The registration rollback also refuses while an unfinished sign-up can still resume. Otherwise roll back the app, then reverse registration, claim and index before People. Claims and audit rows stay.                                                                                                                                                                                                                      |
| Donor addresses, `20270357366720`, `20270357366721`, `20270357366722`, `20270357366723`                                                  | Names, links and addresses cannot run twice. Reconcile a changed function before proceeding. Validation can repeat. Roll back the app first, then reverse addresses, links and names before imported claims. Keep labels and repeat validation on reapplication.                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Sign-in by mail, `20270357366765`, `20270357366766`                                                                                      | The first file checks the definitions it replaces and cannot run twice. Validation can repeat. Roll back the donor app first, then reverse sign-in before addresses and links. Open codes and links end. Wider mail checks stay. Repeat validation on reapplication. Checkout adds no migration.                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Separate logins and moves, `20270357366799`, `20270357366800`, `20270357366801`, `20270357366802`                                        | Only move validation can repeat after commit. Investigate a zone lock timeout or refusal before dispatch. Keep any bound login working. Resolve reservations, moves and dependencies before a reviewed reversal, in reverse order. Reverse the last two files before the inbox cover or Support replies, as the [environment guide](environments.md#move-existing-donor-accounts) says.                                                                                                                                                                                                                                                                                                                                   |
| Missionary support, `20270357366694`, `20270357366695`                                                                                   | Both files stop on a second run. Roll back the app before the checkout default, then the named giver readers. A reversal cannot recall names already seen.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Payment confirmation, `20270357366693`                                                                                                   | A second run stops on the existing function. Check the function with the header query before retrying. Roll back the app first. Removing the reader cannot undo collection, so reconcile uncertain donor attempts without paying again.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Contributions, `20270357366754`, `20270357366755`, `20270357366756`, `20270357366757`, `20270357366758`                                  | The receipt, fund, preview and reviewed correction files can repeat. The combined online limit and CRM anonymity file cannot. Roll back the app first, then reverse the files newest first. Preserve issued receipts and completed corrections and refunds.                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Approval and donor changes, `20270357366717`, `20270357366718`, `20270357366719`                                                         | The relink file cannot repeat. Keep the six-argument public wrapper for the release 14 screen. The five-argument command is removed. The default file can repeat with no effect once applied. The Finance file can repeat only on the expected definition, owner and grants. On a mismatch reconcile preceding capability changes first. Roll back the app first, then reverse Finance, default (no data change) and relink. Before the Finance file, undo `20270357366792`, `20270357366791`, `20270357366790` and `20270357366789`, then `20270357366768`. `20270357366768` and `20270357366789` replace the same function, and the other three build on `20270357366789`. Change a saved rule by an explicit decision. |

### Checks after promotion

- Leave live People imports disconnected. Keep Data Tools retention in report-only mode. Confirm that `workflow-chunk-continuation` serves the `import_file` handler and `workflow-dispatch-recovery-scan` runs every 30 minutes. A report of due items does not prove deletion.

- Check notes, author and restriction marks on a person's timeline, support search without accents, Web Studio and the giving reports. In an approved test environment, save a page twice with the same request and require one version. Check the stopped payment work and verify a released refund is booked once.
- Check donor history, Monthly gifts and pagination or a genuine empty state. Check Wallet for a single matching donor. Inspect the stop control on an eligible gift without submitting. Leave missing proof open. Check missionary Partners and pledges.
- After each verified issuer zone is saved, check for missing zones, undated gifts and [future gifts](#import-explanations-and-gifts-dated-in-the-future-al-2671-20270357338000) before resuming affected imports. Test an automatic reply and a delivery failure with permission in a controlled mailbox. Require the follow-up to stay in place.
- In an authorized test import check confirmation, no bulk mail, a one-use claim and withdrawal. A new registration link names both purposes. An earlier link finishes registration alone.
- Verify that mail and sign-in still use the shared donor address and the account address lookup remains unavailable.
- Check named, anonymous and restricted gifts in Partners and Analytics. After a failed refresh exhausts its retries, Partners and monthly gifts must show no older names.
- In an isolated test checkout, wait for recorded collection before the thank-you message. Check again and reload without starting another payment.
- Reload any Contributions page left open across the release. Check receipt states, remaining amounts by fund and the effect on the donor before confirmation. Change the inputs and require a new confirmation. Cancel before submitting.
- Check the default of one approver, a chosen policy and the starter Finance role. While versions overlap, an older page can show a Finance action and then refuse it. An older request to change a donor can also fail. A correction above the remaining online payment returns `P2671`. The older page may suggest retrying. These refusals leave the gift unchanged. Check the payment limit on the new page before submitting a correction. Reload after promotion. Do not roll the admin app back alone. Provider actions and policy settings stay with administrators.

## Before upgrading from release 13

Release 14 completed this upgrade on 28 December 2026. The [monthly gifts exception](../adr/0226-one-release-job-environment-marker-and-repair-not-reset.md#2026-12-28-one-accepted-gap-in-the-upgrade-from-release-13-al-2671) ended when the donor app went live. It gives no permission for a later upgrade.

## Batch tenant keys, donor key, and donation outbox preflight

**Completed in release 11. Skip these one-time checks on a database already at that release or later.**

For an existing database, run these read-only checks before the push to
`production` or manual dispatch that will first apply the migrations.
The push starts the release automatically.

Before `20270205010000`, which gives no receipt file to a gift whose ledger disagrees with its receipt facts, run the two read-only receipt-file census queries below on the `postgres` connection the release job uses ([Connecting as the job does](#connecting-as-the-job-does)), because `private.current_receipt_source` can be called by its owner (`postgres`) only. First count receipt heads by organization and decision:

```sql
SELECT g.tenant_id, s.decision, count(*) AS heads
FROM public.posted_gifts g
CROSS JOIN LATERAL private.current_receipt_source(g.tenant_id, g.id) s
GROUP BY 1, 2
ORDER BY 1, 2;
```

If any organization has a non-zero `inconsistent` count, list the organization id and gift id of every `inconsistent` head (no donor, amount or other personal data) and review every listed gift before the release:

```sql
SELECT g.tenant_id, g.id
FROM public.posted_gifts g
CROSS JOIN LATERAL private.current_receipt_source(g.tenant_id, g.id) s
WHERE s.decision = 'inconsistent'
ORDER BY g.tenant_id, g.id
LIMIT 100;
```

If 100 rows return, page through the rest by adding `AND (g.tenant_id, g.id) > ('<last tenant_id>'::uuid, '<last id>'::uuid)` to the `WHERE` clause with the last row's values and repeating until fewer than 100 rows return.

On a database whose migration head is still before `20270172010000` (which creates `private.current_receipt_source`), these queries cannot run before the release: PostgreSQL rejects them with `ERROR: function private.current_receipt_source(uuid, uuid) does not exist` (`42883`), or with `ERROR: relation "public.posted_gifts" does not exist` (`42P01`) when the head is also before `20261130051000`. Applying `20270205010000` changes or removes no stored receipt-file row or object itself (it only changes what later claims, finishes and holds admit), and while receipt-file rendering is off (`RECEIPT_FILE_RENDERING_ENABLED` unset or `false`, or DocRaptor not configured with `PDF_STUDIO_DOCRAPTOR_MODE=production`), the half-hourly `receipt-file-schedule` job calls `public.gift_receipt_file_hold()` only and claims or renders nothing. On such a database, run both census queries right after the release, before receipt-file rendering is switched on, and review every listed `inconsistent` gift then.

Before `20270152010000`–`20270152020000`, count cross-tenant mismatches across
all ten batch-key child-to-parent foreign-key pairs. Expect `0` mismatches for
every constraint. If any count is above zero, stop and reconcile those rows out
of band before dispatching the release (otherwise `20270152010000` commits the
ten composite keys `NOT VALID` and `20270152020000` fails validation with
`23503`).

```sql
SELECT constraint_name, mismatches
FROM (
  SELECT 'contribution_operation_batch_items_batch_id_fkey' AS constraint_name,
         count(*) AS mismatches
  FROM public.contribution_operation_batch_items c
  LEFT JOIN public.contribution_operation_batches p ON p.id = c.batch_id
  WHERE c.tenant_id IS NOT NULL
    AND c.batch_id IS NOT NULL
    AND p.tenant_id IS DISTINCT FROM c.tenant_id
  UNION ALL
  SELECT 'contribution_operation_batch_items_donation_id_fkey',
         count(*)
  FROM public.contribution_operation_batch_items c
  LEFT JOIN public.donations p ON p.id = c.donation_id
  WHERE c.tenant_id IS NOT NULL
    AND c.donation_id IS NOT NULL
    AND p.tenant_id IS DISTINCT FROM c.tenant_id
  UNION ALL
  SELECT 'contribution_operation_batch_items_staged_gift_id_fkey',
         count(*)
  FROM public.contribution_operation_batch_items c
  LEFT JOIN public.staged_gifts p ON p.id = c.staged_gift_id
  WHERE c.tenant_id IS NOT NULL
    AND c.staged_gift_id IS NOT NULL
    AND p.tenant_id IS DISTINCT FROM c.tenant_id
  UNION ALL
  SELECT 'contribution_operation_batch_item_operation_audit_event_id_fkey',
         count(*)
  FROM public.contribution_operation_batch_items c
  LEFT JOIN public.contribution_operation_audit_events p ON p.id = c.operation_audit_event_id
  WHERE c.tenant_id IS NOT NULL
    AND c.operation_audit_event_id IS NOT NULL
    AND p.tenant_id IS DISTINCT FROM c.tenant_id
  UNION ALL
  SELECT 'contribution_operation_batch_items_task_id_fkey',
         count(*)
  FROM public.contribution_operation_batch_items c
  LEFT JOIN public.mission_control_tasks p ON p.id = c.task_id
  WHERE c.tenant_id IS NOT NULL
    AND c.task_id IS NOT NULL
    AND p.tenant_id IS DISTINCT FROM c.tenant_id
  UNION ALL
  SELECT 'contribution_operation_batches_activity_audit_event_id_fkey',
         count(*)
  FROM public.contribution_operation_batches c
  LEFT JOIN public.contribution_operation_audit_events p ON p.id = c.activity_audit_event_id
  WHERE c.tenant_id IS NOT NULL
    AND c.activity_audit_event_id IS NOT NULL
    AND p.tenant_id IS DISTINCT FROM c.tenant_id
  UNION ALL
  SELECT 'contribution_operation_audit_events_donor_id_fkey',
         count(*)
  FROM public.contribution_operation_audit_events c
  LEFT JOIN public.donors p ON p.id = c.donor_id
  WHERE c.tenant_id IS NOT NULL
    AND c.donor_id IS NOT NULL
    AND p.tenant_id IS DISTINCT FROM c.tenant_id
  UNION ALL
  SELECT 'contribution_notification_events_email_send_log_id_fkey',
         count(*)
  FROM public.contribution_notification_events c
  LEFT JOIN public.email_send_logs p ON p.id = c.email_send_log_id
  WHERE c.tenant_id IS NOT NULL
    AND c.email_send_log_id IS NOT NULL
    AND p.tenant_id IS DISTINCT FROM c.tenant_id
  UNION ALL
  SELECT 'follower_requests_donor_id_fkey',
         count(*)
  FROM public.follower_requests c
  LEFT JOIN public.donors p ON p.id = c.donor_id
  WHERE c.tenant_id IS NOT NULL
    AND c.donor_id IS NOT NULL
    AND p.tenant_id IS DISTINCT FROM c.tenant_id
  UNION ALL
  SELECT 'support_bulk_move_operations_retry_of_fkey',
         count(*)
  FROM public.support_bulk_move_operations c
  LEFT JOIN public.support_bulk_move_operations p ON p.id = c.retry_of
  WHERE c.tenant_id IS NOT NULL
    AND c.retry_of IS NOT NULL
    AND p.tenant_id IS DISTINCT FROM c.tenant_id
) AS preflight
ORDER BY constraint_name;
```

Before `20270155010000`, count donor groups that would fail the unique index
build. Expect zero. If any exist, stop for a decision on those records.
Do not merge or remove donors in the release job.

```sql
SELECT count(*) AS duplicate_donor_groups
FROM (
  SELECT tenant_id, party_id
  FROM public.donors
  GROUP BY tenant_id, party_id
  HAVING count(*) > 1
) AS duplicates;
```

Before `20270157020000`, drain readers, writers and workers on both tables.
Check for outstanding locks, including those held by maintenance sessions.
Wait for vacuum or autovacuum on either table to finish. Leave maintenance
enabled. An unrelated vacuum elsewhere can continue.

```sql
SELECT relation::regclass AS target, mode, granted, pid
FROM pg_catalog.pg_locks
WHERE database = (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database())
  AND locktype = 'relation'
  AND relation IN ('public.donations'::regclass, 'public.donation_saga_outbox'::regclass);
```

Expect no rows. Keep the interval quiet through the swap. A new lock can
still arrive after the check. The swap uses `NOWAIT` and the separate
validation in `20270157020100` has a 500 ms lock timeout. A vacuum on the
outbox can delay validation even after the swap commits.

If a lock is unavailable (`55P03`) or validation is canceled (`57014`),
stop and compare both ledger entries with the catalog checks in the two
migration headers. Resolve lock contention or investigate the cancellation
before a fresh dispatch. If validation reached its five-minute statement
timeout, check the scan duration and load before retrying. If only the swap
committed and its ledger entry is present, resume at validation. Never
repeat the swap to retry validation. For a missing entry, follow
[the ledger recovery procedure](#if-the-migration-committed-but-its-ledger-row-is-missing).
Stop on drift or uncertain results.

## What it does

`.github/workflows/release.yml` runs on every push to `production` and on
manual dispatch from `production`; every job refuses any branch other than
`production`, so `release.yml` cannot rehearse an unreleased commit on
`develop`. To rehearse an unreleased branch head (including `develop`'s tip or a release
candidate branch when no recent pull request carries a migration), dispatch
`.github/workflows/qa-smoke-preview-deploy.yml` with `commit_sha` (a full
40-character commit SHA at the head of a branch in `Asymmetric-al/core`;
fork-only, unbranched, and older non-head commits are refused); migration pull
requests also get the same `preview-database` job automatically once labelled
`qa:smoke`
([Pull requests that carry a migration](#pull-requests-that-carry-a-migration)).
One release runs at a time per database and none is ever cancelled.

Do not cancel a run by hand while its step **Migrate** runs. A migration file
that commits its own transaction with `COMMIT` (at the end of the file or
before a trailing `pg_notify`) is recorded in the ledger by the CLI only
afterwards, so a run that is cancelled or lost between the two leaves that
file applied and not recorded, and the next run applies it again (see
[If the migration committed but its ledger row is missing](#if-the-migration-committed-but-its-ledger-row-is-missing)).

1. **Replay.** The workflow sets `REPLAY_DATABASE_URL` explicitly to the job's empty local `release_replay` database. Both migration runners and the fingerprint capture use that address. If any of these steps fails, the workflow skips the first rebuild; do not run it separately after a failed replay.
   Every migration is applied to an empty Postgres in the job
   (`scripts/verify/supabase-migrations.mjs --hosted-defaults`, then the
   Payload migrations), and its schema fingerprint is captured
   (`scripts/release/schema-fingerprint.mjs`). Before the first migration the
   replay gives `postgres` the default privileges hosted Supabase gives it in
   `public` (`scripts/sql/hosted-default-privileges.sql`, the one copy of the
   platform's defaults, which
   both rebuilds put back before their reset, see
   [What a reset keeps of the default privileges](#what-a-reset-keeps-of-the-default-privileges),
   and the real-stack privileges harness reads too). The compatibility
   bootstrap's SELECT on tables for `service_role` is not one of them: it
   is the plain replay's own minimal grant, without which the chain does
   not apply on plain Postgres. Without the platform's defaults every table,
   sequence and function the chain creates has another access list than on
   the hosted target, and step 4 stops every hosted release, as it stopped the
   first hosted run (WP1.6). When a pull request changes one of its listed
   paths, the Local Supabase Stack workflow checks that such a replay
   fingerprints exactly as the image the pinned CLI starts. It is not a
   required check, and it compares with that image, not with hosted: a
   change of the defaults on hosted is caught by step 4's gates.
2. **Preflight** (`scripts/release/release-database.mjs`, first part of
   `migrate`). Before it reads the database, `migrate` refuses a release
   environment without a reviewed entry in
   `scripts/release/core-surface-hosts.json` (see
   [The Core surface hosts](#the-core-surface-hosts)). The connection must address the configured Supabase project as
   `postgres`, over TLS, and never a project its environment refuses: the
   production environment refuses the preview project
   (`btewedpsxwsjczvmegby`, the production-named project, until WP11), and
   the preview environment refuses development. The database must have the release
   health function and an environment marker. Both migration ledgers are
   compared with source: a pending migration older than the database head is
   out of order, and an applied migration that source does not have is drift.
   Either stops the release before anything is migrated or deployed.
   **So the order of migration dates must be the order of merge**
   (`scripts/release/migration-heads.mjs`). A migration dated before the
   database's head, merged after that head was applied, stops every release
   at this step until it is re-dated. A branch whose migrations are dated
   before those of a branch that merges first re-dates them before it merges;
   WP2a's branch does so, with a guard test.
   Where `cms.site_presentations` exists, preflight also refuses a Site
   presentation with no Site in `public.sites`, or under another tenant than
   its Site's, naming each, before anything is migrated (see
   [Site presentations](#site-presentations-wp6-rest-pull-request-1)).
3. **Migrate.** After `supabase db push` (pinned CLI), production writes and
   reads back the Core surface hosts. Preview logs its reviewed no-host
   disposition and skips the host table (see
   [The Core surface hosts](#the-core-surface-hosts)). Next the two CMS role
   passwords are made those of the job's secrets (plan 7.5: after the role
   migration; see [The CMS role passwords](#the-cms-role-passwords)), then
   the Payload migrations run as `cms_owner` through
   `scripts/cms/run-payload-command.mjs`, with the `cms_owner` login in
   `PAYLOAD_MIGRATION_DATABASE_URI`: the only source that runner accepts for a
   hosted database, set in this step and nowhere else. That login uses
   `sslmode=verify-full` against the project's CA (`RELEASE_DATABASE_SSL_CA`,
   handed to Payload as `PAYLOAD_DATABASE_SSL_CA`): node-postgres reads
   `sslmode=require` as full verification against Node's own CA store, which
   does not hold Supabase's CA. Every other connection the job opens checks
   the database's certificate against the same CA (see
   [The database's certificate](#the-databases-certificate)). Both ledgers
   must then hold every source migration. Neither the Supabase CLI nor
   Payload's migrations inherit a `RELEASE_*` variable, and the Supabase CLI
   gets the database password in
   `PGPASSWORD`, never on its command line (the pinned CLI, 2.121.0, reads it
   for a `--db-url` that carries none). The job installs that CLI with
   `supabase/setup-cli`, the version read from `scripts/supabase-cli.mjs` (the
   repository's one pin), and runs only it: the wrapper, under
   `SUPABASE_CLI_FORCE_PINNED=1`, never fetches a CLI and stops if the one on
   the `PATH` reports another version. `npx supabase@<pin>` run inside the
   repository stops on the root `package.json`'s `overrides` (npm
   `EOVERRIDE`); the wrapper's local fallback gives npm an empty project
   outside the repository instead.
   Before `db push` the step refuses when the Site presentation sweep could
   not start (no `RELEASE_CMS_RUNTIME_PASSWORD`, a `cms_runtime` address the
   target check refuses, no CA); after both ledgers are checked, the sweep
   gives every Site without a presentation its one presentation (see
   [Site presentations](#site-presentations-wp6-rest-pull-request-1)).
   **When `db push` stops part way.** Pinned `supabase@2.121.0`
   (`@effect/sql-pg`) runs `RESET ALL`, executes each split statement of a
   migration file individually over `exec_simple_query` with no outer
   transaction wrapper, and writes `supabase_migrations.schema_migrations` in a
   separate extended-protocol `INSERT` transaction afterwards. A file wrapped in
   its own `BEGIN ... COMMIT` rolls back atomically on a SQL error, while a stop
   between `COMMIT` (or a standalone concurrent statement) and the separate
   ledger `INSERT` can leave committed changes without a ledger row. Earlier
   migrations stay applied and later ones do not run.
   The step then reads the Supabase ledger and stops. After
   `Supabase migrations failed (exit N).` its message says only what the
   ledger holds: how many of the release's Supabase migrations it holds
   (none, some, all, or all already before the push), its head, and the
   first migration of the release it does not hold. The ledger cannot show
   that `db push` attempted that file, or why the push failed; the error
   above the message says that. The message then says that nothing after
   the push ran: not the Core surface hosts, the CMS role passwords,
   Payload's migrations, the gates, the heads or the deployment. A file
   missing from the ledger may still have committed (a file that commits
   its own transaction, see
   [If the migration committed but its ledger row is missing](#if-the-migration-committed-but-its-ledger-row-is-missing)).
   So where the message names a first migration the ledger does not hold,
   run that migration's committed-check before a fresh dispatch: if it
   committed, repair its ledger row as that section says and do not run
   the file again. Only once the check shows that the migration rolled
   back, fix what the error names (the migration, or the data it refuses).
   Then start a fresh dispatch from branch `production` (operation
   `release`), not GitHub's Re-run; `db push` resumes at the first
   migration the ledger does not hold. Where the ledger holds every
   migration of the release, fix what the error names and dispatch again.
   If the ledger cannot be read after the failed push, the step names the
   failed operation, including an existence check. The next sentence is
   “The database refused the read.” for insufficient privileges,
   “The connection failed.” for a connection failure, “The read timed out.”
   for a recognized timeout, or “The read failed.” for other errors.
   An unsuccessful check leaves the ledger head unknown. Read
   `supabase_migrations.schema_migrations`, then run the
   committed-check of the first migration of the release it does not hold,
   as above, before dispatching again.
   Rehearsed on a release-10 shaped database (AL-2671): a refusal in
   `20270143010000`, the 108th of 109 migrations, left 107 applied and the
   head at `20270142010000`; after the row was repaired the next dispatch
   applied the last two and its fingerprint matched a fresh replay.
   **A migration that builds an index concurrently** is not one
   transaction. PostgreSQL refuses `CREATE INDEX CONCURRENTLY` and
   `DROP INDEX CONCURRENTLY` inside a transaction block. Because pinned
   `supabase@2.121.0` (`@effect/sql-pg`) executes each split statement
   individually over `exec_simple_query` with no outer transaction wrapper and
   writes the ledger row in a separate extended-protocol `INSERT` transaction
   afterwards, each concurrent statement commits on its own (`20260704140000`,
   `20270152000100`–`20270152000500`, `20270155010000`, `20270157010000`,
   `20270207010000`, `20270260010000`–`20270260050000`, `20270328010000`,
   `20270332010000`, `20270347510000`, `20270347520000`, `20270356005000`,
   `20270357105000`, `20270357336000`, `20270357366120`, `20270357366579`,
   `20270357366587`–`20270357366590`, and `20270357366623`
   apply this way) and nothing later in the file can
   roll it back. A build that
   fails, as a unique build over duplicate rows does, leaves the index in place
   and marked invalid (`pg_index.indisvalid` false), and, like any migration
   that fails, the file has no ledger row, so the next dispatch applies it
   again. `CREATE INDEX CONCURRENTLY IF NOT EXISTS` then finds the invalid
   index and builds nothing. The form `supabase/AGENTS.md` asks for
   ("Locks on large tables": the build alone in its file, preceded only by
   `DROP INDEX CONCURRENTLY IF EXISTS` of the same index) drops it and
   builds it again. Proved on PostgreSQL 17.11 with both `psql -f` (the way the
   replay applies each file) and the pinned `supabase@2.121.0` CLI binary
   (AL-2671): a unique build over a duplicate or an interrupted concurrent build
   failed and left the index invalid without a ledger row; the `IF NOT EXISTS`
   form exited 0 twice and left it invalid, the second time after the duplicate
   was gone; the safe drop-and-build form cleared the invalid index, built one
   valid index, and matched the replay fingerprint on clean and repeated runs.
   This local CLI rehearsal still requires a hosted `preview-database` rehearsal
   (`qa-smoke-preview-deploy.yml`) before production so TLS
   (`sslmode=verify-full`), hosted Supabase roles and privileges,
   `release-database.mjs`, and Payload migrations are exercised end-to-end on
   hosted infrastructure. **A valid index alone does not prove the migration ran.**
   A stop before the drop can leave a valid older index under the same name.
   For a missing ledger row, run the migration's committed-check and inspect
   `SELECT indrelid::regclass, indisvalid, indisready, pg_get_indexdef(indexrelid) FROM pg_index WHERE indexrelid = to_regclass('<schema>.<index>')`.
   Verify the schema and table, both flags, and the intended definition
   against the migration, including uniqueness, method, keys, expressions,
   included columns, options and predicate. Follow
   [If the migration committed but its ledger row is missing](#if-the-migration-committed-but-its-ledger-row-is-missing)
   only when the check establishes completion. If the index is missing,
   invalid, different, or completion is uncertain, leave the ledger alone.
   For the reviewed, repeatable drop-and-build pair above, confirm the drop
   targets the intended index, correct the cause of failure and start a
   fresh dispatch. For any other file, stop and use its own recovery steps.
   The replay and the gates (step 4) refuse any invalid index in a schema
   the migrations own, so a release never records its heads over one.
   `20270207010000` (AL-2681) builds `public.posted_gifts_tenant_gift_date_idx`
   this way. While it runs it holds `SHARE UPDATE EXCLUSIVE` on
   `public.posted_gifts`: reads, new gifts and postings go on, while other
   DDL, `VACUUM` and `ANALYZE` on the table wait, and each of the build's two
   phases first waits for the transactions already open. It reads the table
   twice and sorts it, so it takes longer the more rows the table holds, and
   the file sets no timeout. If it is cancelled or interrupted, it leaves the
   index with `indisvalid = false` and no ledger row: inspect it with the
   query above, never mark it applied while the index is invalid, resolve
   what stopped it, and start a fresh dispatch. Its leading
   `DROP INDEX CONCURRENTLY IF EXISTS` clears the invalid index and builds it
   again, and step 4 (`INVALID_INDEX_SQL`) refuses any invalid index.
   `20270260010000`–`20270260050000` (AL-2671, foundation review FR-57)
   build one index each the same way: `public.audit_logs_tenant_resource_created_idx`
   and `public.audit_logs_tenant_user_action_created_idx` on
   `public.audit_logs`, then `public.post_comments_tenant_created_idx`,
   `public.post_comments_post_created_idx` and `public.post_comments_parent_idx`
   on `public.post_comments`. While each runs it holds
   `SHARE UPDATE EXCLUSIVE` on its table: reads, new audit rows and new
   comments go on, while other DDL, `VACUUM` and `ANALYZE` on that table
   wait. `public.audit_logs` holds every organization's history, so its two
   builds take the longest. If one is cancelled or interrupted, recover it as
   above: never mark it applied while its index has `indisvalid = false`,
   resolve what stopped it, and start a fresh dispatch.
   `20270328010000` (AL-2671, foundation review FR-129) builds
   `public.stripe_connect_events_open_refund_dispute_idx` on
   `public.stripe_connect_events` the same way. The index holds only the refund
   and dispute events that are not handled yet, but the build reads the whole
   table, every payment event with its payload, twice. While it runs it holds
   `SHARE UPDATE EXCLUSIVE` on the table: payment events still arrive and are
   processed, while other DDL, `VACUUM` and `ANALYZE` on it wait. Recover an
   interrupted build as above.
   `20270332010000` (AL-2671, foundation review FR-133) builds
   `public.stripe_connect_events_to_process_idx` on
   `public.stripe_connect_events` the same way. The index holds only the
   payment events still to be processed, but the build reads the whole table
   twice. While it runs it holds `SHARE UPDATE EXCLUSIVE` on the table: payment
   events still arrive and are processed, while other DDL, `VACUUM` and
   `ANALYZE` on it wait. Recover an interrupted build as above.
   `20270347510000` and `20270347520000` (AL-2671, foundation review FR-41)
   build one index each the same way: `public.posted_gift_lines_report_idx` on
   `public.posted_gift_lines`, then `public.posted_gifts_report_idx` on
   `public.posted_gifts`. While each runs it holds `SHARE UPDATE EXCLUSIVE` on
   its table: reads, new gifts and postings go on, while other DDL, `VACUUM`
   and `ANALYZE` on that table wait. Recover either as above.
   `20270356005000` (AL-2671, foundation review FR-54) builds
   `public.stripe_connect_events_card_updates` on
   `public.stripe_connect_events` the same way. The index holds only card
   updates, but the build reads the whole table twice. While it runs it holds
   `SHARE UPDATE EXCLUSIVE` on the table: payment events still arrive and are
   processed, while other DDL, `VACUUM` and `ANALYZE` on it wait. Recover an
   interrupted build as above.
   `20270357105000` (AL-3702) builds
   `public.stripe_connect_events_unapplied_payment_idx` on
   `public.stripe_connect_events` the same way. The index holds only the
   successful payments that Core handled without applying them to a gift, but
   the build reads the whole table twice. While it runs it holds
   `SHARE UPDATE EXCLUSIVE` on the table: payment events still arrive and are
   processed, while other DDL, `VACUUM` and `ANALYZE` on it wait. Recover an
   interrupted build as above.
   `20270357366120` (AL-3702) builds
   `public.stripe_connect_events_reversal_messages_idx` on
   `public.stripe_connect_events` the same way. The index holds only the
   messages about refunds and disputes, but the build reads the whole table
   twice. While it runs it holds `SHARE UPDATE EXCLUSIVE` on the table: payment
   events still arrive and are processed, while other DDL, `VACUUM` and
   `ANALYZE` on it wait. Recover an interrupted build as above.
   `20270357366579` (AL-3702) builds
   `public.stripe_connect_events_ended_refund_totals` on
   `public.stripe_connect_events`. It indexes processed and ignored
   `charge.refunded` messages by payment. The open-event index excludes both
   states. The concurrent build scans the table twice. Processing can
   continue while other DDL, `VACUUM` and `ANALYZE` on the table wait.
   Recover an interrupted build as above.
   `20270357336000` (AL-2671, foundation review FR-52) builds
   `public.recurring_groups_tenant_donor_idx` on `public.recurring_groups` the
   same way. While it runs it holds `SHARE UPDATE EXCLUSIVE` on the table:
   monthly gifts are still read, started and changed, while other DDL,
   `VACUUM` and `ANALYZE` on it wait. Recover an interrupted build as above.
   `20270357366587`–`20270357366590` (AL-2671, foundation review FR-222)
   build one index each the same way:
   `public.stripe_connect_events_unfinished_idx` and
   `public.stripe_connect_events_not_recurring_invoice_idx` on
   `public.stripe_connect_events`, then `public.staged_gifts_open_idx` on
   `public.staged_gifts` and `public.donations_unpaid_intake_idx` on
   `public.donations`. Each index holds a small part of its table, but the
   build reads the whole table twice. While each runs it holds
   `SHARE UPDATE EXCLUSIVE` on its table: gifts and payment events still
   arrive and are processed, while other DDL, `VACUUM` and `ANALYZE` on that
   table wait. Recover an interrupted build as above.
   `20270357366623` (AL-2671, foundation review FR-114) builds
   `public.donors_non_ascii_address_idx` on `public.donors` the same way. It
   holds only donors whose address has a character outside plain ASCII, but the
   build reads the whole table twice. While it runs, donors are still read,
   added and changed, while other DDL, `VACUUM` and `ANALYZE` on the table
   wait. Recover an interrupted build as above.
   **`supabase db push` does not print PostgreSQL `RAISE NOTICE` lines in
   release logs** (proved in release 7, issue #2874 item 5). Where a
   migration logs backfill or correction counts with `RAISE NOTICE` (for
   example `20261126140000`, `20261126170000`, `20261127060100` and
   `20261127070000`), do not expect those lines in the Actions log; read the
   counts after the release from the stored rows with a read-only query
   (such as `public.audit_logs` where `action = 'donor_preferred_contact_corrected'`,
   `public.posts` approval/author counts, or `public.funds` fee-cover rows),
   as release 7 did.
   **Name re-screen count.** After the ledger check the step prints one line,
   `Name re-screen (migration 20261204010000): N live release(s) withdrawn.`
   It reads the committed audit rows (`public.audit_logs` where
   `action = 'site_release.withdrawn_on_rescreen'`), so the release that
   applies `20261204010000` prints the number that migration withdrew, zero
   included. The number is a running total, not the count of this release:
   the audit rows are kept, so a page that staff corrected and published
   again is still counted, and a Down followed by a reapply of the migration
   adds its rows to the earlier ones. The line holds no name, address or
   content; a failed read stops the step with its reason. A number above
   zero, or one that rose since the last release, asks the operator to read
   the new audit rows (`tenant_id`, `resource_id` is the head, `details`
   holds the cause, document kind and Site) and the current heads in
   `public.site_release_heads` before telling any organization's staff that
   a page or menu is no longer public: a head that is live again was
   published again and needs no message. Before saying why a page or menu is
   withdrawn, read the head's current cause (`withdrawal_cause`): staff may
   have published it again and then withdrawn it by hand for another reason,
   and the audit row then describes the earlier withdrawal. Then tell each
   organization which of its pages or menus are withdrawn now and why, so
   they can change and publish them again. `20270357366915` adds its own
   withdrawals to this total, although the line names only the first
   migration. See
   [Joining characters in protected names](#joining-characters-in-protected-names-al-2671-fr-226-20270357366915-and-20270357366916).
4. **Gates.** The tenant RLS catalog gate, the cross-schema name-collision
   gate (no recorded exception since WP6 part 2b dropped `cms.tenants`), the
   invalid-index gate (no index is invalid in a schema the migrations own;
   it leaves out the platform's own schemas, by the same
   `EXCLUDED_SCHEMA_PATTERN` the name-collision gate uses, because the
   release role could not run the repair there; see
   **A migration that builds an index concurrently** in step 3) and the schema
   fingerprint, which must equal the replay's exactly, access lists included.
5. **Record heads.** The newest version of each ledger, read from the
   database, is written through `platform.record_migration_head`. Reading
   the ledgers rather than source means an older release never lowers them.
   Only the order of the workflow's steps keeps this step behind the gates:
   `record-heads` does not check that the gates passed. A direct run of
   `release-database.mjs` therefore stops at the first step that fails. The
   first hosted run recorded heads after a failed gate on a disposable
   database (WP1.6).
6. **Deploy** (`scripts/release/vercel-release.mjs`). The job picks the apps
   whose files or shared inputs changed since the commit each production domain
   serves, or all three apps when a dispatched `release` sets `apps` to `all`.
   The production job passes each project's existing bypass secret to `plan`.
   In both modes it reads and logs the live deployment ID and built switch
   state from each project's own protected migration-health endpoint. On, a
   false, absent or unreadable state builds all three. Off, any observed true
   state builds all three, an absent field counts as off and an unreadable app
   is built. An off-mode plan without credentials retains the public
   `/api/health` commit reads for changed selection and skips network reads for
   `apps: all`. For each selected app it creates a production-target deployment of the exact SHA through
   Vercel's API. The build runs on Vercel, so application secrets stay there.
   With custom-domain auto-assignment off, the deployment is staged: it
   serves no production domain. The job then calls each staged deployment's
   `<prefix>/api/health/migrations`. Every staged deployment must answer
   `ok` for this commit, the expected Supabase project and the exact release
   switch state before the first promotion. A missing state stops promotion.
   The staged admin must also carry `cmsPool: runtime` in that answer: to
   the bypass header alone, the admin's route checks out a connection from
   the Payload client's own pool and runs the role check on it
   (`apps/admin/src/cms/payload-pool-verdict.ts`, bounded at 15 seconds),
   and answers one fixed word: `runtime`, `refused`, `unchecked` or
   `unavailable`. An anonymous request never runs it. A missing verdict, an
   unknown one or `refused` stops promotion at once; `unchecked` and
   `unavailable` are asked again within the check's six attempts, then stop
   it. Then the job logs
   `admin: Payload's pool ran its role check on a live connection, as cms_runtime.`
   This holds with the switch on, where the front answers the route probe
   `403` before Payload opens its pool. On `refused`, set the admin
   project's `PAYLOAD_DATABASE_URI` to the `cms_runtime` Supavisor session
   pooler URL; on the others, read the staged deployment's log, which names
   the role check's fixed diagnostic.
   After its health check passes, each staged deployment is asked on every
   route handler of its app, once and without a session (the route probe,
   `scripts/release/route-probe.mjs`); any answer the probe counts as a
   failure stops promotion. See
   [If the route probe stops a promotion](#if-the-route-probe-stops-a-promotion).
   Promotion does not rebuild. A failed build or check promotes nothing.
   Promotion is one call per app, one after the other, so it is not all or nothing. The order follows the release's `CORE_SERVE_UNDER_PATHS`: on, donor, admin, missionary; off, admin, missionary, donor, so a dashboard is never live as on behind a donor that is off. With the switch on, donor is promoted first, and a dashboard answers `403` to a stamp of a version it does not verify; so a change of the front stamp's version takes two releases: the dashboards verify the new version in the first, donor signs it in the second. See [If a promotion fails part way](#if-a-promotion-fails-part-way).
   After each promotion, and before the next app is promoted, that app's
   production domain must serve the promoted deployment ID, commit, expected
   Supabase project ref and the release's switch state, and pass
   `/api/health/migrations`. This
   live check is bounded by attempts (18 attempts, with a 10-second pause
   between attempts and a 30-second per-request timeout), not a wall-clock
   deadline: while an older or unidentified deployment answers during alias
   propagation (including status-only answers after a bypass-secret rotation),
   it keeps retrying within those 18 attempts. A live check that fails stops
   the job like a failed promotion: see
   [If a promotion fails part way](#if-a-promotion-fails-part-way).

   Before a release, check that `PUBLIC_RELEASES_ENABLED` on the donor
   project's Production environment is `true` or `false`. Anything else reads
   as off, and nothing says so for an empty value; any other value, such as
   `yes` or `True`, fails where the environment is validated.

7. **Register job functions** (optional, `RELEASE_REGISTER_JOB_FUNCTIONS`):
   a `PUT` to the admin app's Inngest serve route, because Git deployment no
   longer triggers a sync (council reservation 7). The step sends
   `VERCEL_ADMIN_AUTOMATION_BYPASS_SECRET` as `x-vercel-protection-bypass`,
   its proof, and stops before any request without it. The route syncs a
   proven `PUT` at `INNGEST_SERVE_ORIGIN` where the admin project sets it,
   otherwise at `https://admin.asymmetric.al` on a production deployment
   (`isProductionDeployment`: `VERCEL_ENV` or `VERCEL_TARGET_ENV` is
   `production`), with `/admin/api/inngest` when the switch is on. A
   deployment that is not production never registers production's host. With
   no origin, or with a configured value the route refuses, it answers 503
   and the release ends red after promotion.

   Before a release that registers, check that `INNGEST_SERVE_ORIGIN` on the
   admin project's Production environment is unset, or an `https` origin with
   no path (a trailing slash and capital letters are accepted).

   If the register step ends red, correct the cause, then dispatch **Release**
   anew with operation `release` and `apps: all`. A dispatch with
   `apps: changed` finds admin already serving the commit, skips it, skips the
   registration with it, and ends green with the jobs not registered.
   The same can happen [after a partial promotion](#if-a-promotion-fails-part-way).

### Serving under paths

Keep the build switch unset for Release 11. For an isolated switched-build rehearsal, use `/admin` and
`/missionary` before each dashboard's health path on its project address. The
donor prefix is empty in either mode. Supply the same switch to the release
`check --app <app> --url <deployment-url>` and
`probe --app <app> --url <deployment-url>` commands and the project's existing
bypass through its environment. Job registration uses the staff project at
`/admin/api/inngest` when enabled and `/api/inngest` otherwise.

**Rollback floor.** Hosted observation 8 (cross-commit rollback with a page
open) is unobserved. The earlier same-commit observation sets no cross-commit
floor. Keep the database compatibility floors below and roll forward by a
new Release dispatch if a switch transition stops.

### The migration health route

Each app serves `GET /api/health/migrations` (logic in
`packages/api/src/health/migrations.ts`, route factory in
`packages/api/src/health/db.ts`). Next.js inlines the heads the build was
made against (`next.config.ts` `env`, from `scripts/release/migration-heads.mjs`);
the route reads the recorded heads through `public.platform_health()` with
the service key. That key is used at one site, shared with the database
health probe: the named health-probe entry for `packages/api/src/health/db.ts`
in `docs/security/service-role-client-allowlist.json`, whose reason names the
migration-head check. No site was added: the entry caps (#2253, #2312) and the
ceiling are unchanged, and #2308 pins the file's bytes.

| Database compared with the build | Answer                     | Effect                                          |
| -------------------------------- | -------------------------- | ----------------------------------------------- |
| Same heads, or later             | `200`, `status: "ok"`      | Promotable; a rolled-back app stays healthy     |
| Earlier on either ledger         | `503`, `status: "behind"`  | Not promoted                                    |
| Build carries no heads           | `503`, `status: "unknown"` | Not promoted                                    |
| Function missing or call fails   | `503`, `status: "error"`   | Not promoted; only a PostgREST error code shown |

The route is public and uncached. Any caller gets the status alone, with its
`200` or `503`. The detail (the Supabase project ref the app reads, the
environment marker, the heads, the commit, the built `release.serveUnderPaths` and the deployment ID from
`VERCEL_DEPLOYMENT_ID`) goes only to a caller whose
`x-vercel-protection-bypass` header equals the deployment's
`VERCEL_AUTOMATION_BYPASS_SECRET`, the system variable Vercel sets at build and
run time once the project has a Protection Bypass for Automation secret. The
job sends that header to the staged deployments and to the production
domains: on a staged URL a healthy answer without its detail stops promotion
immediately; on a production domain after promotion, an unidentified answer
(for example from an older deployment before a rotated bypass secret switches
over) keeps retrying within the live check's 18-attempt bound and fails
verification if the promoted deployment ID never answers.

### The route probe

Release 9 passed every gate and its health check, and thirteen route handlers
answered an empty `500` on hosting. So, between the health check and the first
promotion, the job asks every route handler of each staged app once.

**The routes** come from the commit being released: every `route` file under
`apps/<app>/app/` with one of the five extensions the code matches (`.ts`,
`.tsx`, `.js`, `.jsx`, `.mjs`). Route groups and parallel slots are dropped,
private folders (`_name`) are skipped, a dynamic segment becomes
`00000000-0000-0000-0000-000000000000`, and a catch-all becomes one segment,
`x`. Two files that would be asked on one path stop the job with both named. A
directory it cannot read, or an app with no route at all, stops the job before
anything is staged: every app has route handlers, so an empty list is a wrong
list, never a pass. A new route is asked the day it is added. The one reviewed list of routes the
probe cannot ask is `UNASKABLE` in `scripts/release/route-probe.mjs`, each with
its reason; it is empty.

**What it does not ask:** pages and layouts; metadata files such as
`apple-icon.tsx` and `manifest.ts`; and routes a build adds that are not files
under `app/`, such as the `withEve` routes under `/eve/v1/`.

**Each ask** is:

- a `GET` with no body, no session and no redirect followed;
- under the app's prefix, on the deployment's own origin only;
- with the project's `x-vercel-protection-bypass` header, sent only over `https` to that origin (an address that resolves elsewhere fails, with nothing sent);
- six at a time, with a 20-second timeout;
- asked once more after a network failure, a `502`, a `504` or a `503` that is not the route's own, never after another answer.

**One time budget:** the probe has six minutes for the whole release. Two
hundred and thirty healthy routes answer in well under one, and a cold function
gets its second ask. When the budget is spent, every route not yet asked fails
the probe as not asked, and nothing is promoted. So, even if every route hung,
the probe takes at most six minutes for one app or for three. The deploy job's
worst case is then about 123 of its 150 minutes (the comment in
`.github/workflows/release.yml`), and the live checks keep their headroom.

**The verdict:**

- A status outside `100` to `599` is no answer.
- Below `500` is an answer: `200`, `307`, `401`, `403`, `404` and `405` alike.
- A `503` whose body is the route's own JSON object (`application/json`, no `x-vercel-error` header), judged whatever its length, is the route saying it is not available.
- Everything else of `500` or above fails: an empty body, a body that is not the route's own JSON, any `500`, `501`, `502` or `504`, and no answer.

On production at release 9, 217 routes answered below `500` and the thirteen
crashes answered an empty `500`; no route answered a designed `5xx`.

**With `CORE_SERVE_UNDER_PATHS` on**, each app's proxy answers an unstamped
request on the deployment's own address with an empty `403` or `404` before most
handlers load. The probe still asks, and a `5xx` still stops the promotion, but
it never says "passed". Its line reads
`<app>: the route probe asked <n> routes; with CORE_SERVE_UNDER_PATHS on, the front answers before most handlers load, so this is not proof that they load.`
Before the switch goes on, the probe needs a way through the front (issue
2874; on gate 13's list). No new secret reaches the release job for it here.

**Run it by hand** against any deployment, a development or preview one
included:

```bash
node scripts/release/vercel-release.mjs probe --app <app> --url <deployment-url>
```

Run it from a checkout at the deployment's commit: it reads the route list
from that checkout, and stops, naming both commits, when the deployment reports
another. Pass that project's bypass secret as
`VERCEL_<APP>_AUTOMATION_BYPASS_SECRET` and the release's
`CORE_SERVE_UNDER_PATHS`. It first proves that it reached the
app (the migration health route answers with its detail, in the release's
switch state, as the job's health check requires), and otherwise stops before
asking any route. With the protection value set, it refuses a `--url` that is
not `https`. It exits `1` and names each route that failed.

The probe only reads the staged deployment and stops its own job. It never
cancels, re-runs or starts a workflow run. A CI run cancelled on a commit
leaves cancelled check runs on it, and branch protection on `production` then
refuses the release push for that commit, even though a newer run of the same
checks is green.

### The domain release check

Run this by hand after the promotions. It asks, in one command, whether Core's
own names are healthy, whether sign-in works on Core's name, and whether an
organization-owned website serves the public and refuses sign-in (item 61 of
issue 2877). The Release workflow does not run it.

```bash
node scripts/release/vercel-release.mjs check-domains --site-url https://<test website> --require-sign-in
```

Use a test organization's own active website name. The command refuses a Core
name, an IP address, a local name, plain `http`, a port or a path in
`--site-url`, and asks nothing.

| Setting                                                         | Effect                                                                                                                                                                                       |
| --------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--site-path /<page>`                                           | The public page to read, with no `?` or `#`; `/` by default. While `PUBLIC_RELEASES_ENABLED` is off, `/` answers `404` on an organization's name, so name a built-in page such as `/privacy` |
| `--require-sign-in`                                             | Stops before asking anything when the test sign-in is missing                                                                                                                                |
| `RELEASE_CHECK_SIGN_IN_EMAIL`, `RELEASE_CHECK_SIGN_IN_PASSWORD` | A donor test account on Core's shared donor address. Pass both through the environment, never as arguments                                                                                   |
| `VERCEL_<APP>_AUTOMATION_BYPASS_SECRET`                         | Optional. Each goes only to its own project's migration health route, which then must answer with its detail; admin's must also report Payload's database pool as `runtime`                  |
| `RELEASE_SUPABASE_PROJECT_REF`                                  | Optional. Compared with the detail above, so the command stops before asking anything unless all three bypass values are set. Also names the project's session cookie for the website check  |
| `RELEASE_SHA`                                                   | Optional. Every app must serve this commit, so leave it unset when the release promoted only some apps                                                                                       |
| `CORE_SERVE_UNDER_PATHS`                                        | The release's value                                                                                                                                                                          |

**What it checks**

- **Health:** `/api/health` and `/api/health/migrations` on the three production names. With `CORE_SERVE_UNDER_PATHS=1`, `/admin/api/health` and `/missionary/api/health` are requested through the donor front (so the front stamps them for dashboard admission), while each project's `/api/health/migrations` stays on that project's own origin.
- **Sign-in on Core's name:** `/login` on the donor name answers a page. With the test account it also signs in, reads the session and signs out. A sign-out that fails is a failure, because the test session may still be open. So is a sign-in whose answer is lost: the failure then says to check the test account and end its sessions.
- **The website:** the public page answers `200` with HTML and sets no cookie, once without cookies and once with made-up session cookies. Every address in `SITE_REFUSALS` (`scripts/release/domain-release-check.mjs`) answers `404` with `no-store`, no `Location` and no cookie. The list starts with the activation proof's own (`packages/api/src/domains/website-refusals.ts`) and uses its rule. It asks:
  - sign-in and recovery pages: `GET /login`, `/register`, `/forgot-password`;
  - routes that set, refresh or end a session: `GET /auth/callback`, `/forgot-password/callback`, `/auth/link/release-check` (a made-up link), `/auth/hand-off` and `/api/auth/session`; `POST /api/auth/sign-in`, `/api/auth/sign-in-code`, `/api/auth/sign-in-link`, `/api/auth/registration` and `/api/auth/signout`;
  - signed-in pages: `GET /donor-dashboard`, `/admin`, `/missionary`, `/web-studio`.

  `/checkout` is not on the list: it is public while guest giving is open.

It follows no redirect, gives each request 20 seconds and the whole check three
minutes, and never repeats a request. It prints a line for each part that
passed, then the verdict as one line of JSON, and exits `1` naming each failure.
It prints no account, password, cookie or bypass value.

Read `signIn.proof` in the verdict. `signed-in` proves a sign-in. `login-screen`
proves only that the page answers: without the test account the command can pass
on that alone. A release record therefore needs `--require-sign-in`,
`RELEASE_SUPABASE_PROJECT_REF` and all three
`VERCEL_<APP>_AUTOMATION_BYPASS_SECRET` values (which the command already
requires once the project reference is set). With `RELEASE_SUPABASE_PROJECT_REF`
set, the made-up cookies include the project's own
`__Host-sb-<ref>-auth-token`, holding an expired session in the real shape;
without it, they carry no cookie the website's Supabase client would read. Runs
that are not release evidence can keep the project reference optional. No real
session is sent either way; the proxy's own tests cover that.

### If the route probe stops a promotion

The job ends red with
`<app>: the route probe stopped the promotion: <route> <what happened>, ...; not promoted.`
before any app is promoted. `<what happened>` is one of:

- `answered HTTP <status> ...`;
- `gave no answer`;
- `was not asked: the probe's time budget was spent`;
- `resolves outside the deployment's origin; nothing was sent`.

Two stops name no route and come before anything is staged:
`<app>: the route probe could not read <directory> (<code>); not promoted.` and
`<app>: the route probe found no route handlers to ask, so it proved nothing; not promoted.`
The job's checkout is wrong; fix it and dispatch anew.

That is the state a failed health check leaves (step 6: "A failed build or
check promotes nothing."):

- the database is migrated
- every production domain serves the build it served before.

1. Read the named routes in the log. Ask them again by hand against the staged
   deployment with the command above. The job logs each staged deployment ID;
   Vercel's dashboard shows its URL.
2. **A route that crashes again** (an empty `500` most often) is a defect in the
   commit. Fix it on `develop` and release the fix. A dispatch of the same
   commit fails the same way.
3. **A route that answers by hand** (a transient hosting failure, no answer, or
   a spent budget) needs nothing fixed. Dispatch **Release** anew from branch
   `production`, with operation `release` and the same `apps` value. Never
   **Re-run all jobs** or **Re-run failed jobs**, as in
   [If a promotion fails part way](#if-a-promotion-fails-part-way).
4. **A route that answers a designed `5xx` without a session** and cannot answer
   its own `503` JSON goes into `UNASKABLE`, with its reason, in a reviewed pull
   request. Never add a route there to pass a release.
5. **Two route files on one path** are fixed in the commit: rename one.

### If a promotion fails part way

The job promotes the apps one after the other, and promotes the next only once the last is seen live in the release's switch state. A failed promotion, or a promoted app not seen live, promotes nothing more; the job exits with 'promotion stopped part way:' naming the apps promoted (with deployment IDs), the app that failed ('not promoted', or 'outcome unknown' after a timeout or transport failure, or 'promoted <ID>, not seen live' when its production domain did not serve that deployment within the live check's bound) and the apps not attempted. An app promoted and not seen live may serve either deployment: check it as the recovery below checks every app the failed run promoted. If the promotion of a later
app fails, the apps promoted before it serve the new commit and the rest the
previous one. The database is already migrated. Recover promptly. Do not roll
back a partial promotion. To recover, dispatch **Release** anew from branch `production` (do not use
**Re-run all jobs** or **Re-run failed jobs** on the failed run: a re-run keeps
its original commit and inputs, and neither the workflow nor `releaseSha`
refuses a commit that is no longer `production`'s head) with operation
`release` and the same `apps` value as the run that failed: `changed` for a
code release, or `apps: all` after a change of Vercel variables (with `changed`,
an app that already serves the commit is skipped and keeps its old variables).
With `apps: all`, check that the plan step logged `build` for admin, donor and
missionary. Before a recovery dispatch with `apps: changed`, check each app the
failed run already promoted that the new run will skip (a skipped app is not
live-checked by the recovery run): confirm its production domain serves the
deployment ID the failed run logged for it, and that its
`<prefix>/api/health/migrations` response (with that project's
`x-vercel-protection-bypass` header) is `ok` with the expected Supabase project
ref and commit; if that check cannot be made, fix the cause and dispatch with
`apps: all`, which builds, promotes and live-checks every app.

If the failed run promoted admin and recovery skipped it, neither run
registered the new jobs. A green recovery run does not prove registration.
With registration enabled, wait until all planned promotions are live,
then dispatch **Release** again from `production` with operation `release` and
`apps: all`. Require `Job functions registered` and verify the inventory
in [step 7](#switching-it-on).

Before every release,
note for each app the deployment ID its production domain currently serves
(the `plan` step logs the deployment ID each production domain serves; or read it from `https://<domain><prefix>/api/health/migrations` with that project's `x-vercel-protection-bypass` header). If
a recovery dispatch fails too, fix the cause and go forward. The previous
deployment may itself be a failed attempt.

**Instant Rollback** is an emergency option for an application defect
after a completed promotion. It has never been exercised on these projects
under the release job. Use only the recorded pre-release ID of a build
known to work with the current database, credentials and switch state.
Respect the rollback floors below and in [step 7](#switching-it-on).
Once `20270357366598` commits, no app may go back below release 14.
If compatibility is uncertain or credentials have changed and no longer
work, fix forward. An application rollback leaves the database in place.

Serving under paths: a stop while the switch is being turned on or off leaves the apps in two states, and each direction leaves its own. Turning it on promotes donor first, so a stop leaves donor new and on in front of a dashboard that is old and off: the organization's domain then does not serve that dashboard's path, while the off dashboard still answers on its own address. Turning it off promotes the dashboards first, so a stop after admin leaves admin new and off behind a donor that is old and on, and missionary old and on. Check each app's reported state against these before a recovery dispatch. Dispatch again with the same `apps` value: `plan` builds all three in the release's state whenever any app differs, so the skip check above applies only when every app already reports that state. To abandon a switch-on, set `CORE_SERVE_UNDER_PATHS` to `0` (the GitHub variable and the three projects) and dispatch; `plan` reads the donor as on and builds all three off, dashboards first. Never roll back one app by hand to a deployment of the other switch state. With the switch on, a dashboard is never rolled back to a build that does not verify the version donor signs: the front goes back first.

Sign-in's rollback floor with the switch on: the dashboards key Core's sign-in limit on the visitor's address in donor's stamp (N4 1b). So donor is never rolled back to a build that signs a stamp without that address (a `v1` signer, any build before N4 1b) while the dashboards run N4 1b or later: they would still admit its stamp, and every password sign-in on them would answer `503`, with no address to key the limit on. Compatible: donor on N4 1b or later with dashboards that verify `v2`. When dashboard sign-in must stay available, donor's rollback build is one that signs the visitor's address.

The job has no rollback of its own.

### Rollback note after WP4b part 1 (Member Care)

After WP4b part 1 (Member Care) is live, rolling the admin application back past
it re-admits all dashboard staff to care data via the old service-key handlers;
roll forward instead; if a rollback is unavoidable, the operator must recognize
that exposure and record it in the release note. Rolling the missionary
application back past it restores the old missionary directory response, and
rolling the donor or the missionary application back restores the old
own-profile response; both then carry the care fields again.

### If a CI check fails at "Initialize containers"

When a CI or CI Integration job on the release source pull request (`migrate`, `smoke`, `test-e2e-smoke` or `test-e2e`; the required checks `e2e-smoke-gate` and `e2e-gate` only summarize them) fails at **Initialize containers**, check the failed step's log. These jobs pull their Postgres image from the organization's mirror, `ghcr.io/asymmetric-al/core-ci-postgres`, with the workflow's own token, not from a public registry. `manifest unknown` means the mirror does not hold that digest: dispatch **Mirror CI images** from `develop` (see `docs/ci.md`, "Mirror CI images workflow"), then re-run. `denied` means the repository has lost read access to the package; an organization owner restores it under the package's settings, "Manage Actions access". For a transient registry error, re-run the failed jobs (`gh run rerun <run-id> --failed`), and never treat a failed or skipped check as passed. This applies to CI runs on the source pull request or `develop`; do not use **Re-run failed jobs** on a failed `Release` workflow run (dispatch **Release** anew as above).

### If the Release canvas install fails

**Stage verified canvas prebuild** downloads the pinned Linux archive with two bounded retries for transient errors. **Verify installed canvas prebuild** checks its checksum, compares the complete staged build tree with the installed files and renders a PNG. Investigate the reported fetch, checksum or file difference. Dispatch Release anew after correcting the cause.

### If "Install PostgreSQL client" fails

When only the PostgreSQL client is requested, the installer skips apt if
`pg_dump --version` succeeds and the shared version check accepts the
runner's `psql` on `PATH`. Each check gets at most 10 seconds and counts
toward the same step budget as apt. If either fails, installation uses
the time left. A request for extra packages such as `pgbouncer` skips
the checks and runs the installation below.
Hosted steps still check the client they use.

`scripts/github/prepare-apt.sh` (called by `install-postgresql-client.sh`) runs a strict `apt-get update` scoped only to that invocation against Ubuntu's official HTTPS archive first, ignores unrelated third-party feed failures (including third-party PPA source files whose names start with `ubuntu` when they use their own keyring and host) with a warning, and leaves `/etc/apt` strictness unchanged for later steps. If an Ubuntu index fails during the first refresh, it falls back once to an active, credential-free mirror saved from the runner image with package signatures unchanged (journaling its own rewrites so a later run reverses only those entries), or repeats the official refresh once when no qualifying fallback mirror exists, and stops without attempting an install if that retry fails. If the first package install fails, the script first ends, by process id, any package process that install started and left running (`scripts/github/apt-own-processes.sh` records each process below a command while it runs; a process the script did not start is never touched), and stops with the first install's status if one survives TERM and then KILL. Then, if more than 15 seconds remain in the step budget and the attempt hit its time bound, exited from a signal (`>= 128`), logged interrupted or unpacked dpkg state, or left a process that had to be ended, the script runs `dpkg --configure -a`; even if that fails (provided more than 15 seconds remain), it refreshes the index on the runner image mirror when the official archive was in use and a qualified mirror exists (otherwise on the source that last answered) and runs `apt-get install -f -y`. A failed refresh or a failed repair is reported and does not stop the second install, as in `install-chromium.sh`; only the step budget, or a process of its own that cannot be ended, does (when no interrupted dpkg state is detected, it skips the repair and runs only that refresh before retrying the install once). The install script bounds the whole step with a 480-second default monotonic budget (240 seconds default per install or repair attempt, 180 seconds default per refresh, each capped to leave a 10-second kill grace; process setup outside bounded commands — `sudo` startup, file rewrites, and log handling — lies outside the attempt timer), and on the first refresh when a fallback mirror is available `resolve_attempt_timeout` (`reserve_for_second=1`) reserves time for the fallback by capping the first attempt to `(remaining - 26) / 2` seconds and stopping before the first refresh when fewer than 28 seconds remain. A red **Install PostgreSQL client** step therefore points to one of five failure points in the step log: the first refresh (against the official archive, plus the fallback mirror when one exists), the first package install or `dpkg --configure -a` repair, the refresh before the retry, `apt-get install -f -y` or the second package install, or the step budget and monotonic clock check. On a CI run for a pull request or `develop`, wait for the package outage to clear and re-run the failed jobs (`gh run rerun <run-id> --failed`); on a failed `Release` workflow run, never use GitHub's **Re-run all jobs** or **Re-run failed jobs** — dispatch **Release** anew from branch `production` once package sources recover.

### If a required check fails on a real defect

Before any re-run of a failed required check on the release source pull request, read the failing assertion in the job's log. A wait that ran out before the page answered and an assertion that held false for the whole of its wait are different failures. For the first, re-run the failed jobs (`gh run rerun <run-id> --failed`). For the second, a pass on a re-run does not show that the defect is gone. Decide whether this release makes the defect worse, and write the decision and its reason in the pull request. File the defect as an issue before the push. Label it `release-blocker` only if it must stop the release: `bun run release:production` refuses while any open issue carries that label (`scripts/release/release-blockers.mjs`). On 25 November 2026 the browser suite failed on a defect production already had (issue #2816), and the re-run of the failed job passed by timing.

### Dispatched operations

Run from the Actions tab, workflow **Release**, branch `production`:

| Operation                        | Inputs                                                                                                          | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `release`                        | `environment` (`production` or `preview`, default `production`), `apps` (`changed` or `all`, default `changed`) | Dispatches a release of the `production` head (always dispatch anew; never re-run an older run). On `production`, runs `database` and `deploy`; with `apps: all`, builds, checks and promotes every app regardless of its live commit so changed Vercel variables reach users (check that the plan step logged `build` for admin, donor and missionary). On `preview`, runs `database` (`migrate`, `gates`, `record-heads`) against `release-preview` and skips `deploy` — still from branch `production` only, so it cannot rehearse an unreleased commit on `develop` |
| `set-environment-marker`         | `environment`, `marker`, `confirmation: <ref>:<marker>`                                                         | Moves the marker forward only: disposable to shared to production. Waits for the owner's approval in the environment `release-owner-approval` (plan 7.5)                                                                                                                                                                                                                                                                                                                                                                                                                |
| `first-rebuild`                  | `environment`, `census_signoff`, `confirmation: rebuild <ref>`                                                  | The first rebuild, retryable before either head is recorded on an unmarked or disposable database: put the platform's default privileges back, drop what migrations made, apply every migration, seed, replace the seeded logins' password, Payload migrations, gates, heads. Takes the owner's census sign-off (a link to the issue or comment), or `empty-project` for a new project, which the job checks is empty. Waits for the owner's approval in `release-owner-approval`                                                                                       |
| `set-cms-role-passwords`         | `environment`                                                                                                   | Makes `cms_owner` and `cms_runtime` log in with the secrets: a role whose secret already logs in is left alone, and one refused for its password is set and verified within the bound. For rotation and after a restore (plan 8.5)                                                                                                                                                                                                                                                                                                                                      |
| `replace-seeded-login-passwords` | `environment`                                                                                                   | Gives every login that still carries a password the repository publishes `RELEASE_SEED_LOGIN_PASSWORD` instead. Resets nothing and changes no other login. The repair after a rebuild that stopped between its seed and that replacement ([below](#if-seeded-logins-keep-a-published-password))                                                                                                                                                                                                                                                                         |

The marker change and the first rebuild run only after a required reviewer of
the GitHub environment `release-owner-approval` approves the run's
`owner-approval` job. That environment holds no secret; the job that does the
work starts only once it is approved, and a rejected approval skips it.

An approval is good for one run attempt. `owner-approval` records the attempt
it was approved in, and the `database` job's first rebuild and the `marker`
job run only in that attempt. So **Re-run failed jobs**, or a re-run of one
job, changes nothing: the work job is skipped, because the approval belongs to
the earlier attempt. To repeat a first rebuild or a marker change that
stopped, fix the cause, then choose **Re-run all jobs** on that run (GitHub
asks the owner again) or dispatch the operation anew.

While an approval is pending, its run holds the workflow's concurrency group:
`release-production` for the `production` environment, `preview-database`
for `preview`. Every push to `production` (or every preview rebuild) queues
behind it until the owner approves or rejects, so answer a pending approval
promptly, or reject it, before anything else must release.

Only SCRAM-SHA-256 verifiers computed on the runner reach the database for
the CMS roles, and only an Argon2id verifier for the seeded logins; the plain
passwords never appear in SQL, argv or logs.

### The CMS role passwords

The shared pooler of a hosted project caches each role's credentials for a
while. A login right after `ALTER ROLE ... PASSWORD` can be refused although
the new password is right, and repeated refusals trip the pooler's circuit
breaker, which blocks the client (Supabase, "Supavisor error: password
authentication failed after rotating database password"). Supavisor v2.10.1
(commit `83ca93e1`, its newest tag on 18 November 2026) blocks a project's
client address for 120 seconds after 10 refused logins in 150 seconds;
Supabase does not publish which version its pooler runs, so for hosted that
bound is an estimate. Setting the
same passwords again on every release made this happen: the second rebuild of
the preview project stopped at "password authentication failed for user
cms_owner", and the same login succeeded 80 seconds later. On the rotation
proof that followed the fix, each new password logged in on the second
attempt, 36 and 37 seconds after its change.

So the step first logs in as each role with its secret.

- The login works: the password is already right, and nothing changes. This
  is every ordinary release.
- The login is refused for the password, in one of two forms only, as
  Supavisor v2.10.1 words them, and as the preview project's pooler answered
  on 18 November 2026: "password authentication failed for user"
  naming that role, or "(EAUTHQUERY) unsupported or invalid secret format"
  for a role with no usable password. The step sets the password once, from a verifier
  computed on the runner, then logs in again at once, after 30 seconds and
  after 90 seconds (`ROLE_LOGIN_VERIFICATION` in
  `scripts/release/release-database.mjs`). That is a rotation, a restore from
  backup (plan 8.5) or a role just made. One role costs at most four refused
  logins, the two roles of a run at most eight.
- The login is refused for any other reason: any other EAUTHQUERY reason,
  such as a failed or timed-out auth query; a refusal naming another user; no
  route; TLS; the role's connection limit; the circuit breaker. The step stops
  at once. The refused role's password is unchanged; an earlier role may
  already have its new password.

Runs close together are the one case the step cannot tell apart. A run that
starts within minutes of another run's password change can meet a pooler
node that still holds the old salt. That node refuses the right password in
the first form above, so the step sets the password again, and the new salt
starts the wait anew. Waiting two minutes after a run that changed a password
is the only mitigation. Newer Supavisor marks such a refusal with the hint
"The password for this user was recently changed"; the preview project's
pooler showed none on 18 November 2026.

### If the CMS role passwords stop a run

If a new password is still refused after 90 seconds, or a login after the
change is refused for another reason, the step stops. The password is set in
the database either way. The stop says what the run skipped and what to run
next. In every case, wait two minutes first, and never retry in a loop.

- **`set-cms-role-passwords`:** dispatch it again.
- **A release (`migrate`):** Supabase migrations may already be applied. It stopped before Payload's migrations, the
  gates, the heads and the deployment, so nothing was deployed. Dispatch
  **Release** anew from branch `production` (operation `release`); do not use
  Re-run on the stopped run.
- **The preview rebuild:** it stopped after the reset and the seed, before
  Payload's migrations, the gates and the heads. Rebuild again.
- **`first-rebuild`:** fix the refusal, then dispatch `first-rebuild` again with the census link, typed confirmation and fresh owner approval. It is allowed only before either head is recorded, on an unmarked or `disposable` database.

A password that logs in by then is left alone, so none of these sets it again.

A login refused for a reason the step does not recognise (anything but the
two forms above: the pooler, TLS, the role's connection limit, the circuit
breaker) leaves the password of that role unchanged. A password verified earlier in the same step stays changed; completed Supabase migrations also remain applied. The stop names the
refusal and says what to run next for the operation it stopped: fix what
the refusal names (for the circuit breaker, wait two minutes), then the same
next step as in the list above. A TLS refusal that is a certificate
verification error (`certificate verify failed`) leads to
[If the CA is rotated or expires](#if-the-ca-is-rotated-or-expires): Supabase
may have rotated the project's CA, and step 2 there checks that the pooler
chains to the new one. After fixing TLS for an unfinished first rebuild,
dispatch `first-rebuild` again with the census link, typed confirmation and
fresh owner approval. A `disposable` marker alone does not admit an ordinary
release on a first-only database with no recorded head.

### Seeded logins on a hosted rebuild

`supabase/seed.sql` creates logins (today `demo-owner@givehope.test`) whose
password is published in the repository. Local and CI databases keep it. A
hosted database never does (record D-24): every hosted rebuild, the first
rebuild and the preview rebuild alike, stops before it resets anything unless
`RELEASE_SEED_LOGIN_PASSWORD` holds 32 to 72 printable ASCII characters, and
right after the reset and seed, before anything else uses the database, gives
every login whose stored hash matches a password the seed publishes the
release environment's password instead (`replaceSeededLoginPasswords` in
`scripts/release/release-database.mjs`). Only an Argon2id verifier computed on
the runner reaches the server, in the form Supabase Auth verifies; logins
that do not carry a published password are left alone. The step stops if any
login still carries one. Anyone who signs in as a seeded login on a hosted
project uses that secret. `bun run seed:demo:users` is a separate local-only
tool. It refuses every hosted project, regardless of the password.

The replacement runs after any reset that was attempted, whatever the reset's
outcome, because a reset that fails after its seed has already put the
published password in place. If the replacement itself fails, the step stops
with "Seeded logins may still carry the password published in the
repository". From then on every release of that database stops at its
preflight, which refuses a database where any login still carries a published
password, until the repair below has run.

### If seeded logins keep a published password

A rebuild that stopped between its seed and the replacement (the step failed,
or the runner was lost) leaves the demo logins with their published password,
and anyone who knows it can sign in. The release job's preflight then stops
with "N login(s) carry a password published in the repository", and a
rebuild with "Seeded logins may still carry the password published in the
repository".

1. Do not use the database, and do not promote anything built against it.
2. Read the failed run's log and fix what stopped it.
3. Dispatch **Release**, branch `production`, operation
   `replace-seeded-login-passwords`, with the affected `environment`. It needs
   no approval: it resets nothing, and it changes only the logins whose stored
   hash matches a password the repository publishes, giving them
   `RELEASE_SEED_LOGIN_PASSWORD` as the rebuild would have.
   Check: the run's log says "Replaced the published password of N seeded
   login(s)", and signing in as `demo-owner@givehope.test` with
   `demo-password` fails.
4. Resume the operation that stopped:
   - Unfinished first rebuild, no recorded head: dispatch `first-rebuild` again
     with the census link, typed confirmation and fresh owner approval. The
     password repair did not complete the reset, migrations or gates.
   - Ordinary release with recorded heads: after the repair, dispatch
     **Release** anew from branch `production` (operation `release`); do not
     use Re-run on the stopped run.
   - Ordinary disposable preview rebuild: rerun the preview workflow, which
     repeats the replacement.

### Why the first rebuild alone may reset an unmarked database

Every reset in the repository goes through WP1.1's reset rule: the
`bun run supabase` wrapper and `requireDisposableDatabase`
(`scripts/lib/environment-marker.mjs`) refuse a database not marked
`disposable`, and a database with no marker counts as not disposable. The
preview rebuild follows that rule twice: the job calls
`requireDisposableDatabase`, then resets through the wrapper.

The one-off first rebuild cannot: a hosted database that predates WP1 has no
marker by definition. It is the one exception plan 7.5 names ("the first
rebuild of each … is a named one-off step of the job that takes the census
sign-off as its input"). So `first-rebuild` runs the pinned Supabase CLI
directly (`supabase db reset --db-url …`, the CLI the job installed, after
checking that it reports the version `scripts/supabase-cli.mjs` pins), and
nothing else does. It exists only in the
release job's dispatched `first-rebuild` step, from the `production`
branch, and runs only after all of these hold:

- the connection addresses the environment's configured project, never one
  its environment refuses, as `postgres`, over TLS;
- neither ledger has a recorded head and the marker is absent or `disposable`. A `shared` or `production` marker always refuses this operation;
- the input is the owner's census sign-off, a link to the issue or comment in
  `Asymmetric-al/core`, or `empty-project` for a new project, which the job
  checks has no marker, public relations or Supabase migration ledger. A retry on a nonempty project needs the census link;
- the operator typed `rebuild <ref>`;
- the owner approved the run in the environment `release-owner-approval`;
- `RELEASE_SEED_LOGIN_PASSWORD` is set, so the seeded logins never keep the
  password published in the repository.

Both rebuild modes compare fixture counts with `supabase/seed-expectations.json` after reset and password replacement. A mismatch stops the rebuild before Payload. First-only release preflight does not count fixtures; it refuses a database with no recorded head and directs the operator to `first-rebuild`. The workflow records heads only after passing the gates. Direct `record-heads` must never stand in for completing those steps. ALWAYS triggers refuse DELETE and TRUNCATE of the heads table. The marker migration
writes `disposable` when `public.profiles`, `public.donors` and
`public.donations` are empty, as they are after the reset; Auth rows do not
count. If the marker does not read `disposable`, the step stops there, before
the CMS role passwords and Payload's migrations, and says what it read. The
preview rebuild makes the same check.

### Why both rebuilds clear the database before the reset

The pinned CLI's `drop.sql` drops everything in one transaction, and Postgres
keeps a lock for every object until that transaction ends. A database that
holds the whole chain has more objects than a small instance has room for, and
the reset stops with `53200` ("out of shared memory", "You might need to
increase max_locks_per_transaction"). So both rebuilds first drop the views,
constraints, tables and routines of `public` and the schemas `cms`, `private`,
`authz` and `tenant_guard` in steps that each commit. They start after every
check above and after the default privileges are back, and leave the schema
`platform` with the marker and the heads to the reset. If this step or the
reset stops part way, the same recovery applies
([below](#what-a-reset-keeps-of-the-default-privileges)).

### What the first rebuild does not remove

The pinned CLI's reset (`drop.sql` of Supabase CLI 2.121.0) drops every schema
that neither the platform nor an extension owns, the extensions outside its
keep list, every object in `public` and every policy, and truncates `auth` and
the migration ledger. A project with a history keeps the rest:

- the schemas `pgmq`, `vault`, `extensions`, `pgsodium` and `pgtle`, and every
  schema an extension created or `supabase_admin` owns. A queue's tables in
  `pgmq` survive the drop of the `pgmq` extension;
- the extensions the reset keeps (`pg_graphql`, `pg_net`,
  `pg_stat_statements`, `pgcrypto`, `pgjwt`, `pgsodium`, `plpgsql`,
  `supabase_vault`, `uuid-ossp`) and their rows, such as `vault.secrets` and
  `net._http_response`;
- the cluster's roles, Storage buckets and objects, Edge Functions and their
  secrets, the project's Auth, API and Storage settings, and anything outside
  Supabase aimed at the project, such as a provider's webhook endpoint;
- the default privileges `postgres` holds in `public`. These the rebuild
  itself puts back before the reset
  ([below](#what-a-reset-keeps-of-the-default-privileges)); nothing is done
  by hand.

They are removed by hand, once, after the rebuild and before its gates, each
object listed before it goes:

1. Edge Functions: `supabase functions delete <slug> --project-ref <ref>`; their
   secrets: `supabase secrets unset <NAME> --project-ref <ref>`.
2. In one transaction as `postgres`, with each count checked before the commit:
   the named `vault.secrets` rows, the `net._http_response` rows, the leftover
   tables in `pgmq`, then the `pgmq` schema once it is empty.
3. Outside Supabase: disable, do not delete, what still calls the removed
   functions, in test mode.

Then `gates` finds nothing that exists only on the target. On 18 November 2026
the preview project lost the legacy Stripe sync engine this way: three Edge
Functions (`stripe-setup`, `stripe-webhook`, `stripe-worker`), the function
secret `STRIPE_SECRET_KEY`, three `vault.secrets` rows, two `pgmq` queue
tables with the `pgmq` schema, six `net._http_response` rows, and the Stripe
test-mode endpoint that called the webhook function, now disabled
(`docs/audits/core-crm-cms-database-proofs/wp16-hosted-proofs.md`). The
function secret `MANAGEMENT_API_URL` followed later that day. The census
found none of these objects in development.

### What a reset keeps of the default privileges

The reset never drops `public`, so it keeps the default privileges `postgres`
holds there: they belong to a role and a schema, not to any object the reset
drops. The chain changes them. Stage 1 closes them for `anon` and
`authenticated` (`20261117034926_close_default_privileges_and_demo_grants`),
and `20270320010000_al2671_drop_tenant_stripe_keys_and_default_privs` takes
EXECUTE on the functions `postgres` creates away from `PUBLIC` in every schema.
So a rebuild of a project that was already rebuilt used to start from the
previous chain's end state, not where a fresh project starts. The functions in
`public` made before that migration, which have no grant of their own, then
lacked the EXECUTE grants to `anon` and `authenticated` that a fresh project
gives them. On 18 November 2026 that stopped the recovery of the preview
project at its gates: 15 such functions, their access lists the only
difference.

Both rebuilds therefore put the platform's default privileges back before
the reset, from `scripts/sql/hosted-default-privileges.sql`, the file the
replay applies before the chain. Every statement in it runs as `postgres`,
which owns those defaults and owns the database, so it may grant on `public`.
The file runs in one transaction: if it fails part way, nothing of it
applies, the rebuild stops and nothing is reset. The chain makes one entry
for every schema, the revoke of EXECUTE on functions from `PUBLIC`; the file
grants it back, which removes it. The file only grants, so any other default
privilege of `postgres` would survive it and the reset: a grant to another
role in `public`, or an entry for every schema such as a grant on tables.
The gates would then fail only after the reset. So the
step works out from the file, in a transaction it rolls back, what a replay
starts from, and commits the restore only when `postgres`'s default
privileges are exactly that and it holds none for every schema. Otherwise
the rebuild stops before the reset, naming each entry ("unexpected in
public tables:…", "in every schema functions:…"). Remove each, or record why
it stays, then rebuild. Both rebuilds check the
pinned CLI before this step, so a wrong CLI stops them before they touch the
database. `migrate` never resets and never touches default privileges: the
chain's own changes to them stand. The release real-stack suite proves the rebuild against a model of
the reset: a database built with the chain, then reset by a hand copy of the
pinned CLI's `drop.sql` (2.121.0; a test fails when the pin moves),
fingerprints equal to a fresh replay. The model cannot show what a
non-superuser `postgres` or a different `drop.sql` would do; the hosted
rebuilds of 18 November 2026 did.

**If the reset fails after this step.** The restore has reopened the
defaults of `postgres` in `public` to `anon` and `authenticated`, and the
chain closes them again. So the rebuild reads, in one query, the marker and
whether those defaults are still open, and its stop names the case:

| What the stop reads                                  | How far the chain got                               | What to run next                                                                                                |
| ---------------------------------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| No marker                                            | Reset did not complete                              | Fix the cause; dispatch `first-rebuild` again with the census link and fresh approval, provided no head exists. |
| `disposable`, ordinary preview rebuild               | The chain may or may not have closed the defaults   | Fix the cause and rebuild preview again.                                                                        |
| `disposable`, first rebuild, defaults open or closed | The reset may have stopped before or during seeding | Fix the cause; dispatch `first-rebuild` again with the census link and fresh approval. Neither head may exist.  |
| `shared`, `production`, or any recorded head         | Not eligible for first rebuild                      | Stop. Do not remove the marker or heads; investigate with the owner.                                            |
| Database unreadable                                  | Unknown                                             | Restore connectivity and inspect its marker, heads and defaults before choosing a guarded operation.            |

Preflight also stops if `postgres` grants default privileges to `anon`,
`authenticated`, or `PUBLIC`, globally or in schema `public`. This does not
mean a rebuild failed. In `psql`, use `\ddp` to find the object type, grantee
and scope. Revoke the offending grant at the same scope, then dispatch
**Release** anew from branch `production` (operation `release`); do not use
Re-run on the stopped run. For example, for a global table grant use
`ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE SELECT ON TABLES FROM PUBLIC;`.
For a schema grant add `IN SCHEMA public` before `REVOKE`. Use the privileges,
object type and grantee actually listed. A revoke changes defaults for future
objects, not grants on existing ones. `first-rebuild` is an option only if
neither head is recorded and the marker is absent or `disposable`.

Since review H1 the gate also
reads these default privileges, and those of `postgres` for every schema
(the schema fingerprint, version 2), so a release would stop at its gates
rather than deploy over them.

### Pull requests that carry a migration

`.github/workflows/qa-smoke-preview-deploy.yml` keeps its per-pull-request
group, which cancels a superseded run, for pull requests without a migration.
A pull request that changes `supabase/migrations/` or
`apps/admin/src/migrations/` instead runs the `preview-database` job
(`preview-database-smoke`), in one repository-wide group (`preview-database`)
that never cancels and queues the rest (`queue: max`).

**Rehearsing an unreleased commit.** `.github/workflows/release.yml` refuses
any ref other than `production`, so it cannot rehearse an unreleased commit on
`develop`. The `preview-database` job (`preview-database-smoke`) in
`.github/workflows/qa-smoke-preview-deploy.yml` is the rehearsal path for
unreleased commits, with two distinct triggers:

1. **Rehearsing a release candidate by commit SHA (recommended before a
   release, including `develop`'s tip when the latest PR has no migration):**
   dispatch `qa-smoke-preview-deploy.yml` from `develop` with `commit_sha` set
   to one full 40-character lowercase hexadecimal commit SHA that is the head
   of a branch in `Asymmetric-al/core` (and `pr_number` blank). That dispatch
   skips the `deploy` job entirely, validates the SHA via GitHub's
   `repos/<repo>/commits/<sha>/branches-where-head` check before checkout or
   any secret-reading step, checks out only that SHA, runs only
   `preview-database` under `release-preview`, **never** runs any Vercel or
   Playwright step regardless of `PREVIEW_DATABASE_VERCEL_ENVIRONMENT_READY`,
   posts no PR comment, and writes the result to the GitHub Actions job
   summary. Because **Resolve rehearsal target** requires the commit to be the
   head of a branch in `Asymmetric-al/core`, it does **not** accept fork-only
   commits, unbranched/dangling commits, or older non-head commits on `develop`
   or any other branch; any of those, a bad or unknown SHA, passing both
   `commit_sha` and `pr_number`, or dispatching with neither input fails
   **red** before checkout or any database step runs — never a silent green
   no-op.
2. **Automatic rehearsal on a migration pull request:** on a non-draft,
   non-fork pull request based on `develop` that changes `supabase/migrations/`
   or `apps/admin/src/migrations/`, adding label `qa:smoke` runs
   `preview-database` and posts the `<!-- preview-database-smoke -->` PR
   comment. Label `qa:smoke` is **required** even when dispatching
   `qa-smoke-preview-deploy.yml` with `pr_number`: dispatching `pr_number` on
   an unlabelled PR stops at **Gate PR**, exits `0`, and skips
   `preview-database` (a silent green no-op that rehearsed nothing). Do **not**
   add `qa:smoke` to a PR that carries no migration: that runs the ordinary
   `deploy` job, which deploys paid Vercel previews (`admin` on the `turbo`
   build machine).

To confirm a rehearsal actually ran (and was not skipped), verify that the
`preview-database-smoke` job ran (not skipped), ended green, and its job
summary (for `commit_sha` dispatch) or PR comment
(`<!-- preview-database-smoke -->`, for a labelled migration PR) reads
`Result: DATABASE REHEARSAL PASS` (or `Result: PASS` once hosted preview is
enabled on a migration PR) naming `btewedpsxwsjczvmegby` and the rehearsed
commit SHA. The job runs under GitHub environment `release-preview`
(`RELEASE_ENVIRONMENT=preview`) and holds only the preview project's
credentials:

- **Database rehearsal (always runs):** target validation and exact-SHA
  checkout, identical runner setup and fresh-DB replay (`--hosted-defaults` +
  Payload migrations + `replay-fingerprint.json`), then `preview-rebuild` on
  disposable `btewedpsxwsjczvmegby` (defaults restore, `db reset`, seed,
  Argon2id demo password, seed counts, CMS role passwords, Payload
  `cms:migrate`, Site presentation sweep), catalog and fingerprint `gates`, and
  `record-heads`.
- **Hosted Vercel preview and smoke (gated, PR path only):** deploying to the
  Vercel custom environment `preview-database`, installing Playwright Chromium,
  and running headless hosted smoke run **only** on the labelled migration-PR
  path when `PREVIEW_DATABASE_VERCEL_ENVIRONMENT_READY` is set to `true` (any
  letter case; GitHub Actions `==` is case-insensitive). Because `vars.*` reads
  both repository and environment variables, keep that variable unset (or not
  `true`) in **both** the repository and the `release-preview` environment while
  the Vercel `preview-database` custom environment stays deferred on cost
  (D-38). On a `commit_sha` dispatch, Vercel and Playwright never run regardless
  of that variable. While they are skipped, nothing in `preview-database`
  touches Vercel or Playwright, the job ends green after **Record the expected
  migration heads**, and its report reads `Result: DATABASE REHEARSAL PASS` and
  explains why hosted preview did not run. If target validation or any replay or
  database step fails or skips, the job fails red and the report reads
  `Result: FAIL`, naming the failed step(s) and the step(s) that did not run
  (without claiming the database was rebuilt on a pre-rebuild or rebuild
  failure); if the run is cancelled, it reports `Result: CANCELLED`.
- **Production-project refusal:** `preview-database` pins
  `environment: release-preview` and `RELEASE_ENVIRONMENT: preview`.
  `scripts/release/lib/release-environment.mjs` defines each environment's
  `forbiddenRefs` (forbidding `pnmlrbgjiqzzsthsoikm`, development — production's
  database until WP11 — in `preview`).
  `scripts/release/lib/database-target.mjs` (`assertDatabaseTarget`) enforces
  `forbiddenRefs` across `preview-rebuild`, `gates`, `record-heads`, and
  `scripts/cms/sweep-site-presentations.mjs`, and
  `scripts/release/release-database.mjs` (`assertTarget`) enforces them before
  invoking Payload's target check (`scripts/cms/lib/migration-target.mjs`,
  which checks project ref, `cms_owner` role, TLS, and CA), regardless of what
  secrets hold. Both `preview-rebuild` and `scripts/supabase-cli.mjs` also
  independently require `platform.environment_kind() = 'disposable'` before any
  reset.
- **What `preview-database` proves and cannot prove:** it proves runner setup
  (Node.js, pinned Supabase CLI, pinned Bun, runtime guard), fresh replay,
  full-chain hosted `db reset` + seed + Argon2id + CMS role passwords +
  Payload `cms:migrate` + Site presentation sweep, catalog and fingerprint
  gates, and `record-heads`. It **cannot** prove incremental `supabase db push`
  against live rows and locks, `migrate` preflight checks (order, drift,
  existing Site presentations), production Vercel staging/promotion/`verifyLive`,
  or Inngest `register-jobs`. (An incremental `migrate` + `gates` + `record-heads`
  without `deploy` can be run on `preview` only via `release.yml` from branch
  `production` after merge.)

### The request-tenant policies: after the first release's apps, never below them

Once WP3a's tenant-record migrations (`20261120130001` and later) are applied, the WP2b rollback cannot be run as written. Its ledger guard requires `20261119135300` to be newest. Do not edit the ledger to get around that check; use a forward fix or rebuild from the intended source chain (see [Tenant records and giving targets](#tenant-records-and-giving-targets-wp3a-part-1a-20261120130001-to-20261120130006)).

`20261119135300_request_tenant_policies.sql` (WP2b's second release,
AL-2675) makes the database read the tenant and the assignment from the
`x-asym-tenant` and `x-asym-assignment` request headers, which only the apps
of WP2b's first release send. An app that sends neither gets no row of a
tenant table. So:

- release this migration to an environment only after a release that carries
  the first release's apps has completed there;
- once it has shipped there, no application rollback goes below the first
  release, whether by _Instant Rollback_ or by a release of an older commit.

The database does not enforce the order: a rebuild from source applies the
whole chain to a database with no recorded heads, and a guard in the
migration would stop it (council R6).

No dispatched operation repairs the ledger or rolls this migration back, so
the procedures below run by hand, in bash, from a checkout of the
released commit.

#### Connecting as the job does

The address is the one the environment's `RELEASE_DATABASE_URL` holds,
without its password: `postgres.<ref>` on the project's session pooler, with
`sslmode=verify-full` once, and the project's CA as `sslrootcert`, a file you
take and check as steps 1 and 2 of
[If the CA is rotated or expires](#if-the-ca-is-rotated-or-expires) say
([The database's certificate](#the-databases-certificate)). The password is
the project's database password, which the owner holds (GitHub never shows a
secret's value). As in the job, it goes in `PGPASSWORD`, never on a command
line; type it at a prompt that does not echo it. Set `PGREQUIREAUTH` as the
job does for every hosted connection, and use `psql` 16 or later, whose libpq
honours it:

```sh
DB='postgresql://postgres.<ref>@<pooler host>:5432/postgres?sslmode=verify-full&sslrootcert=<CA file>'
read -rs PGPASSWORD && export PGPASSWORD
export PGREQUIREAUTH=scram-sha-256
psql --version
supabase --version
```

Run the Supabase CLI as the job does: the version `scripts/supabase-cli.mjs`
pins (2.121.0) first on the `PATH`, which `supabase --version` must print,
and `SUPABASE_CLI_FORCE_PINNED=1` on the command, under which the repository's
wrapper runs only that binary, never fetches one, and stops if the one on the
`PATH` reports another version. The CLI reads the password from `PGPASSWORD`
for a `--db-url` that carries none, and the CA from the address's
`sslrootcert`, as the job's `db push` does. Each repair below keeps its exit
status, checks the ledger, and then removes the password and `PGREQUIREAUTH`
on either outcome. Dispatch the release again only after a repair that exited
0 and whose check reads as its step says.

#### If the migration committed but its ledger row is missing

A file that commits its own transaction can commit while the job stops
before the ledger records it. A second push then runs the file again, and the
file fails at a statement that cannot run twice. Do not edit the file
(council R9). The steps need three things: where the file's second run
fails, a read-only check that is true only once its transaction has
committed, and its version. This section gives them for `20261119135300`,
the worked example below. Each of `20261125050000` to `20261125050500`
(WP5 part 1) gives its own three in its header, under "Recovery."; use them
in place of the example's. `20261126010000`, `20261126020000`,
`20261126020100`, `20261126020200` and 37 of the 43 newer SQL migrations from
`20261126030000` through `20261127120200` (33 in release 7 through
`20261127070100` and 10 in release 8 through `20261127120200`; 206 non-rollback
SQL files in total) give their own three in their headers under "Recovery." too.
`20261125010000`, `20261125010100`, `20261125040000`, `20261125070000`,
`20261125070100`, `20261125080000`, `20261126170000` through `20261126170400`,
and `20261126190000` give none: work the three out from the file, as the
worked example does, before any repair.

Every forward migration newer than `20270356010000` that runs its own
`BEGIN ... COMMIT` gives the first two in its header, and its version is the
one its file name starts with: `bun run verify:migration-file-rules` (CI's
integrity job and the preflight) refuses one whose header has no "Recovery."
paragraph that says where a second run fails (or that the file runs again
unchanged) and gives a `SELECT` that only reads and is true only once the file
has committed. It also refuses a paragraph that names only another file's
version. The check stands in the prose, with `SELECT` and `FROM` in capitals,
where it ends at its `;` or at the period that closes its sentence, or whole
between a line `Check begins` and a line `Check ends`, in the paragraph, or
elsewhere in the header when the paragraph mentions the check. The same gate
requires each such file to bound its lock waits: `supabase/AGENTS.md`, "Locks on
large tables". It reads the form only, never whether the header is right:
before you repair the ledger, compare the check, and where the second run
stops, with what the file does.

The 103 forward migrations from `20270255010000` through `20270356010000` were
merged before that rule. Each was applied twice to a replayed database without
rows: a second run either succeeds or stops at one statement, and leaves the
catalog unchanged. 22 of those that stop have no "Recovery." paragraph:

- `20270268110000`, `20270271040000`, `20270276070000`, `20270276090000`,
  `20270277040000`, `20270311060000`, `20270311140000`, `20270312030000`,
  `20270313070000`, `20270319020000`, `20270320020000`, `20270321510000` and
  `20270349010000` carry a read-only check in their header all the same: use it.
  Before the file has committed, `20270311140000`'s answers two empty columns,
  and `20270313070000`'s stops with "function ... does not exist".
- The other nine carry none. Use these, each `false` before its file has
  committed and `true` after:

  | File             | A second run stops with | Check                                                                                                                                                  |
  | ---------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
  | `20270276120000` | `42723`                 | `SELECT to_regprocedure('public.set_own_member_care(uuid,boolean,text)') IS NOT NULL`                                                                  |
  | `20270311030000` | `42723`                 | `SELECT to_regprocedure('private.refresh_task_attention(uuid,uuid)') IS NOT NULL`                                                                      |
  | `20270311070000` | `42723`                 | `SELECT to_regprocedure('private.unavailable_site_funds(public.site_releases)') IS NOT NULL`                                                           |
  | `20270311080000` | `42P07`                 | `SELECT to_regclass('private.workflow_mail_outcomes') IS NOT NULL`                                                                                     |
  | `20270311160000` | `P0001`                 | `SELECT pg_get_functiondef('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)'::regprocedure) LIKE '%IF c.observed_at<e.event_created_at THEN%'` |
  | `20270311170000` | `P0001`                 | `SELECT pg_get_functiondef('private.claim_site_domain(uuid,uuid,timestamptz,jsonb)'::regprocedure) LIKE '%site_domain_control_renewed%'`               |
  | `20270311200000` | `42723`                 | `SELECT to_regprocedure('private.check_support_snooze()') IS NOT NULL`                                                                                 |
  | `20270313030000` | `42723`                 | `SELECT to_regprocedure('private.split_by_weight(bigint,bigint[])') IS NOT NULL`                                                                       |
  | `20270313033000` | `42723`                 | `SELECT to_regprocedure('public.missionary_posted_gift_history(date)') IS NOT NULL`                                                                    |

WP7 4b's committed-check (`20261208010000`, in its header) answers `false` once WP4b Wave 3 (`20270144010000`) has committed, because Wave 3 grants `authenticated` `SELECT` on `public.locations` under "locations staff tenant select": during a ledger recovery at or after Wave 3, a `false` from that check does not mean 4b is missing, so do not run 4b again on it (`tests/unit/acceptance/issue-2680/anon-closed-migration.realstack.acceptance.test.ts`, the check's case).

**`20260704140000` (donor matching) cannot simply run again after an interrupted index build (AL-2671).** It runs no transaction of its own: its two `CREATE INDEX CONCURRENTLY IF NOT EXISTS` (the unique `public.donors_tenant_id_id_uidx` and `public.donors_tenant_lower_email_idx`) each commit on their own. A build stopped part way (a cancelled run, a lost connection, a lock wait cut short) leaves its index invalid, and the next run's `IF NOT EXISTS` keeps the invalid index. With `donors_tenant_id_id_uidx` invalid, the run then stops at the file's first foreign key to `public.donors (tenant_id, id)` with `42830` ("there is no unique constraint matching given keys for referenced table \"donors\""), and the chain stops there; with `donors_tenant_lower_email_idx` invalid, the run passes and the invalid-index gate refuses the database. Only a database that has not yet applied this file meets this: a new project, a preview rebuild, or a restore rehearsal built from the migrations. Before you dispatch again after a stop in this file, run this read-only check:

```sql
SELECT c.relname, i.indisvalid
FROM pg_catalog.pg_index i
JOIN pg_catalog.pg_class c ON c.oid = i.indexrelid
WHERE c.oid IN (
  to_regclass('public.donors_tenant_id_id_uidx'),
  to_regclass('public.donors_tenant_lower_email_idx')
);
```

For each row that reads `f`, run, outside any transaction, `DROP INDEX CONCURRENTLY IF EXISTS public.<relname>;`, then dispatch again: the file builds the index afresh and runs on. If the ledger already holds `20260704140000` and the invalid-index gate names `donors_tenant_lower_email_idx`, drop it the same way and build it again by hand with the file's own statement, `CREATE INDEX CONCURRENTLY donors_tenant_lower_email_idx ON public.donors (tenant_id, lower(email));`. Run that same statement when the ledger holds the file and the check returns no row for this index: the drop finished and the build did not. Never mark `20260704140000` applied while either index reads `f`, and do not edit the file (council R9).

**Batch tenant key (`20270152000100`–`20270152020000`) and donor key (`20270155010000`–`20270157010000`) recovery (AL-2671).**

- **`20270152000100`–`20270152000500`, `20270152020000`, `20270155010000`, and `20270157010000` are idempotent on direct fresh dispatch**, even after a commit-before-ledger-write gap or an interrupted concurrent build or drop. `20270152000100`–`20270152000500` and `20270155010000` drop any invalid or unattached index before rebuilding concurrently; `20270152020000` repeats `VALIDATE CONSTRAINT` as a no-op on already-validated constraints; `20270157010000` drops `public.donors_tenant_party_idx` with `DROP INDEX CONCURRENTLY IF EXISTS`. Resolve any blocking cause (for example duplicate donor rows or lock contention) and start a fresh dispatch rather than repairing the ledger. **Never** mark a concurrent-build migration applied with `supabase migration repair --status applied` when its index has `indisvalid = false` (`to_regclass(...) IS NOT NULL` still returns `true` for an invalid index, and marking it applied makes `20270152010000` or `20270156010000` fail with `SQLSTATE 55000`, `index "..." is not valid`).
- **`20270207010000` (AL-2681) is idempotent on direct fresh dispatch** in the same way: it drops `public.posted_gifts_tenant_gift_date_idx` with `DROP INDEX CONCURRENTLY IF EXISTS`, valid or invalid, and builds it again concurrently. Resolve any blocking cause (for example a long transaction or lock contention on `public.posted_gifts`) and start a fresh dispatch; never mark it applied while the index has `indisvalid = false`.
- **`20270260010000`–`20270260050000` (AL-2671, FR-57) are idempotent on direct fresh dispatch** in the same way: each drops its one index (`public.audit_logs_tenant_resource_created_idx`, `public.audit_logs_tenant_user_action_created_idx`, `public.post_comments_tenant_created_idx`, `public.post_comments_post_created_idx`, `public.post_comments_parent_idx`) with `DROP INDEX CONCURRENTLY IF EXISTS`, valid or invalid, and builds it again concurrently. Resolve any blocking cause (for example a long transaction or lock contention on `public.audit_logs` or `public.post_comments`) and start a fresh dispatch; never mark one applied while its index has `indisvalid = false`.
- **`20270328010000` (AL-2671, FR-129) is idempotent on direct fresh dispatch** in the same way: it drops `public.stripe_connect_events_open_refund_dispute_idx` with `DROP INDEX CONCURRENTLY IF EXISTS`, valid or invalid, and builds it again concurrently. Resolve any blocking cause (for example a long transaction or lock contention on `public.stripe_connect_events`) and start a fresh dispatch; never mark it applied while the index has `indisvalid = false`.
- **`20270332010000` (AL-2671, FR-133) is idempotent on direct fresh dispatch** in the same way: it drops `public.stripe_connect_events_to_process_idx` with `DROP INDEX CONCURRENTLY IF EXISTS`, valid or invalid, and builds it again concurrently. Resolve any blocking cause (for example a long transaction or lock contention on `public.stripe_connect_events`) and start a fresh dispatch; never mark it applied while the index has `indisvalid = false`.
- **`20270347510000` and `20270347520000` (AL-2671, FR-41) are idempotent on direct fresh dispatch** in the same way: each drops its one index (`public.posted_gift_lines_report_idx`, `public.posted_gifts_report_idx`) with `DROP INDEX CONCURRENTLY IF EXISTS`, valid or invalid, and builds it again concurrently. Resolve any blocking cause (for example a long transaction or lock contention on `public.posted_gift_lines` or `public.posted_gifts`) and start a fresh dispatch; never mark either applied while its index has `indisvalid = false`.
- **`20270356005000` (AL-2671, FR-54) is idempotent on direct fresh dispatch** in the same way: it drops `public.stripe_connect_events_card_updates` with `DROP INDEX CONCURRENTLY IF EXISTS`, valid or invalid, and builds it again concurrently. Resolve any blocking cause (for example a long transaction or lock contention on `public.stripe_connect_events`) and start a fresh dispatch; never mark it applied while the index has `indisvalid = false`.
- **`20270357105000` (AL-3702) is idempotent on direct fresh dispatch** in the same way: it drops `public.stripe_connect_events_unapplied_payment_idx` with `DROP INDEX CONCURRENTLY IF EXISTS`, valid or invalid, and builds it again concurrently. Resolve any blocking cause (for example a long transaction or lock contention on `public.stripe_connect_events`) and start a fresh dispatch; never mark it applied while the index has `indisvalid = false`.
- **`20270357366120` (AL-3702) is idempotent on direct fresh dispatch** in the same way: it drops `public.stripe_connect_events_reversal_messages_idx` with `DROP INDEX CONCURRENTLY IF EXISTS`, valid or invalid, and builds it again concurrently. Resolve any blocking cause (for example a long transaction or lock contention on `public.stripe_connect_events`) and start a fresh dispatch; never mark it applied while the index has `indisvalid = false`.
- **`20270357366579` (AL-3702) is idempotent on direct fresh dispatch.** Clear any blocking condition on `public.stripe_connect_events` first. The file drops `public.stripe_connect_events_ended_refund_totals` concurrently if present, even if invalid, then builds it again outside a transaction. Check `pg_index.indisvalid` before repairing a missing ledger row.
- **`20270357336000` (AL-2671, FR-52) is idempotent on direct fresh dispatch** in the same way: it drops `public.recurring_groups_tenant_donor_idx` with `DROP INDEX CONCURRENTLY IF EXISTS`, valid or invalid, and builds it again concurrently. Resolve any blocking cause (for example a long transaction or lock contention on `public.recurring_groups`) and start a fresh dispatch; never mark it applied while the index has `indisvalid = false`.
- **`20270357366587`–`20270357366590` (AL-2671, FR-222) are idempotent on direct fresh dispatch** in the same way: each drops its one index (`public.stripe_connect_events_unfinished_idx`, `public.stripe_connect_events_not_recurring_invoice_idx`, `public.staged_gifts_open_idx`, `public.donations_unpaid_intake_idx`) with `DROP INDEX CONCURRENTLY IF EXISTS`, valid or invalid, and builds it again concurrently. Resolve any blocking cause (for example a long transaction or lock contention on `public.stripe_connect_events`, `public.staged_gifts` or `public.donations`) and start a fresh dispatch; never mark one applied while its index has `indisvalid = false`.
- **`20270357366623` (AL-2671, FR-114) is idempotent on direct fresh dispatch** in the same way: it drops `public.donors_non_ascii_address_idx` with `DROP INDEX CONCURRENTLY IF EXISTS`, valid or invalid, and builds it again concurrently. Resolve any blocking cause (for example a long transaction or lock contention on `public.donors`) and start a fresh dispatch; never mark it applied while the index has `indisvalid = false`.
- **`20270326010000` (AL-2671, worker alias rule) requires a committed-check before ledger repair.** It runs in one transaction and starts by comparing the functions it replaces with the text it expects, so a second run after a commit-before-ledger-write gap fails at that first statement (`P0001`, "Unexpected definition of private.withheld_folded_names_for_parties") and changes nothing. Run the read-only check in its header, under "Recovery.", first: it reads `false`, never an error, before the file has committed and `true` after. Repair with `supabase migration repair --status applied 20270326010000` only when it reads `true`; when it reads `false`, resolve the blocking cause and start a fresh dispatch.
- **`20270357348200` (AL-2671, pages a restriction takes down) requires a committed-check before ledger repair.** It runs in one transaction and starts by comparing the functions it replaces with the text it expects, so a second run after a commit-before-ledger-write gap fails at that first statement (`P0001`, "Unexpected definition of private.withheld_folded_names_for_parties(uuid,uuid[])") and changes nothing. Run the read-only check in its header, under "Recovery.", first: it reads `false`, never an error, before the file has committed and `true` after. Repair with `supabase migration repair --status applied 20270357348200` only when it reads `true`; when it reads `false`, resolve the blocking cause and start a fresh dispatch.
- **`20270152010000` requires a committed-check before ledger repair.** Because it attaches five `UNIQUE` constraints using the indexes from `20270152000100`–`20270152000500` inside `BEGIN ... COMMIT`, a commit-before-ledger-write gap makes a blind rerun fail with `SQLSTATE 55000` (`index "staged_gifts_tenant_id_id_key" is already associated with a constraint`). Run this read-only check first and repair `20270152010000` with `supabase migration repair --status applied 20270152010000` only when both `unique_constraints_attached` and `composite_fks_present` read `t`:

  ```sql
  SELECT
    (
      SELECT count(*) = 5
      FROM pg_catalog.pg_constraint c
      JOIN pg_catalog.pg_class r ON r.oid = c.conrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = r.relnamespace
      JOIN pg_catalog.pg_index i ON i.indexrelid = c.conindid
      WHERE n.nspname = 'public'
        AND c.contype = 'u'
        AND i.indisvalid
        AND i.indisready
        AND (r.relname, c.conname) IN (
          ('staged_gifts', 'staged_gifts_tenant_id_id_key'),
          ('contribution_operation_batches', 'contribution_operation_batches_tenant_id_id_key'),
          ('contribution_operation_audit_events', 'contribution_operation_audit_events_tenant_id_id_key'),
          ('mission_control_tasks', 'mission_control_tasks_tenant_id_id_key'),
          ('email_send_logs', 'email_send_logs_tenant_id_id_key')
        )
    ) AS unique_constraints_attached,
    (
      SELECT count(*) = 10
      FROM pg_catalog.pg_constraint c
      JOIN pg_catalog.pg_class r ON r.oid = c.conrelid
      JOIN pg_catalog.pg_namespace n ON n.oid = r.relnamespace
      WHERE n.nspname = 'public'
        AND c.contype = 'f'
        AND (
          r.relname,
          c.conname,
          replace(
            regexp_replace(pg_catalog.pg_get_constraintdef(c.oid), ' NOT VALID$', ''),
            'REFERENCES public.',
            'REFERENCES '
          )
        ) IN (
          ('contribution_operation_batch_items', 'contribution_operation_batch_items_batch_id_fkey', 'FOREIGN KEY (tenant_id, batch_id) REFERENCES contribution_operation_batches(tenant_id, id) ON DELETE CASCADE'),
          ('contribution_operation_batch_items', 'contribution_operation_batch_items_donation_id_fkey', 'FOREIGN KEY (tenant_id, donation_id) REFERENCES donations(tenant_id, id) ON DELETE SET NULL (donation_id)'),
          ('contribution_operation_batch_items', 'contribution_operation_batch_items_staged_gift_id_fkey', 'FOREIGN KEY (tenant_id, staged_gift_id) REFERENCES staged_gifts(tenant_id, id) ON DELETE SET NULL (staged_gift_id)'),
          ('contribution_operation_batch_items', 'contribution_operation_batch_item_operation_audit_event_id_fkey', 'FOREIGN KEY (tenant_id, operation_audit_event_id) REFERENCES contribution_operation_audit_events(tenant_id, id) ON DELETE SET NULL (operation_audit_event_id)'),
          ('contribution_operation_batch_items', 'contribution_operation_batch_items_task_id_fkey', 'FOREIGN KEY (tenant_id, task_id) REFERENCES mission_control_tasks(tenant_id, id) ON DELETE SET NULL (task_id)'),
          ('contribution_operation_batches', 'contribution_operation_batches_activity_audit_event_id_fkey', 'FOREIGN KEY (tenant_id, activity_audit_event_id) REFERENCES contribution_operation_audit_events(tenant_id, id) ON DELETE SET NULL (activity_audit_event_id)'),
          ('contribution_operation_audit_events', 'contribution_operation_audit_events_donor_id_fkey', 'FOREIGN KEY (tenant_id, donor_id) REFERENCES donors(tenant_id, id) ON DELETE SET NULL (donor_id)'),
          ('contribution_notification_events', 'contribution_notification_events_email_send_log_id_fkey', 'FOREIGN KEY (tenant_id, email_send_log_id) REFERENCES email_send_logs(tenant_id, id) ON DELETE SET NULL (email_send_log_id)'),
          ('follower_requests', 'follower_requests_donor_id_fkey', 'FOREIGN KEY (tenant_id, donor_id) REFERENCES donors(tenant_id, id)'),
          ('support_bulk_move_operations', 'support_bulk_move_operations_retry_of_fkey', 'FOREIGN KEY (tenant_id, retry_of) REFERENCES support_bulk_move_operations(tenant_id, id) ON DELETE SET NULL (retry_of)')
        )
    ) AS composite_fks_present;
  ```

- **`20270156010000` requires a committed-check before ledger repair.** Because it attaches `donors_tenant_id_party_id_key` with `UNIQUE USING INDEX` inside `BEGIN ... COMMIT`, a commit-before-ledger-write gap makes a blind rerun fail with `SQLSTATE 55000` (`index "donors_tenant_id_party_id_key" is already associated with a constraint`). Run this read-only check first and repair `20270156010000` with `supabase migration repair --status applied 20270156010000` only when `donors_party_unique_attached` reads `t`:

  ```sql
  SELECT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_constraint c
    JOIN pg_catalog.pg_class r ON r.oid = c.conrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = r.relnamespace
    JOIN pg_catalog.pg_index i ON i.indexrelid = c.conindid
    WHERE n.nspname = 'public'
      AND r.relname = 'donors'
      AND c.contype = 'u'
      AND c.conname = 'donors_tenant_id_party_id_key'
      AND i.indisvalid
      AND i.indisready
      AND pg_catalog.pg_get_constraintdef(c.oid) = 'UNIQUE (tenant_id, party_id)'
  ) AS donors_party_unique_attached;
  ```

`20261119135300` sets `lock_timeout` to 5s. If a long reader holds one of the
fifty tables it alters, it fails fast with `55P03` and nothing is applied;
dispatch the release again when the database is quiet. If its SQL committed
but the job stopped before the migration ledger recorded it, a second push
runs the file again and fails at its first `DROP POLICY` (the policy is
already gone). For any such file:

1. Connect as above, and run the file's committed-check from its header. For
   `20261119135300` it is the query below, and both columns must read `t`. If
   the check reads `f`, nothing was applied: stop here, and read the failed
   attempt's error in the release job's log. If the migration raised an error
   of its own, a dispatch meets the same error until its cause is gone:
   resolve the cause it names (for `55P03`, wait until the database is
   quiet), then dispatch the release again. Only an attempt that shows no migration error, one that was
   cut off, is dispatched again as it is.

   ```sh
   psql "$DB" -X -c "select to_regprocedure('authz.request_assignment()') is not null as helper_present, not exists (select 1 from pg_policy where polrelid = 'public.profiles'::regclass and polname = 'profiles staff tenant select') as old_policy_gone"
   ```

   Besides `55P03`, these files refuse on their own before `COMMIT`:
   - `20261119135300`: its post-assert raises `AL-2675: …` when a policy,
     grant, helper or publication is not as the file leaves it.
   - `20261125050000`: `23514` for profiles whose `user_id` names another
     login; `23502` for activities, follower requests and tasks no evidence
     places in a tenant (counts only).
   - `20261125050100`: `23514` for the same profiles; `23505` for a
     (tenant, profile) pair with more than one missionary row.
   - `20261125050300`: `55000` when `persons` holds a row or a missionary or
     profile names a person.
   - `20261125070100`: `22023` when an organization's name cannot name a
     Site or brand: it has whitespace at either end, or is not 1 to 160
     characters long. The error gives a count only. This read-only query
     gives the same count:
     `select count(*) from public.tenants as t where (t.name !~ '^[[:space:]]|[[:space:]]$' and length(t.name) between 1 and 160) is not true`.
     Find those organizations by hand, out of band, and log no ID, name or
     slug. Correct each name, then dispatch the release again.
   - `20261129020100`: `23502` when any row in `public.donors` has
     `party_id IS NULL` (count only, no donor IDs or PII). The file rolls back
     whole inside its one transaction, earlier migrations in the same release
     stay applied, and nothing after `20261129020100` runs; see "Requiring
     `public.donors.party_id` (WP5 r5b: `20261129020100`)" below for the
     pre-release checks, stopped stages, repair rule and fresh dispatch.
   - `20270133010000_media_purge_2b_close_public_buckets.sql`: `55000`
     (`media_purge_2b_legacy_public_urls_remain` or
     `media_purge_2b_unsafe_storage_policy`) when any legacy public Storage URL
     remains in the seven checked tables or any unsafe permissive `anon` /
     `PUBLIC` `SELECT`/`ALL` policy exists on `storage.objects`. The file rolls
     back whole inside its single transaction, leaving `profiles` and
     `document-uploads` public and earlier expand-only migrations intact. Ship
     `20270133010000` only after `20270128` (`scripts/db/import-care-images.mjs`)
     and `20270129` (`scripts/db/import-donor-avatars.mjs`) imports read zero
     and manual disposition is complete for `missionaries.cover_url`,
     `posts.content`, `post_comments.content`, legacy GIFs, unowned keys, and
     `render/image/public` addresses. Run this read-only 7-table preflight query
     before dispatching a release carrying `20270133010000` (every count must be
     `0`):

     ```sql
     SELECT target, legacy
       FROM (
         SELECT 'public.profiles.avatar_url' AS target,
                count(*) FILTER (WHERE avatar_url ~* '/storage/v1/(object|render/image)/public/(profiles|document-uploads)/') AS legacy
           FROM public.profiles
         UNION ALL
         SELECT 'public.donors.avatar_url',
                count(*) FILTER (WHERE avatar_url ~* '/storage/v1/(object|render/image)/public/(profiles|document-uploads)/')
           FROM public.donors
         UNION ALL
         SELECT 'public.missionaries.cover_url',
                count(*) FILTER (WHERE cover_url ~* '/storage/v1/(object|render/image)/public/(profiles|document-uploads)/')
           FROM public.missionaries
         UNION ALL
         SELECT 'public.member_care_activities.description',
                count(*) FILTER (WHERE description ~* '/storage/v1/(object|render/image)/public/(profiles|document-uploads)/')
           FROM public.member_care_activities
         UNION ALL
         SELECT 'public.member_care_private_notes.content',
                count(*) FILTER (WHERE content ~* '/storage/v1/(object|render/image)/public/(profiles|document-uploads)/')
           FROM public.member_care_private_notes
         UNION ALL
         SELECT 'public.posts.content',
                count(*) FILTER (WHERE content ~* '/storage/v1/(object|render/image)/public/(profiles|document-uploads)/')
           FROM public.posts
         UNION ALL
         SELECT 'public.post_comments.content',
                count(*) FILTER (WHERE content ~* '/storage/v1/(object|render/image)/public/(profiles|document-uploads)/')
           FROM public.post_comments
       ) AS preflight
      ORDER BY target;
     ```

   - `20261125050200`, `20261125050400` and `20261125050500` have no
     preflight or post-assert of their own. Nor have `20261125010000`,
     `20261125010100`, `20261125040000`, `20261125070000`,
     `20261125080000`, `20261126010000`, `20261126020000`,
     `20261126020100` and `20261126020200`: any `RAISE` they contain is
     inside a function body, which runs only when called. Two kinds of
     statement in them can still fail on rows that no code writes, each
     inside the file's one transaction, so nothing is changed: the inserts
     into `public.field_policies` in `20261125010000` and `20261126020000`
     (`23505` if the policy key already exists), and the unique index
     `20261126020100` creates on the existing table
     `public.mission_control_task_links` (`23505` if two rows already hold
     the same record with relationship `provider_request_dead_letter` or
     `provider_request_parked`).

2. Record the file's version (here `20261119135300`) in both places below.
   Go on only if the status reads 0 and the count 1:

   ```sh
   SUPABASE_CLI_FORCE_PINNED=1 bun run supabase -- migration repair --status applied 20261119135300 --db-url "$DB" --yes
   status=$?
   psql "$DB" -X -tA -c "select count(*) from supabase_migrations.schema_migrations where version = '20261119135300'"
   unset PGPASSWORD PGREQUIREAUTH
   echo "repair exit status: $status"
   ```

3. Reload PostgREST's schema cache, then check it. A file that ends with
   `COMMIT;` and then, as a separate statement,
   `SELECT pg_notify('pgrst', 'reload schema');` can commit and stop before
   the reload. `20261119135300`, each of `20261125050000` to
   `20261125050500`, `20261126010000`, `20261126020000`, `20261126020100`,
   `20261126020200`, and later migrations that carry a trailing `pg_notify`
   end so. A later migration's reload covers it; for the
   last migration of a release nothing does, and the API keeps the schema
   from before the file, unless the database has PostgREST's two event
   triggers. The local stack reloads PostgREST by itself, through those two
   triggers (see below). On 25 November 2026 the development project, the
   database production reads, had the same two, enabled; the query after the
   table shows them. No release step reads them, so the reload is sent in
   every recovery. Send it once; a second one
   does no harm. Go on only if the reload's status reads 0. Then make the one
   read-only call the table below names for the file, with the project's URL
   and its publishable key and nothing else. No call reads a person's data:
   the publishable key's role holds no privilege on what it names, and a
   table call asks for no rows. The reload is asynchronous: PostgREST reloads
   after the notice reaches it, so if the call still gives the stale answer,
   wait a few seconds and repeat the `curl`. Go on only when the call gives
   the answer of a loaded schema. For `20261125050500`:

   ```sh
   read -rs PGPASSWORD && export PGPASSWORD
   export PGREQUIREAUTH=scram-sha-256
   psql "$DB" -X -tA -c "select pg_notify('pgrst', 'reload schema')"
   status=$?
   unset PGPASSWORD PGREQUIREAUTH
   echo "reload exit status: $status"
   curl -sS -w '\nHTTP %{http_code}\n' -H 'apikey: <publishable key>' '<project URL>/rest/v1/rpc/account_claim_status?p_tenant_id=00000000-0000-0000-0000-000000000000'
   ```

   Each call is a `GET` of `<project URL>/rest/v1` followed by its path:

   | File             | Path                                                                                                        | Stale cache                                                  | Schema loaded                                                      |
   | ---------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------ |
   | `20261125050000` | `/follower_requests?select=id,tenants(id)&limit=0`                                                          | `400`, `PGRST200`: no relationship to `tenants` in the cache | `401`, `42501`: permission denied for table `follower_requests`    |
   | `20261125050100` | `/parties?select=id&limit=0`                                                                                | `404`, `PGRST205`: table not in the cache                    | `401`, `42501`: permission denied for table `parties`              |
   | `20261125050200` | `/external_identifiers?select=id&limit=0`                                                                   | `404`, `PGRST205`: table not in the cache                    | `401`, `42501`: permission denied for table `external_identifiers` |
   | `20261125050300` | `/persons?select=id&limit=0`                                                                                | `404`, `42P01`: relation `public.persons` does not exist     | `404`, `PGRST205`: table not in the cache                          |
   | `20261125050400` | `/rpc/worker_public_display_name?p_public_alias=x&p_approved_profile_display_name=x&p_party_display_name=x` | `404`, `PGRST202`: function not in the cache                 | `401`, `42501`: permission denied for function                     |
   | `20261125050500` | `/rpc/account_claim_status?p_tenant_id=00000000-0000-0000-0000-000000000000`                                | `404`, `PGRST202`: function not in the cache                 | `401`, `42501`: permission denied for function                     |

   `20261125050000` adds no table or function the API shows; its call shows
   whether the cache holds the file's new key from `follower_requests` to
   `tenants`. No call was worked out for `20261119135300`: send its reload
   and go on.

   The table has no row for `20261126010000` through `20261127120200` (the
   four files through `20261126020200` plus the 43 newer SQL migrations in
   releases 7 and 8), because no reload `curl` call has been observed for them.
   For any file after `20261125050500` that ends with a trailing `pg_notify`,
   send the reload, go on only if its status reads 0, and make no call:
   - `20261126010000`: `public.worker_public_display_name` keeps its
     signature, so the `20261125050400` call cannot tell a stale cache from
     a loaded one, and no call was worked out for its two new computed-column
     functions, `public.worker_public_name` and
     `public.post_author_public_name`, which are executable by
     `service_role` only (its lines 234-235 and 252-253).
   - `20261126020000`, `20261126020100`, and the 43 newer SQL migrations
     (`20261126030000` through `20261127120200`): no reload call was worked out.
   - `20261126020200`: its two Data API functions,
     `public.claim_provider_operation` and
     `public.record_provider_operation_result`, are `VOLATILE`, executable
     by `service_role` only (its lines 691, 722 and 746-761), and nothing
     calls them yet (its header); no call was worked out.

   Status 0 shows only that PostgreSQL accepted the notification, not that
   PostgREST has finished reloading, and for files after `20261125050500` this
   runbook has no call that shows it. If a request for an object one of these
   files adds is refused afterwards as not in the schema cache, send the reload
   again before anything else.

   This read-only query shows whether a database has PostgREST's two event
   triggers; `evtenabled` reads `O` when a trigger is enabled and `D` when
   it is disabled:

   ```sh
   psql "$DB" -X -c "select evtname, evtevent, evtenabled from pg_event_trigger where evtname in ('pgrst_ddl_watch', 'pgrst_drop_watch')"
   ```

4. Dispatch **Release**, branch `production`, operation `release`, with
   `environment` set to the environment whose database `$DB` is
   (`production` or `preview`; the form's default is `production`). Its
   `gates` step (`node scripts/release/release-database.mjs gates`) runs the
   catalog gates and compares the database's schema fingerprint with the
   replay the job builds, before it records the heads or deploys anything.
   Nothing is run by hand for this: `scripts/release/catalog-gates.mjs` is a
   module the step calls, with no command of its own, and the step needs the
   fingerprint of the replay the job builds in the same run. If the gates
   fail, nothing is recorded or deployed.

The connection, step 1's query and step 2's repair (then without
`SUPABASE_CLI_FORCE_PINNED`, the wrapper fetching the pinned version) were
run, with `psql` 17 and the pinned CLI (2.121.0), against a local Postgres
that served TLS with a
certificate a test CA signed and held the objects the query reads but not the
ledger row. With that CA as `sslrootcert` the query read `t` twice and the
repair recorded the version. With another CA, `psql` and the CLI both refused
the server's certificate, and nothing was recorded.

On 25 November 2026 the whole procedure was run for `20261125050500` against
a local stack (`supabase start` through the repository's wrapper, which
fetched the pinned CLI 2.121.0; Postgres 17.11.0.004, PostgREST v16.4). For
each push and the repair the pinned CLI was first on the `PATH` and
`SUPABASE_CLI_FORCE_PINNED=1` was set; the stack's database took a plain
local connection, so `sslmode=verify-full` and `PGREQUIREAUTH` were not used.
The stack started with the chain up to `20261125050400`. The file was pushed
with `db push --db-url`, without its trailing `pg_notify`, and its ledger row
was deleted. A second `db push` stopped where the header says, with
`column "token_sha256" of relation "account_claim_requests" already exists
(SQLSTATE 42701)`, and exited 1. The header's check read `t`. Step 2's repair
exited 0 and the count read 1. The call in the table answered `404`
`PGRST202` until the reload and `401` `42501` after it, and a later
`db push` reported the database up to date. For the other five files, the
stale and the loaded answers in the table were read from the same PostgREST
image against a plain Postgres replay: each file was applied without its
trailing `pg_notify`, the calls were made, the reload was sent, and the
calls were made again. The loaded answers were read again through the local
stack's API with its publishable key.

The local stack's Postgres has two event triggers, `pgrst_ddl_watch`
(`ddl_command_end`) and `pgrst_drop_watch` (`sql_drop`). Each sends
`NOTIFY pgrst, 'reload schema'` for the DDL commands it lists outside the
`auth`, `realtime`, `_realtime`, `storage` and temporary schemas, and a
function created there with no `pg_notify` was served by the API three
seconds later. So on the local stack a file's trailing `pg_notify` repeats a
reload its DDL has already queued, and the stale answer above was produced
with both triggers disabled (they were enabled again after). The plain
Postgres replay has no event trigger. The development project had both,
enabled, on 25 November 2026; step 3 does not depend on them. The hosted PostgREST's version was
not read either. PostgREST's error reference lists `PGRST205` (a table not
in the schema cache) for v13.0.8 and not for v12.2.12, and what an older
PostgREST answers for such a table was not observed. On an older PostgREST
the codes in the table may differ, so compare the answer before the reload
with the answer after it, not the code alone.

#### Rolling it back by hand

The rollback is
`supabase/migrations/rollback_20261119135300_request_tenant_policies.sql`,
one transaction. Run it only when both hold:

- No run that can reach that environment's database is unfinished, and
  nothing is pushed to `production` until it has committed. Releases wait for
  each other through the workflow's concurrency group (`release-production`,
  or `preview-database` for `preview`, which the `preview-database` job of
  `qa-smoke-preview-deploy.yml` shares; never cancelled, every waiting run
  queued), but a rollback run by hand is outside that group, so only this
  check keeps them apart. A run that waits in the group or for the owner's
  approval is unfinished too. Of the statuses `gh run list --status` takes,
  the unfinished ones are `queued`, `in_progress`, `requested`, `waiting` and
  `pending`; this must print nothing (for `preview`, run it for
  `qa-smoke-preview-deploy.yml` too):

  ```sh
  for s in queued in_progress requested waiting pending; do gh run list --workflow release.yml --status "$s"; done
  ```

  From the rollback until step 4 of
  [Applying a migration again after a rollback](#applying-a-migration-again-after-a-rollback)
  dispatches the release, keep releases and preview rebuilds of that
  environment paused.

- 20261119135300 is the newest version in the migration ledger. The file
  checks it and stops, changing nothing, otherwise: reverse every later
  migration first.

Connect as above and run it, keeping `psql`'s exit status and removing the
password and `PGREQUIREAUTH` on either outcome:

```sh
psql "$DB" -X -v ON_ERROR_STOP=1 -f supabase/migrations/rollback_20261119135300_request_tenant_policies.sql
status=$?
unset PGPASSWORD PGREQUIREAUTH
echo "rollback exit status: $status"
```

Before it reads the ledger it locks the ledger table against writes until it
commits, so no migration can be recorded, and no repair or second rollback
run, between its check and its commit; a writer that holds the ledger makes
it stop within its 5s lock timeout. The lock does not exclude SQL a release
runs before it writes its ledger row: only the precondition above does. A
lock shared with the release job is recorded for WP11. The file leaves the
Realtime publication alone unless its marked block is run, which is only for
a database built by replaying the chain, where the seven tables were members
before; no hosted database published them. It ends with PostgREST's schema
reload.

It leaves 20261119135300 recorded in the ledger. A release after it would
not apply that migration again. Its migrate step runs before its gates, so it
would apply, and record in the ledger, any migration newer than 20261119135300
that its commit carries, and then stop at its gates, because the catalog gate
fails on a helper that reads the token claim and the schema fingerprint
differs from the replay's; no head would be recorded and nothing deployed.
That is why releases stay paused. To release again, apply the migration again
as [Applying a migration again after a rollback](#applying-a-migration-again-after-a-rollback)
says.

After the rollback, `authz.current_tenant_id()` reads the token's tenant
claim again. A session whose token carries no tenant claim, as hosted
sessions do not, then reads no row through a policy keyed on it, exactly as
before the migration. For the first release's apps, measured on disposable
databases with such a token and the first release's headers, before the
migration, with it and after the rollback: the member directory
(`public.tenant_member_directory`), the commenters' names
(`public.post_comment_authors`), the reactions route's post read and the
reactions answer the same in all three states, and CRM table preferences are
read with the service key and written through functions that check
`authz.caller_assignment`, which reads the assignment header on both sides. A
donor's saved feed preferences read as no row before the migration and after
the rollback, so the route answers defaults; with the migration they read.
The rollback case of
`tests/unit/acceptance/issue-2675/tenant-policy-migration.realstack.acceptance.test.ts`
pins the feed-preference read. Image uploads: the rollback restores the two
Storage INSERT policies that compare the path's tenant with the uploader's
`profiles.tenant_id`, while the first release's upload routes build the path
from the tenant of the assignment the request resolved and upload on the
caller's token. A person whose profile names another tenant than the one they
act in is then refused by Storage, and the route answers `502` ("Image
upload failed.", `uploadOnce` in `packages/api/src/upload/image.ts`), exactly as
before the migration with the first release's apps.

### Rollback order for CRM notes and search

For a rollback through this whole group, first take the newer versions out
of service. Follow each migration’s recovery checks. Stop if a check refuses
the rollback. Only reverse changes in effect. Use the following order.

- Imports changes after named givers, in descending order, starting with
  `20270357366714`, `20270357366713`, `20270357366712`,
  `20270357366711`, `20270357366710`, `20270357366709`.
- Named givers (`20270357366694`), after the app that uses its readers
  stops serving. Always reverse it before partner updates (`20270357366576`)
  or task search (`20270357366405`). Its rollback restores both sets of
  functions.
- Staff recovery and dispatch, then earlier Imports changes, in order
  `20270357366680`, `20270357366679`, `20270357366678`,
  `20270357366677`, `20270357366663`, `20270357366639`,
  `20270357366638`.

Roll back search without accents (`20270357366401`) last. Before it, roll back
each of these that is in effect, in this order. Step 1 stops while a worker's
legal name keeps its joiners, so first roll back `20270357366916` and then
`20270357366915`
([Joining characters in protected names](#joining-characters-in-protected-names-al-2671-fr-226-20270357366915-and-20270357366916)):

1. names keep their joiners (`20270357366597`);
2. the support source search (`20270357366585`);
3. the note author on a person's record (`20270357366584`);
4. givers read partner updates (`20270357366576`);
5. person-record notes (`20270357366546`);
6. search page limits (`20270357366544`);
7. the Imports list outcomes (`20270357366526`), only if add-only imports is to
   be rolled back too;
8. add-only imports (`20270357366525`), only if it is to be rolled back too;
9. task search without accents (`20270357366405`).

The rollback of `20270357366546` stops with `Unexpected definition of
public.staff_donor_activities` while step 3 is left out.

No rollback stops if step 7 is left out, but the Imports list
(`public.read_data_imports`) then fails on every call, because it reads columns
that no longer exist.

The rollback of `20270357366401` stops with `Roll back the task search first`
while the task search is in effect, and with `Unexpected definition of
crm_notes_page` while the notes version is in effect. Keep both checks in
place. It does not check for name joiners, the support source search, partner
update readers, search page limits, or add-only imports. If it runs before them:

- the rollback of `20270357366597` fails (`function authz.search_term(text)
  does not exist`), leaving the six name writers still patched while
  `authz.search_term` is gone. Applying `20270357366401` again on its own then
  puts back `authz.search_term` without the joiner rule;
- the list of support sources (`public.read_field_support_sources`) fails on
  every call, because it calls the missing functions;
- `20270357366576` leaves `private.staff_update_readers` (used by
  `public.staff_update_readers` and `public.staff_set_update_reader`) calling
  the missing `authz.search_term`, so every call fails with `function
  authz.search_term(text) does not exist`;
- the rollback of `20270357366544` fails, because `authz.search_term` no longer
  exists. Applying `20270357366401` again on its own then brings two searches
  back without their page limits;
- the rollback of `20270357366525` succeeds, but puts back an import review
  reader (`tenant_guard.read_import_review_rows`) that calls the missing
  function.

These results come from local runs (PostgreSQL 17, all migrations through
`20270357366597`, at most two test organizations). The ten migrations rolled
back in the order above without an error. Applied again in the opposite order,
they left the same schema and grants as before.

### Joining characters in protected names (AL-2671 FR-226: `20270357366915` and `20270357366916`)

**This release can take public pages and menus offline.** Before it commits,
`20270357366915` compares every live page and menu again with the names of
restricted and do-not-publish workers. It withdraws the ones that hold such a
name in a spelling the earlier check missed: with a joining character (U+200C
or U+200D), or with a space, a hyphen or nothing in its place. Visitors get a
404 for a withdrawn page from the next request. Nothing is published, edited or
deleted, and a name of one word is still not withheld.

1. **Before the release**, apply both files to a private copy of the target
   database and run the query of step 2 there. Tell each organization on the
   list what will go offline. Such a copy holds protected names: keep it as
   restricted as the database itself, and remove it afterwards.
2. **After the release**, read what this migration withdrew. The answer holds no
   name, address or text.

   ```sql
   SELECT a.tenant_id, a.resource_id AS head_id, a.details->>'doc_kind' AS doc_kind,
          a.details->>'site_id' AS site_id, h.status, h.withdrawal_cause
     FROM public.audit_logs AS a
     LEFT JOIN public.site_release_heads AS h
       ON h.tenant_id = a.tenant_id AND h.id::text = a.resource_id
    WHERE a.action = 'site_release.withdrawn_on_rescreen'
      AND a.details->>'migration' = '20270357366915'
    ORDER BY a.tenant_id, a.resource_id;
   ```

   A head that is `live` again needs no message. For the others, tell the
   organization's staff that the page or menu is offline because it names a
   protected worker. They remove the name and publish again.

3. Ask each organization's staff to look at the funds that
   `public.fund_names_to_review` lists. The migration changes no fund.
4. Legal names saved before `20270357366916` have already lost their joining
   characters. Staff who type such a name again put them back, and the live
   pages are then compared again, so more of them can go offline.

While `20270357366915` compares the live pages again, publishing and restricting
a worker wait across all organizations, including those with no live page or no
protected worker, until it commits. A publish or restriction that began earlier
finishes first, and its result is then compared. If one holds the lock for more
than five seconds, the migration stops and changes nothing. Start the release
again.

**Rolling back.** Run the rollback of `20270357366916`, then that of
`20270357366915`, and do both before the rollback of any earlier migration for
publishing, workers or names. The rollbacks of `20270357366833`,
`20270357366810` and `20270357366597` stop while these two are in effect. Those
of `20270357366793`, `20270357366784` and `20270357366631` do not stop: they
replace or drop functions that `20270357366915` changed, and its own rollback
then refuses to run. Pages that were withdrawn stay withdrawn, because putting
one back would show a protected name. Applying `20270357366915` again compares
the live pages again.

### Applying a migration again after a rollback

After a migration's Down has run on a hosted database, the schema is back
before that migration, but `supabase_migrations.schema_migrations` still
records its version. Because the version stays recorded, the next release skips
the forward migration file and can deploy application or worker code that calls
objects the Down removed. For example, after
`rollback_20270205010000_al2681_receipt_file_after_reversal.sql` runs on a
hosted database, `20270205010000` stays in the ledger, so the next release
skips `20270205010000_al2681_receipt_file_after_reversal.sql` and deploys a
worker that calls `public.gift_receipt_file_claim(integer,integer)`, which the
Down removed.

This guarded procedure covers any single migration whose Down ran cleanly on a
hosted database and whose forward file is ready to run again. Two worked
examples:

- **First worked example (`20261119135300`):**
  `20261119135300_request_tenant_policies.sql`, after
  `rollback_20261119135300_request_tenant_policies.sql`. Its probe is
  `SELECT to_regprocedure('authz.request_assignment()') IS NOT NULL;` (`f`
  after the Down, `t` once applied). The deploy-order rule at the top of
  [The request-tenant policies: after the first release's apps, never below them](#the-request-tenant-policies-after-the-first-releases-apps-never-below-them)
  still holds.
- **Second worked example (`20270205010000`):**
  `20270205010000_al2681_receipt_file_after_reversal.sql`, after
  `rollback_20270205010000_al2681_receipt_file_after_reversal.sql`. Its probe
  is `SELECT to_regprocedure('public.gift_receipt_file_claim(integer,integer)') IS NOT NULL;`
  (`f` after the Down, `t` once applied). Where `20270207010000` (the
  concurrent index on `public.posted_gifts`) or any later version is already
  recorded in the same database, `20270205010000` is not the newest version in
  the ledger, so `newest` reads `f` and the guard of step 2 stops this
  procedure without removing anything.

On `preview`, check one thing before step 1: every version the preview database
records must have its file on the `production` branch, the rolled-back
migration's forward file included. Compare the versions in
`supabase_migrations.schema_migrations` with the files of
`supabase/migrations/` on `production`. **Release** runs from `production`
alone: the dispatch of step 4 cannot apply a file that only an unreleased commit
carries, and its migration-order check (`scripts/release/migration-heads.mjs`)
refuses a database that records a version, at or before the newest file of
`production`, that `production` does not hold. The preview database records
such versions after a rehearsal (see **Rehearsing an unreleased commit** above).
If any recorded version is missing from `production`, remove nothing and rebuild
preview with a rehearsal instead: the `preview-database` job resets and replays
the preview database. A rehearsal by commit takes only the head of a branch, so
when the commit rehearsed before is no longer one, rehearse the branch's current
head.

Fix what made you roll back first, then follow these steps in order:

1. **Pause releases.** Keep releases and preview rebuilds of that environment
   paused from the rollback until the fresh dispatch in step 4. Confirm no run
   that can reach that environment's database is unfinished (for `preview`,
   check `qa-smoke-preview-deploy.yml` too); this must print nothing:

   ```sh
   for s in queued in_progress requested waiting pending; do gh run list --workflow release.yml --status "$s"; done
   ```

2. **Compare schema and ledger with the migration's own probe.** Connect as
   [Connecting as the job does](#connecting-as-the-job-does), set `VERSION` to
   the rolled-back migration's 14-digit version, and set `PROBE` to that
   migration's read-only boolean probe expression (false after its Down, true
   once applied); keep both set in the same shell for step 3. Run the ledger
   check with that probe.

   First worked example (`20261119135300`):

   ```sh
   VERSION='20261119135300'
   PROBE="to_regprocedure('authz.request_assignment()') is not null"
   psql "$DB" -X -c "select exists (select 1 from supabase_migrations.schema_migrations where version = '$VERSION') as recorded, ($PROBE) as applied, coalesce((select max(version) from supabase_migrations.schema_migrations) = '$VERSION', false) as newest"
   ```

   Second worked example (`20270205010000`):

   ```sh
   VERSION='20270205010000'
   PROBE="to_regprocedure('public.gift_receipt_file_claim(integer,integer)') is not null"
   psql "$DB" -X -c "select exists (select 1 from supabase_migrations.schema_migrations where version = '$VERSION') as recorded, ($PROBE) as applied, coalesce((select max(version) from supabase_migrations.schema_migrations) = '$VERSION', false) as newest"
   ```

   For another migration, replace `VERSION` with its 14-digit version and
   replace `PROBE` with that migration's own read-only boolean probe expression
   (false after its Down, true once applied).

   Go on only when `recorded` reads `t`, `applied` reads `f` and `newest` reads
   `t`:

   - Both `recorded` `t` and `applied` `t` means the migration is in place;
     stop.
   - `newest` `f` means a newer version is recorded in the ledger (for example,
     from a release that was not paused, which applies newer files before its
     gates stop it). **Stop and remove nothing.** Removing an older version
     would leave it sorting at or before the database's head, and the release
     job refuses a pending migration dated at or before the head as out of
     order. Reversing those newer versions first is a rollback of several
     versions that this procedure does not cover (see **What this procedure does
     not cover** below); follow [Rolling it back by hand](#rolling-it-back-by-hand)
     and each newer migration's own rollback instructions or Down file when
     available, or ship a forward fix when any newer version has no Down or
     cannot be reversed cleanly.

3. **Mark the version reverted with the pinned CLI, only while it is the newest
   version in the ledger.** Keep `VERSION` and `PROBE` from step 2 set in the
   same shell. The block checks again that `$VERSION` is the newest version and
   removes nothing otherwise. Go on only if `repair exit status` reads `0`,
   `recorded` reads `f`, and `applied` reads `f`:

   ```sh
   if [ "$(psql "$DB" -X -tA -c "select coalesce((select max(version) from supabase_migrations.schema_migrations) = '$VERSION', false)")" = t ]; then
     SUPABASE_CLI_FORCE_PINNED=1 bun run supabase -- migration repair --status reverted "$VERSION" --db-url "$DB" --yes
     status=$?
   else
     echo "$VERSION is not the newest version in the ledger: stop, nothing removed"
     status=1
   fi
   psql "$DB" -X -c "select exists (select 1 from supabase_migrations.schema_migrations where version = '$VERSION') as recorded, ($PROBE) as applied"
   unset PGPASSWORD PGREQUIREAUTH
   echo "repair exit status: $status"
   ```

4. **Dispatch a fresh release and check the probe again.** Dispatch
   **Release**, branch `production`, operation `release`, with `environment`
   set to the environment whose database `$DB` is (`production` or `preview`;
   the form's default is `production`). Its migrate step applies `$VERSION`
   again as a pending migration newer than the database's head, and its gates
   compare the schema fingerprint with the replay's before it records the heads
   and deploys. The recorded heads only move forward, so the apps'
   `/api/health/migrations` keeps answering `ok` throughout. Once the release
   completes, connect as [Connecting as the job does](#connecting-as-the-job-does)
   and run the migration's probe and ledger check again, then unset
   `PGPASSWORD` and `PGREQUIREAUTH`; both `recorded` and `applied` must read
   `t` (for `20270205010000`,
   `SELECT to_regprocedure('public.gift_receipt_file_claim(integer,integer)') IS NOT NULL;`
   must return `t`; for `20261119135300`,
   `SELECT to_regprocedure('authz.request_assignment()') IS NOT NULL;` must
   return `t`).

For the first worked example (`20261119135300`), this procedure was run on a
disposable database built by replaying the chain with a full ledger, after the
rollback, against a local Postgres without TLS, with the pinned CLI (2.121.0)
first on the `PATH` and `SUPABASE_CLI_FORCE_PINNED=1`: step 2 read `t`, `f` and
`t`, the repair exited 0 and the check read `f`, the job's own `db push` then
applied `20261119135300`, and the schema fingerprint equalled the migrated
chain's. On a second copy with `20991231000000` recorded after the rollback,
step 2 read `t`, `f` and `f`, and step 3 removed nothing and ended with status
1, the row of `20261119135300` still recorded.

**What this procedure does not cover:**

- Rolling back application or worker builds before running a migration's Down;
  do that first whenever the running release depends on objects the Down
  removes.
- Running a migration's Down SQL itself, or recovering a migration that has no
  Down file.
- A Down that is destructive or leaves row state or constraints that block
  re-applying the forward file without out-of-band data repair, or a
  multi-migration rollback whose versions must all be reversed and marked
  reverted newest-first together (for example, the seven-version rollback of
  `20270152010000`).
- A migration that committed while its ledger row was never written (use
  [If the migration committed but its ledger row is missing](#if-the-migration-committed-but-its-ledger-row-is-missing))
  or a failed concurrent index build (see **Migrate** above).
- Removing a ledger row directly with SQL or reverting a version out of order
  while newer versions remain recorded.
- A `preview` database that records any version whose file is not on the
  `production` branch (a rehearsal of an unreleased commit records such
  versions): rebuild preview with a rehearsal of a branch head instead.

### Tenant records and giving targets (WP3a part 1a: 20261120130001 to 20261120130006)

#### Deploy order and expand prerequisite (plan 7.4)

`20261120130004_giving_target_entities.sql` drops `donations_missionary_id_fkey`
and leaves only the composite `(tenant_id, missionary_id)` key. Older app builds
whose `DONATION_WITH_PARTIES_SELECT` embeds `missionaries!missionary_id` fail
their donation reads (`GET` donations answers `500`, donor GraphQL donation
queries fail, and gift `POST` read-backs fail) from `20261120130004`'s `COMMIT`
until new builds promote, and stay down if the release stops after `db push`.

- The five migrations (`20261120130001`, `20261120130003` to `20261120130006`)
  are safe for a running release that carries the unhinted missionary embed
  (PR #2747, commit `474c5679f`, `fix/AL-2674-health-probe-embed-expand`,
  released and promoted on all three apps first by the coordinator) and **NOT**
  for an older one.
- A release that carries this part must build all three apps (`admin`, `donor`
  and `missionary`), because the new builds read `funds.system_purpose`.
- WP3a-1a shipped in place on hosted development/production on 23 November 2026
  (Release 45136837286) while `release-preview` was unwired. For later
  migration pull requests, see
  [Pull requests that carry a migration](#pull-requests-that-carry-a-migration)
  for the current hosted rehearsal path on `btewedpsxwsjczvmegby`.

#### Timeouts, transaction boundaries and rollback

All five migrations run in separate transactions with
`SET LOCAL lock_timeout = '5s'`. That bounds each wait for a lock, not how long
a lock is held, and none of the five sets `statement_timeout`. None of
them builds an index concurrently either; a file that does is not one
transaction (step **Migrate**, **A migration that builds an index
concurrently**).

Because each file is its own transaction, a stop at file N leaves the earlier
files applied and recorded in the ledger. If the run stopped before file N's
`COMMIT`, file N aborts and applies nothing of its own, and a fresh **Release**
dispatch from branch `production` (operation `release`; never Re-run on the
stopped run) continues from file N. If file N's `COMMIT` completed but its
ledger row is missing (a run cancelled or lost between the two), do not
dispatch yet, and let no other release start: cancel any **Release** run that
is queued or waiting (`gh run list --workflow release.yml --status queued`,
and again with `--status waiting`; such a run has changed nothing, so
cancelling it is safe), and do not push to
`production` until the version is recorded. Then establish which of the two
cases it is, with a catalog read
that answers differently before and after that file's `COMMIT`. For a file that
creates objects (`20261120130004`), that is an object it creates. For a file
that only changes existing objects, it is the changed property itself: the
`status` column of `tenants` for `20261120130001`, the delete action of a
tenant foreign key for `20261120130003`, a replaced function's body for
`20261120130005`, the default of `donations.tenant_id` for `20261120130006`.
That the file's objects exist proves nothing for such a file, and recording a
file that did not commit makes every later dispatch skip it. Only when the read
shows the committed state, record the version as "If the migration committed
but its ledger row is missing" does for `20261119135300`, check the ledger, and
then dispatch **Release** anew. When it shows the state before the file, record
nothing and dispatch.
On a lock timeout in `20261120130003`, `20261120130001` stays applied and
recorded; inspect `pg_blocking_pids`, let the blocker finish or end it, and
dispatch **Release** anew.
After `20261120130004` commits, an intermediate stop before app promotion would
leave older-app donation reads broken unless the expand step above was already
promoted on all three apps.

After a release that applies all five migrations, repair is forward only
(`20261120130003` and `20261120130004` are forward only; `20261120130005` and
`20261120130006` can be reversed by hand from their headers).
`supabase/migrations/rollback_20261120130001_tenant_status_membership.sql`
serves only a push that stopped right after `20261120130001`; its ledger guard
refuses once any later migration is recorded, and it also refuses while any
tenant is suspended or closed.

#### Hosted prerequisites: read-only checks before a release

Run on preview, then production, before the release that carries this part, as
the role the release job migrates with.

**Tenant-key catalog check (all schemas).** The catalog gate inspects every
non-temporary table with a `tenant_id` column in every schema (no schema
filter). An unexpected table (`TENANT_KEY_MISSING`) or a listed `cms.*` table
that is absent or already keyed (`TENANT_KEY_STALE_EXCEPTION`) stops the release
at `gates`, after the forward-only push. Run this read-only query; it must
return **exactly** the nine `cms.*` names in
`docs/security/tenant-key-exceptions.json`. From the release that carries WP6
part 2b that list is empty: before that release the query still returns the
nine (the release's Payload migration drops them before the gate runs), and
after it, none:

```sql
SELECT n.nspname, c.relname
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
WHERE c.relkind IN ('r', 'p') AND c.relpersistence <> 't'
  AND NOT EXISTS (
    SELECT 1 FROM pg_constraint fk
    JOIN pg_attribute p ON p.attrelid = fk.confrelid AND p.attname = 'id'
    WHERE fk.contype = 'f' AND fk.conrelid = c.oid AND fk.conkey = ARRAY[a.attnum]
      AND fk.confrelid = 'public.tenants'::regclass AND fk.confkey = ARRAY[p.attnum]
      AND fk.convalidated
  )
ORDER BY 1, 2;
```

**`20261120130001` and `20261120130003` (tenant status and deletion
protection).** `20261120130001` holds `ACCESS EXCLUSIVE` on `public.tenants`
across one `CHECK` scan and six function replacements; from then on every
membership reader joins `tenants`, so any later exclusive lock on `tenants`
blocks all signed-in requests. `20261120130003` stops on any non-`RESTRICT` key
to `tenants` whose definition is not
`FOREIGN KEY (tenant_id) REFERENCES public.tenants(id)` with optional
`ON DELETE CASCADE` or `SET NULL`, requires the migrating role to be able to
`ALTER` every referencing table whose key it replaces, assumes all validating
scans (146 tables on a
seeded copy of `develop`) finish inside the role's `statement_timeout`, and
holds `ACCESS EXCLUSIVE` on `public.tenants` and every altered referencing table
until `COMMIT`.

1. Keys `20261120130003` would refuse (expect **0 rows**):

```sql
SELECT conrelid::regclass, conname, pg_get_constraintdef(oid)
FROM pg_constraint
WHERE contype = 'f' AND confrelid = 'public.tenants'::regclass AND confdeltype <> 'r'
  AND pg_get_constraintdef(oid) !~ '^FOREIGN KEY \(tenant_id\) REFERENCES (public\.)?tenants\(id\)( ON DELETE (CASCADE|SET NULL))?$';
```

2. Referencing tables the migrating role may not alter (expect **0 rows**):

```sql
SELECT c.oid::regclass, c.relowner::regrole
FROM pg_constraint k
JOIN pg_class c ON c.oid = k.conrelid
WHERE k.contype = 'f' AND k.confrelid = 'public.tenants'::regclass AND k.confdeltype <> 'r'
  AND NOT pg_has_role(current_user, c.relowner, 'USAGE');
```

3. Open transactions to drain before running (also covers `20261120130004`):

```sql
SELECT pid, usename, state, now() - xact_start AS open_for, left(query, 60)
FROM pg_stat_activity
WHERE xact_start IS NOT NULL AND pid <> pg_backend_pid()
ORDER BY xact_start;
```

4. Referencing-table row estimate against `statement_timeout`:

```sql
SELECT current_setting('statement_timeout'),
  (SELECT sum(reltuples)::bigint FROM pg_class
   WHERE oid IN (
     SELECT conrelid FROM pg_constraint
     WHERE contype = 'f' AND confrelid = 'public.tenants'::regclass
   )) AS approx_rows;
```

5. Existing foreign-key delete actions to compare against
   `docs/security/tenant-fk-actions-before-wp3a.csv`:

```sql
SELECT n.nspname, c.relname, k.conname, k.confdeltype
FROM pg_constraint k
JOIN pg_class c ON c.oid = k.conrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE k.contype = 'f' AND k.confrelid = 'public.tenants'::regclass
ORDER BY 1, 2, 3;
```

**`20261120130004` (legal entities, giving targets and permanent locks).**
Locks eight tables (`public.tenants`, `public.funds`, `public.missionaries` and
the five money tables) in `SHARE ROW EXCLUSIVE` before its preflight (writers
wait; readers continue), then upgrades `funds`, `missionaries` and the five
money tables to `ACCESS EXCLUSIVE` through `COMMIT` across two updates, six
index builds, ten key validations and ten lock backfills (`tenants` stays at
`SHARE ROW EXCLUSIVE`). Under those locks it checks and stops before its first
change on a fund or missionary with a `NULL` tenant, a tenant whose name is
blank after `btrim`, or a row on any of the five money tables naming a fund or
missionary while its own `tenant_id` is `NULL` or differs from the target's (a
donation with a `NULL` tenant that names no target is allowed through). It
assumes the migrating role bypasses row security (otherwise the lock backfill
under forced RLS with no policy fails when money rows exist) and that policy
`"tenant scoped read"` exists on `public.funds`.

1. Run `scripts/sql/giving-target-preflight.sql`: both statements must return
   **0 rows**. If `20261120130004` stops on its in-migration preflight, repair
   the rows it names (it prints counts and blank-name tenant ids) and release
   again.
2. Confirm the migrating role bypasses row security (at least one of `rolsuper`
   or `rolbypassrls` must be `true`):

```sql
SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user;
```

3. Confirm `public.funds` carries policy `"tenant scoped read"`:

```sql
SELECT polname FROM pg_policy WHERE polrelid = 'public.funds'::regclass;
```

4. Drain open transactions using query 3 of `20261120130001`/`20261120130003`
   above.

**`20261120130005` and `20261120130006` (late readers and gift tenant
default).** `20261120130005` needs only `20261120130001`, locks no table and
reloads PostgREST's schema cache (covering `20261120130004`'s new keys too).
`20261120130006` takes `ACCESS EXCLUSIVE` on `public.donations` for a
catalog-only `DROP DEFAULT`; existing `NULL`-tenant rows stay invisible to any
tenant, an insert naming no tenant and no donor, fund or missionary is stored
with `NULL` while one naming any of them is refused (`23514`), and gift intake
(WP8a) owes `NOT NULL`. Record these baselines before the release:

```sql
SELECT count(*) FROM public.donations WHERE tenant_id IS NULL;
SELECT column_default FROM information_schema.columns
WHERE table_schema = 'public' AND table_name = 'donations' AND column_name = 'tenant_id';
```

#### Read-only verification checks after a release

1. Confirm every tenant has a legal entity, every fund has one
   (`tenants_without_entity` and `funds_without_entity` must both be **0**), and
   record the lock count:

```sql
SELECT
  (SELECT count(*) FROM public.tenants t
   WHERE NOT EXISTS (SELECT 1 FROM public.legal_entities e WHERE e.tenant_id = t.id)) AS tenants_without_entity,
  (SELECT count(*) FROM public.funds WHERE legal_entity_id IS NULL) AS funds_without_entity,
  (SELECT count(*) FROM public.giving_target_entity_locks) AS locks;
```

2. Confirm no non-`RESTRICT` key to `public.tenants` remains (must be **0**):

```sql
SELECT count(*) FROM pg_constraint
WHERE contype = 'f' AND confrelid = 'public.tenants'::regclass AND confdeltype <> 'r';
```

On 23 November 2026 (Release 45136837286, `c2c8e9173`), the in-place upgrade of hosted development (`pnmlrbgjiqzzsthsoikm`) established the expected post-release state: 130 applied Supabase migrations (head `20261120130006`), 149 foreign keys to `public.tenants` all `ON DELETE RESTRICT` (0 other), 995 `public.field_policies` rows (190 physical columns plus 9 derived fields across five surfaces), and one legal entity per tenant (2 active tenants, 2 legal entities, 0 missing target keys, 14 giving-target locks). A database that was seeded before WP3a part 1a (#2753) and then migrated in place holds no fee-cover fund: `supabase/seed.sql` has created one for each legal entity only since that change, the seed runs only on a fresh database, and the migrations create none. A database seeded since then keeps its fee-cover funds through later migrations. WP8a must create the missing fee-cover funds on a database that has none.

### The CMS clean baseline (WP6 part 2b: Payload migration `20261125_120829_clean_baseline`)

The release that carries WP6 part 2b runs one forward Payload migration in the
**Migrate** step. It drops the prototype CMS tables (`cms.tenants` among them)
and creates the five collections on UUID ids. Its first statements are a
guard: it compares the tables, views, sequences and enum types in `cms` with
the fixed list the five earlier migrations create (94, 0, 57, 19), names
anything extra or missing, then counts the rows of every table except
`tenants`, `cms_users`, `payload_preferences`, `payload_preferences_rels`,
`payload_locked_documents`, `payload_locked_documents_rels`, `payload_kv` and
`payload_migrations`, and refuses on any row, naming each non-empty table and
its count. A refusal rolls the whole migration back: nothing in `cms`
changes, no ledger row is written, and the release stops before deploy. The
guard has no override.

**1. First, ruling Q1's record and re-check** (ruling-wp6-part2b Q1). The
gate protects one fact: no live build reads `cms.tenants` when this
migration runs, and the migration runs before deploy. Record, quoting command
output and times:

1. Development: the development checkpoint's read-back for admin and donor
   (deployment ID and commit; step 6 of
   [Switching it on](#switching-it-on)).
2. Production: the release run ID whose live check passed for admin and
   donor, with each domain's commit (step 6 of [What it does](#what-it-does)).
3. For each commit, `git merge-base --is-ancestor 15f93fe09 <commit>` exits 0.
4. `curl -s -o /dev/null -w '%{http_code}' https://admin.asymmetric.al/api/cms/public/navigation`
   prints `404`.
5. A `403` counts only if production's admin was built with
   `CORE_SERVE_UNDER_PATHS=1`. In that case also
   record `git ls-tree -r <commit> -- apps/admin/app/api/cms/public`
   printing nothing. Any other `403`, or any other status: the gate is not
   met. A `403` never restores ruling W6-R14.
6. Repeat 2 to 4 just before dispatching the release that carries 2b. If
   production was rolled back below `15f93fe09`, do not dispatch.

**2. The content check** (ruling Q5(d)), read-only, on preview and then
production, connected as the job connects
([Connecting as the job does](#connecting-as-the-job-does)). Every row must
show `0`:

```sql
BEGIN READ ONLY;
SELECT c.relname AS table_name,
       (xpath('/row/n/text()',
              query_to_xml(format('SELECT count(*) AS n FROM cms.%I', c.relname),
                           false, true, '')))[1]::text::bigint AS row_count
FROM pg_class c
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'cms' AND c.relkind IN ('r', 'p')
  AND c.relname NOT IN ('tenants', 'cms_users', 'payload_preferences',
                        'payload_preferences_rels', 'payload_locked_documents',
                        'payload_locked_documents_rels', 'payload_kv',
                        'payload_migrations')
ORDER BY row_count DESC, table_name;
ROLLBACK;
```

The release job takes no export: every hosted row is a fixture, and the
WP1.5 census exports, kept until WP9, are the record. If a row shows on a
hosted database, do not dispatch. Keep a data-only dump of `cms` beside the
census exports, empty the content tables as `cms_owner` in one transaction,
then run the check again.

**3. The window.** Between the migration and admin's promotion (minutes),
the 2a admin build runs on the new schema, and Web Studio writes nothing. The
2a strategy's read of the dropped `cms.tenants` fails and Payload treats the
request as signed out: a signed-in editor's REST calls answer `403`, its pages
send the editor to Web Studio's sign-in page, and a signed-out REST call
answers `401`. The legacy `/api/media/file/*` redirect ends in `500` signed
in or out, where before this release it ends in `401` signed out and `403`
signed in: the 2a file route queries upload columns the new `cms.media` lacks.
Seen on 26 November 2026 with admin at `7ae2909fa` on a database this release
migrated; preview and server functions use the same strategy but were not
called. The public site makes no CMS request, and nothing else reads `cms`.

**4. If a run stops after `migrate`**, read the ledger, read-only:

```sql
SELECT name, batch, created_at FROM cms.payload_migrations ORDER BY created_at;
```

The sixth name, `20261125_120829_clean_baseline`, present means the file
committed: it and its ledger row are one transaction. Absent means nothing in
`cms` changed.

**5. After the release.** Web Studio opens on the five collections, empty.
It creates nothing until provisioning makes Site presentations (WP6 part 3;
a release that also carries WP6 rest's pull request 1 makes them at once, see
[Site presentations](#site-presentations-wp6-rest-pull-request-1)):
New page and the starter gallery refuse with their message, menus need a
Site, no media upload until part 2c, and Publish is refused. The Users list is
gone, and `GET /api/media/file/*` still redirects `307` to
`/web-studio/api/media/file/*` (`apps/admin/lib/legacy-redirects.ts`), which
answers `404` (tracked in issue #2874 item 9). `payload_preferences` is
dropped and made again, so stored list settings and pins of the old
collections are gone. The public site is unchanged.

**6. Rollback: forward only.** The migration's `down` throws "forward only"
and Payload rolls it back. An admin build below this release runs against the
new schema as in the window above, so do not return admin below it; fix
forward.

### Site presentations (WP6 rest, pull request 1)

Every Site in `public.sites` has exactly one presentation in
`cms.site_presentations`, under the Site's ID and with the Site's tenant
(plan 6.2, 6.4), whatever the Site's status. One CMS step makes it
(`apps/admin/src/cms/site-presentation-step.ts`): Mission Control's Sites
route runs it after `create_site` commits, the CMS fixtures run it for the
seed's Sites, and the release job runs it for every Site that has none, which
covers a tenant provisioned through the Data API. No SQL changes and no
secret is added. "Same" is equality as PostgreSQL `uuid`; the table holds a
presentation's `tenant` as lower-case canonical text.

**What a release does.** `migrate`, `first-rebuild` and `preview-rebuild`:

1. **Before the first commit.** `migrate`'s preflight, where
   `cms.site_presentations` exists, reads the presentations and then the
   Sites as `postgres` and refuses a presentation with no Site, or under
   another tenant than its Site's, naming each; nothing is migrated or
   deployed. That refusal is `migrate`'s alone: a rebuild's reset removes
   every presentation, and its sweep then writes them all. Before `db push`
   (a rebuild: before its reset) each of the three refuses when the sweep
   could not start: a `RELEASE_CMS_RUNTIME_PASSWORD` the role password step
   would refuse (missing, not 32 to 256 printable characters without spaces,
   or the same as `RELEASE_CMS_OWNER_PASSWORD`), a `cms_runtime` address the
   target check refuses, or no CA where the address says `verify-full`.
2. **After Payload's migrations and the ledger check**, with no migration
   still pending, the sweep reads the presentations, then the Sites, again,
   so a Site made in between is never taken for one without its Site. It
   hands the Sites without a presentation, and nothing else, to its own
   process (`bun scripts/cms/sweep-site-presentations.mjs`), which checks its
   own target, then runs Payload as `cms_runtime` on the job's host over
   `verify-full` against the project's CA, with a `PAYLOAD_SECRET` made for
   the run, and runs the step for each Site. It never deletes or rewrites a
   presentation, and a Site already presented is left as it is. What the
   process prints reaches the log through the release's redaction, without
   the run's secret or the `cms_runtime` password.
3. It reads again: each Site it handed over must now have its presentation.
   The log says how many Sites it handed over; each has its presentation
   afterwards, whether the step wrote it or found it there.

A Site that an older admin build creates while the release runs gets its
presentation at the next release's sweep. In a release that also carries
WP6 part 2b's baseline, the limits of
[The CMS clean baseline](#the-cms-clean-baseline-wp6-part-2b-payload-migration-20261125_120829_clean_baseline)'s
step 5 that wait for a Site presentation (New page, the starter gallery, a
menu's Site) last only until the sweep has run; the media and Publish limits
stay as written there.

**Hosted, read-only, before and after.** On preview and then production,
connected as the job connects
([Connecting as the job does](#connecting-as-the-job-does)):

1. Before the release, find out whether the table exists:
   `SELECT to_regclass('cms.site_presentations') IS NOT NULL AS has_presentations;`
2. If it reads `f`, the release carries WP6 part 2b's baseline: do that
   section's steps 1 and 2 first, then count the Sites only:
   `SELECT count(*) AS sites FROM public.sites;`
3. If it reads `t`, run the query below: `not_matching` must be `0`
   (`presentations` is `0` right after 2b's baseline).
4. After the release, on every database, run the query below:
   `sites_without_one` and `not_matching` are `0`, and `presentations` equals
   `sites`.

```sql
BEGIN READ ONLY;
SELECT (SELECT count(*) FROM public.sites) AS sites,
       (SELECT count(*) FROM cms.site_presentations) AS presentations,
       (SELECT count(*) FROM public.sites s
          LEFT JOIN cms.site_presentations p ON p.id = s.id
         WHERE p.id IS NULL) AS sites_without_one,
       (SELECT count(*) FROM cms.site_presentations p
          LEFT JOIN public.sites s ON s.id = p.id
         WHERE s.id IS NULL OR p.tenant <> s.tenant_id::text) AS not_matching;
ROLLBACK;
```

#### If the Site presentation check stops a release

Two checks can refuse such a presentation, naming each:

- **`migrate`'s preflight**, before the first commit: nothing was migrated,
  written or deployed.
- **The sweep**, after Payload's migrations, when such a presentation
  appeared after preflight: the migrations are committed. Found before the
  sweep starts ("The sweep wrote nothing"), the sweep wrote nothing in this
  run; found by its check after the sweep ("The Site presentation sweep
  ended, but"), the presentations it wrote in this run stay. Presentations
  from earlier runs stay either way.

Read the named presentations, read-only, connected as the job connects. A
presentation can be deleted only when no page, stored page version or menu
refers to it; the database refuses the delete otherwise:

```sql
SELECT p.id, p.tenant, s.tenant_id AS site_tenant,
       (SELECT count(*) FROM cms.pages g WHERE g.site_id = p.id) AS pages,
       (SELECT count(*) FROM cms._pages_v v WHERE v.version_site_id = p.id) AS page_versions,
       (SELECT count(*) FROM cms.navigation n WHERE n.site_id = p.id) AS menus
FROM cms.site_presentations p
LEFT JOIN public.sites s ON s.id = p.id
WHERE s.id IS NULL OR p.tenant <> s.tenant_id::text;
```

- **`pages`, `page_versions` and `menus` all `0`:** delete the presentation in
  one transaction, as `cms_owner` or as `postgres`, which holds its
  privileges: `DELETE FROM cms.site_presentations WHERE id = '<id>';`. Then
  release again; the sweep makes a presentation under its Site's tenant
  where the Site exists.
- **Any of them above `0`:** do not delete. They are content of another
  organization or of a Site Core does not hold; stop and consult the owner.

#### If the Site presentation sweep stops

The migrations are committed; the gates, the heads and the deployment did
not run. Fix what the message names (a refused connection, the pooler's
limit, a timeout), then retry:

- **A release (`migrate`):** start a fresh dispatch of **Release** from branch
  `production` (operation `release`); never use GitHub's **Re-run all jobs** or
  **Re-run failed jobs** on the stopped run. Every migration already committed
  stays applied, and every presentation the sweep wrote is kept and idempotent:
  the next fresh dispatch runs against the current `production` head (applying
  any new migration that reached `production` since the stop, if one did), and
  the sweep hands over only the Sites still without one.
- **A rebuild:** rebuild again (a first rebuild: dispatch it again with the
  census link, typed confirmation and fresh approval). It starts over: the
  reset removes every presentation and the sweep writes them all again. The
  stop's own message says every presentation the sweep wrote is kept and the
  next fresh dispatch writes only those still missing; that holds for `migrate`
  only, and for a rebuild only until the next reset.

A stop of the sweep with a runtime error, not a database or connection
error, points to the runtime the sweep ran on or to the sweep's own code; it
says nothing about the Sites or their presentations. Release 7 stopped so
on 28 November 2026 (`SyntaxError: Export named 'argon2Sync' not found in
module 'node:crypto'`, `Bun v1.3.10`): `supabase/setup-cli` had set up its
own Bun over the job's 1.4.3. The job now sets up the repository's Bun after
the Supabase CLI and checks its runtime before it migrates anything: the step
"Require the repository's Bun and Node.js", which runs
`node scripts/verify/bun-version.mjs --runtime`, stops the job with one
sentence naming the versions it found and the ones required, unless
`bun --version` equals `package.json`'s `packageManager` and `node --version`
satisfies its `engines`. After any stop of the sweep in a release, whatever
its cause, fix the cause (on `production`, where it needs a change), then
dispatch **Release** anew from branch `production` (operation `release`);
never use **Re-run all jobs** or **Re-run failed jobs** on the stopped run,
which runs that run's commit and workflow again.

**Rollback.** Revert the apps; the presentations stay, since pages key on
them. Admin never goes below WP6 part 2b's release.

### The Core surface hosts

`private.core_surface_hosts` (`20261212010100`, release 11) maps each
signed-in surface, `donor_account`, `staff` and `missionary`, to the one Core
name that serves it. Recovery, sign-up, invitation and change-of-e-mail links
open only on that name, and the doorway refuses a link on any other. The
migration creates the table empty; with no row recovery and sign-up send
nothing, an invitation reports "not mailed" and a change of e-mail answers
`403`.

**Where the names come from.** `scripts/release/core-surface-hosts.json`,
keyed by the release environment (`RELEASE_ENVIRONMENT`), not by the
database's marker. Production uses shared development until WP11. Preview
uses the separate disposable project. A host changes only through a reviewed commit to that
file. Each value is a bare, lower-case host name as the table stores it: no
scheme, port, path or trailing dot. Each fully qualified name has at most 253
characters. Each DNS label has 1 to 63 lower-case letters, digits or interior
hyphens. Loopback names are refused.

| Release environment | `donor_account`       | `staff`               | `missionary`               |
| ------------------- | --------------------- | --------------------- | -------------------------- |
| `production`        | `donor.asymmetric.al` | `admin.asymmetric.al` | `missionary.asymmetric.al` |
| `preview`           | none                  | none                  | none                       |

The `production` names are the domains the release promotes for each
surface's app (`PRODUCTION_HOSTS` in `scripts/release/vercel-release.mjs`; a
unit test keeps the two equal). No deployment serves the preview database
or sends mail from it. Its reviewed entry is the string
`no-core-surface-hosts`. A database-only `release` on `preview` logs that
disposition, skips all host reads and writes, and continues through the
remaining migrations, gates and head recording. Until WP11, ordinary QA
previews and the `core-development` deployments use the production release's
database, so links they mail open on the production names.

**The donor account zone.** An environment's entry may also name
`donor_account_zone`: the zone below which each organization's donor account has
its own address, the same value as `DONOR_ACCOUNT_ZONE` on the donor project. The
step writes it to `account_zone` of the `donor_account` row, reads it back and
checks it like a host. Without the key the step writes no zone, and donor links
open on the `donor_account` host. While a donor login exists
(`private.donor_logins` with a `user_id`), the step refuses to take the zone
away, because those donors could not sign in; it says how many accounts that
are and writes nothing ([environments, 5.11](environments.md#511-auth-server-settings-and-donor-logins)). It
counts them inside the write itself, so a login that is being created at that
moment counts as well: the step waits up to five seconds for it. If
that is not enough it writes nothing and stops with "Could not write the Core
surface hosts" and "canceling statement due to lock timeout": start a fresh
dispatch. Addresses that are only
reserved do not count; once the zone is gone no login is created for them. The value is a DNS name of at most 189
characters that ends in `.asymmetric.al` or `.asymmetrical.org`, because the
donor app serves no other zone. It may be the `donor_account` host itself; it
may not be another host, or a parent of one. Add it only after the
addresses answer ([environments, 5.10](environments.md#510-donor-account-addresses-donor_account_zone)).

**What the release does.**

1. Before it reads the database, `migrate` refuses an environment whose key
   is missing or whose entry is invalid. Only preview accepts the explicit
   no-host disposition. A host map must contain exactly the three required
   surfaces, each with a valid host, and at most the donor account zone beside
   them.
2. For a release with a host map, preflight skips the table so a release
   that stopped between `db push` and the write can run again.
3. For a release with a host map, right after `supabase db push` and before the CMS role passwords, one
   transaction (`lock_timeout` 5 seconds) inserts the three rows or updates
   each row whose host or zone differs; then a separate read requires the table to
   exist and hold exactly the file's three pairs and its zone, or no zone. An absent table or any
   other row, missing row or host stops the step: `release-database` fails
   and `release-deploy`, which needs it, does not start. The write is
   idempotent: after fixing the cause, dispatch **Release** anew from branch
   `production` (operation `release`), never **Re-run**.

**Moving a host.** Before the write, the step logs each row it will change
as planned: `Core surface host <surface>: a move from <old> to <new> is
planned`. Only after the transaction commits and the read-back confirms it
does it log `Core surface host <surface> moved from <old> to <new>`. If the
write fails, the step cannot tell whether it committed; if the read-back
cannot run, the write may already be live and is unverified. Either stop
names the planned moves: read the mapping with the read-only check of
[Release 11 domain preflight and read-back](#release-11-domain-preflight-and-read-back)
before acting on them. From the commit on, every protected link and landing
issued on the old name stops working (the guards of `20261212010100`,
item 7), and a pending invitation issued under the old name can no longer be
accepted: `private.check_member_invitation_accept_host` (`20270127010000`)
refuses its acceptance with `42501` "Invitation is invalid or no longer
available". Only a dispatch that sees the remap holds its mail back: one that
mints the invitation or issues its link after the commit finds the new name,
sends nothing and records `invitation_reissue_required`
(`packages/api/src/workflows/functions/member-invitation.ts`). A dispatch
that issued its link before the commit may already have handed the mail to
the provider, so mail with an old-name link can still arrive after the move
and be recorded as sent (`packages/api/src/auth/invitation-link.ts`). Staff
therefore issue again every invitation that was pending on the old name,
whatever its delivery status, and people ask again for a recovery or sign-up
link. Move a host only with that in the release notes.

**Rebuilds.** The first rebuild and the preview rebuild seed the local names
of `supabase/seed.sql` (`localhost` ports). The next production `release`
replaces those rows. The database-only preview release skips them.

**What the operator still checks.** Before the production push, compare the
file's production entry with the domains assigned to the donor, admin and
missionary Vercel projects: the step checks a name's form, not that it is the
right name. After the release, read the table back with the read-only check
of [Release 11 domain preflight and read-back](#release-11-domain-preflight-and-read-back).

### The review's locks (WP7 pull request 1: `20261127070000`)

The file's own note on locks (its header, "Locks.", lines 62-73) says
"readers pass, writers wait". That holds for `public.tenants`,
`public.missionaries` and `public.parties`, which it locks in
`SHARE ROW EXCLUSIVE`. It is wrong for `public.posts`: line 111 takes
`ACCESS EXCLUSIVE`, which conflicts with every lock, a plain `SELECT`
included, and holds it to `COMMIT`. Until the file commits, every read of
`posts` waits: the public and donor feeds, the missionary's Updates page,
Mission Control's review queue, and every read whose policy or embed reaches
`posts` (a post's comments and reactions among them). While the file still
waits for that lock, later reads of `posts` queue behind it too. The file is
applied and is not edited (council R9), so the correction is here.

For a release that carries it:

- The wait lasts as long as the file's work after the lock: the backfill of
  every post (approved, its author, withheld where its worker is restricted)
  and its policy and function changes. Count the posts first, read-only:
  `SELECT count(*) FROM public.posts;` (36 on `develop`'s seed).
- `lock_timeout` (5s) bounds the wait for the lock, not how long it is held.
  A long reader of `posts` makes the file stop with `55P03` before anything
  is applied; dispatch the release again when the database is quiet.
- A read that arrives while the lock is held waits for it, and fails if its
  own `lock_timeout` (when it is not zero) or its `statement_timeout` runs
  out first. Release when the sites are quiet.
- Its committed-check and recovery are in the file's header ("Recovery."),
  with "If the migration committed but its ledger row is missing" above.

### Requiring `public.donors.party_id` (WP5 r5b: `20261129020100`)

`20261129020100_wp5_r5b_donor_party_required.sql` is the contract half of an
expand-then-contract change: it locks `public.donors` in `ACCESS EXCLUSIVE`
mode under `lock_timeout = '5s'`, refuses with `23502` (count only) if any
donor row has `party_id IS NULL`, drops the temporary fill trigger
`donors_fill_party_after_insert_temp` and its function, and sets
`public.donors.party_id` `NOT NULL` in one transaction.

**Read-only checks before a release that carries `20261129020100`.** Run on
preview, then production, before dispatching the release:

1. `SELECT count(*) FROM public.donors WHERE party_id IS NULL;` — go value:
   **`0`**. If it is non-zero, stop and repair first (below).
2. _(Historical — pre-`20270176010000` only; `private.ministry_assignment_key_report()`
   was dropped by `20270176010000_wp5_worker_keys_expand.sql`.)_
   `SELECT * FROM private.ministry_assignment_key_report();` — go value:
   **`0` `invalid` and `0` `pending`** on every table. For releases carrying or
   following `20270176010000`, use the read-only worker-key queries in
   [Constraining worker keys on five tables](#constraining-worker-keys-on-five-tables-wp5-20270176010000-and-20270176020000)
   below instead.
3. `SELECT count(*) FROM public.donors;` — records the table size covered by
   the lock's two passes (the `NULL` count gate and the `SET NOT NULL`
   validation).
4. Confirm the currently live release serves every shipped donor writer with
   its Party named by reading `GET https://<domain><prefix>/api/health/migrations` on
   each live app with `x-vercel-protection-bypass` (`<prefix>` as in
   [Serving under paths](#serving-under-paths)): require `commit` at or
   after release 8 (`bf45f6c62`, checked with
   `git merge-base --is-ancestor bf45f6c62 <commit>`) and the reported
   Supabase head at or after `20261127120200`.

**What a `23502` refusal at migration time leaves behind.** `20261129020100`
rolls back whole: the temporary fill trigger, its function, the nullability of
`public.donors.party_id` and every donor row stay as before, and
`20261129020100` is not recorded in `supabase_migrations.schema_migrations`.
Any Supabase migration dated before `20261129020100` in the same release stays
applied and recorded. Because `supabase db push` stops at the failing file,
none of the stages after it run: no later Supabase migration; none of the
remaining work inside `Migrate (Supabase, CMS role passwords, then Payload as
cms_owner)` (`setCmsRolePasswords`, Payload migrations as `cms_owner`, the
ledger pending check, or the Site presentation sweep); neither of the later
`release-database` steps (`Catalog gates and schema fingerprint against the
replay` and `Record the expected migration heads`); and the `deploy` job
(`needs: database`: app builds, staging, health checks, promotion and Inngest
job registration) is skipped, leaving the running apps untouched.

**Repair and retry.** For a donor row that already has an organization
(`tenant_id IS NOT NULL`) and `party_id IS NULL`, give it a Party only as role
`postgres` with `app.current_tenant_id` unset or equal to that donor's
organization, updating that single donor row where `party_id IS NULL` with
`public.donor_party_for_insert(d.tenant_id, d.profile_id, d.name, d.email)`
(passing a null `profile_id` for a donor that has one creates a duplicate
Party for the same person in that organization). A donor row with no
organization (`tenant_id IS NULL`) cannot be passed directly to
`public.donor_party_for_insert` (a null organization raises `22004`) and is
never given a Party until its single organization is established from links
that can actually point at a null-tenant donor row — `public.follows`,
`public.follower_requests`, `public.donor_feed_preferences`, and
`donors.missionary_id` or `donors.profile_id` where the worker row and
memberships agree on one organization (a valid `public.donations` row cannot
reference a null-tenant donor, `public.missionaries` has no donor column, and prior to
`20270176010000_wp5_worker_keys_expand.sql`, `private.derive_ministry_assignment_id()`
forced `donors.ministry_assignment_id` to null while `tenant_id` was null). Once that
single organization `<tenant_id>` is established, repair that one donor row in
one transaction (`BEGIN; ... COMMIT;`) as role `postgres` with
`app.current_tenant_id` unset or equal to `<tenant_id>`, in order: (1) record
the established organization (and, after `20270176010000_wp5_worker_keys_expand.sql`
dropped `zz_wp5_assignment_key_update`, any known worker's `ministry_assignment_id`)
on that one row (`UPDATE public.donors SET tenant_id = '<tenant_id>'::uuid, ministry_assignment_id = <worker_id_or_null> WHERE id = '<donor_id>'::uuid AND tenant_id IS NULL AND party_id IS NULL;`; no trigger on `public.donors` creates a Party on `UPDATE` because `donors_fill_party_after_insert_temp` was `AFTER INSERT` only and is now dropped, and `donors_assignment_fkey` enforces that any non-null `ministry_assignment_id` belongs to `<tenant_id>`; if `<tenant_id>` already has a donor row with the same `profile_id` under `donors_tenant_id_profile_id_key` or normalized email under `donors_tenant_email_normalized_uidx`, PostgreSQL refuses with `23505` — roll back, stop, and report the collision to the repository owner out of band with no donor ID or personal detail logged); (2) in the same transaction, set `party_id` on that same row by passing `<tenant_id>` explicitly (never the row's old null `tenant_id`): `UPDATE public.donors AS d SET party_id = public.donor_party_for_insert('<tenant_id>'::uuid, d.profile_id, d.name, d.email) WHERE d.id = '<donor_id>'::uuid AND d.tenant_id = '<tenant_id>'::uuid AND d.party_id IS NULL;`, preserving `d.profile_id` and satisfying `donors_party_requires_tenant` and `donors_party_same_tenant_fk`, then `COMMIT;`. Report any row that no evidence places in a single organization to the repository owner out of band with no donor ID or personal detail logged, never guess, and hold the release until the count is `0`. Once repaired, run `SELECT count(*) FROM public.donors WHERE party_id IS NULL;` again (and verify the read-only worker-key queries below after any null-tenant repair; `private.ministry_assignment_key_report()` applies only prior to `20270176010000`), confirm the null-Party count reads **`0`** and all worker-key checks read **`0`**, and start a fresh dispatch of the **Release** workflow from branch `production` (`operation: release`), never GitHub's **Re-run**. Its committed-check and recovery are in the file's header ("Recovery."), with "If the migration committed but its ledger row is missing" above.

### Constraining worker keys on five tables (WP5: `20270176010000` and `20270176020000`)

**Expansion and validation completed in release 11. The later contract check is separate.**

`20270176010000_wp5_worker_keys_expand.sql` ends trigger-based worker-key
derivation on `donors`, `posts`, `follows`, `follower_requests`, and
`missionary_tasks`: under `lock_timeout = '5s'`, it refuses with `23502` (hint
`w5_unkeyed_rows`, count only) if any row on the five tables still has a
derivable key that has not been backfilled, drops the fourteen derive/re-derive
triggers and four owner-only `private` derive-family functions, grants
`INSERT (ministry_assignment_id)` on `public.donors` to `tenant_guard`, updates
`tenant_guard.add_partner`, `tenant_guard.write_missionary_task`, and
`public.missionary_workspace_task_write` to write `ministry_assignment_id`
directly alongside `missionary_id`, updates `public.post_author_public_name` and
`public.staff_post_authors` to read `ministry_assignment_id` directly, adds
composite foreign keys `(tenant_id, ministry_assignment_id)` referencing
`public.missionaries (tenant_id, id)` `ON DELETE RESTRICT` (validated in place on
the four smaller tables and added `NOT VALID` on `public.donors`), adds
`posts_assignment_has_tenant` and `follows_assignment_has_tenant` checks, and
adds `follows_donor_assignment_key` and `follower_requests_donor_assignment_key`
unique indexes. `20270176020000_wp5_worker_keys_validate.sql` validates
`donors_assignment_fkey` in its own transaction under `ShareUpdateExclusiveLock`.

**Read-only checks before a release that carries `20270176010000` and
`20270176020000`.** Run as `postgres` on preview, then production, before
dispatching the release (go value **`0`** for every row):

```sql
-- 1. Unkeyed rows whose login still resolves to a single worker (if non-zero
--    before 20270176010000 applies, run SELECT * FROM private.repair_ministry_assignment_ids();
--    as postgres and re-check before dispatching).
SELECT 'donors' AS t, count(*) FROM public.donors c WHERE c.missionary_id IS NOT NULL AND c.tenant_id IS NOT NULL AND c.ministry_assignment_id IS NULL AND private.assignment_for_profile(c.tenant_id, c.missionary_id) IS NOT NULL
UNION ALL SELECT 'posts', count(*) FROM public.posts c WHERE c.missionary_id IS NOT NULL AND c.tenant_id IS NOT NULL AND c.ministry_assignment_id IS NULL AND private.assignment_for_profile(c.tenant_id, c.missionary_id) IS NOT NULL
UNION ALL SELECT 'follows', count(*) FROM public.follows c WHERE c.missionary_id IS NOT NULL AND c.tenant_id IS NOT NULL AND c.ministry_assignment_id IS NULL AND private.assignment_for_profile(c.tenant_id, c.missionary_id) IS NOT NULL
UNION ALL SELECT 'follower_requests', count(*) FROM public.follower_requests c WHERE c.missionary_id IS NOT NULL AND c.tenant_id IS NOT NULL AND c.ministry_assignment_id IS NULL AND private.assignment_for_profile(c.tenant_id, c.missionary_id) IS NOT NULL
UNION ALL SELECT 'missionary_tasks', count(*) FROM public.missionary_tasks c WHERE c.missionary_id IS NOT NULL AND c.tenant_id IS NOT NULL AND c.ministry_assignment_id IS NULL AND private.assignment_for_profile(c.tenant_id, c.missionary_id) IS NOT NULL;

-- 2. Duplicate (donor_id, ministry_assignment_id) pairs on follows or follower_requests.
SELECT 'follows' AS t, count(*) FROM (SELECT donor_id, ministry_assignment_id FROM public.follows WHERE ministry_assignment_id IS NOT NULL GROUP BY 1, 2 HAVING count(*) > 1) d
UNION ALL SELECT 'follower_requests', count(*) FROM (SELECT donor_id, ministry_assignment_id FROM public.follower_requests WHERE ministry_assignment_id IS NOT NULL GROUP BY 1, 2 HAVING count(*) > 1) d;

-- 3. Keyed posts or follows rows missing tenant_id.
SELECT 'posts' AS t, count(*) FROM public.posts WHERE ministry_assignment_id IS NOT NULL AND tenant_id IS NULL
UNION ALL SELECT 'follows', count(*) FROM public.follows WHERE ministry_assignment_id IS NOT NULL AND tenant_id IS NULL;

-- 4. Cross-tenant or dangling ministry_assignment_id references on any of the five tables.
SELECT 'donors' AS t, count(*) FROM public.donors c LEFT JOIN public.missionaries m ON m.tenant_id = c.tenant_id AND m.id = c.ministry_assignment_id WHERE c.ministry_assignment_id IS NOT NULL AND m.id IS NULL
UNION ALL SELECT 'posts', count(*) FROM public.posts c LEFT JOIN public.missionaries m ON m.tenant_id = c.tenant_id AND m.id = c.ministry_assignment_id WHERE c.ministry_assignment_id IS NOT NULL AND m.id IS NULL
UNION ALL SELECT 'follows', count(*) FROM public.follows c LEFT JOIN public.missionaries m ON m.tenant_id = c.tenant_id AND m.id = c.ministry_assignment_id WHERE c.ministry_assignment_id IS NOT NULL AND m.id IS NULL
UNION ALL SELECT 'follower_requests', count(*) FROM public.follower_requests c LEFT JOIN public.missionaries m ON m.tenant_id = c.tenant_id AND m.id = c.ministry_assignment_id WHERE c.ministry_assignment_id IS NOT NULL AND m.id IS NULL
UNION ALL SELECT 'missionary_tasks', count(*) FROM public.missionary_tasks c LEFT JOIN public.missionaries m ON m.tenant_id = c.tenant_id AND m.id = c.ministry_assignment_id WHERE c.ministry_assignment_id IS NOT NULL AND m.id IS NULL;
```

**Read-only check before the later contract drop of the five `missionary_id`
columns (go value `0` for every row):**

```sql
SELECT 'donors' AS t, count(*) FROM public.donors WHERE missionary_id IS NOT NULL AND ministry_assignment_id IS NULL
UNION ALL SELECT 'posts', count(*) FROM public.posts WHERE missionary_id IS NOT NULL AND ministry_assignment_id IS NULL
UNION ALL SELECT 'follows', count(*) FROM public.follows WHERE missionary_id IS NOT NULL AND ministry_assignment_id IS NULL
UNION ALL SELECT 'follower_requests', count(*) FROM public.follower_requests WHERE missionary_id IS NOT NULL AND ministry_assignment_id IS NULL
UNION ALL SELECT 'missionary_tasks', count(*) FROM public.missionary_tasks WHERE missionary_id IS NOT NULL AND ministry_assignment_id IS NULL;
```

On a `23502` (`w5_unkeyed_rows`), `23505`, or `55P03` refusal at migration time,
`20270176010000` rolls back whole and nothing is recorded in
`supabase_migrations.schema_migrations`; run `SELECT * FROM private.repair_ministry_assignment_ids();`
as `postgres` for `w5_unkeyed_rows` (that function remains present until
`20270176010000` commits), confirm every query above returns `0`, and dispatch a
fresh release run.

### Eve retention commands (AL-2681 pull request A: `20261224010000`)

**Completed in release 11. The transition below is historical.**

`20261224010000_eve_retention_human_commands.sql` makes storing an Eve replay
artifact and setting or clearing a retention hold human commands under
`eve.manage`, and drops the service-key functions that did them. Until
`apps/admin` is promoted, the older build's calls of those functions answer an
error and write nothing; its retention page, downloads and retention runs work
as before.

For a release that carries it:

- No retention run is started between the migration and the promotion of
  `apps/admin`: meanwhile nobody can place a hold before it. The run has no
  schedule; only a platform operator starts it, by hand, from Mission
  Control's retention page. A hold that exists before the migration is
  honoured throughout. An upload in flight on the older build leaves one
  pending row with no file, which expires by itself.
- It locks `public.eve_retention_lifecycle_events` in `ACCESS EXCLUSIVE` mode
  until it commits, because it replaces the table's check on actions and reads
  every stored row to check it. `lock_timeout` (5s) bounds the wait for the
  lock: a long reader makes it stop with `55P03` before anything is applied;
  dispatch the release again when the retention tables are quiet.
- Its committed-check, its observed locks and its Down are in the file's
  header.

### Eve notification settings commands (AL-2681 pull request B: `20261224020000`)

**Completed in release 11. The transition below is historical.**

`20261224020000_eve_notification_settings_commands.sql` makes saving an Eve
notification channel or recipient a human command under `eve.manage`, and
leaves the service key only `SELECT` on both notification configuration
tables. Until `apps/admin` is promoted, the older build's saves of a channel
or a recipient answer an error and write nothing, and so does its
notification settings page, which writes the channel defaults before it reads
them; the notification lane delivers as before.

For a release that carries it:

- Between the migration and the promotion of `apps/admin`, staff cannot pause
  or switch off a channel or remove a recipient through Mission Control while
  the lane still delivers: a notice they wanted stopped can still go out.
  Delivery checks Eve's emergency off before each notice. The emergency off
  is one switch for the whole platform: delivery reads the one row `global`
  (`packages/api/src/eve/governance/store.ts:66-74`), so it stops every
  organization's notices, not only those of the organization whose
  administrator turns it on. A release that also carries AL-2910
  (`20270145010000`, below), as release 11 does, leaves no emergency off in
  that window: the older build sends it as an administrator, which that
  migration refuses. For such a release, engage the emergency off before
  dispatch, as [its section](#eve-answers-only-a-verified-operator-al-2910-20270145010000)
  requires. Ending an email recipient's administrator membership makes
  delivery cancel that recipient's emails
  (`packages/api/src/eve/notifications/delivery.ts`), but it stops one
  recipient's email alone and has not been tried against the older build in
  this window, so do not count on it. Since AL-2910 only a verified platform
  operator on an aal2 session, on the operations address, turns the
  emergency off on or clears it.
- Its committed-check, its observed locks and its Down are in the file's
  header.

### Eve answers only a verified operator (AL-2910: `20270145010000`)

**The transition from release 10 to 11 is complete. Skip the stop and restore unless the [Eve email procedure](#eve-notices-operators-only-and-no-email-yet-al-2910-20270312004000) requires an emergency stop. The admin rollback floor still applies.**

`20270145010000_al2910_eve_operator_only.sql` makes the 34 tenant Eve human
commands and reads answer only a verified platform operator on an aal2 session
who holds the administrator flag in the organization (ADR-0241), takes
`eve.manage` out of the tenant administration bundle, and narrows the 29
`eve_admin_select` read policies the same way. It leaves two other Eve paths
as they were: the platform read `public.platform_eve_history(integer)`
already answers only a verified platform operator on an aal2 session and
reads no one organization, and
the worker commands of the notification lane and the retention run execute
under `service_role`.

`20270147010000_al2910_eve_operator_assignment_lock.sql` replaces that
opening, `tenant_guard.begin_eve_operator_command`, and the 19 platform Eve
commands that write. The opening reads the operator's administrator row
`FOR SHARE`, and the opening and those commands read the operator's row on the
platform operator list `FOR KEY SHARE` through the new
`private.lock_platform_operator_row(uuid)`. A demotion, or a removal by
`scripts/platform/operators.mjs`, waits until an Eve command in flight ends,
and a command that starts after the demotion or removal commits is refused and
writes nothing. It touches no table. Three settings bound three different
waits:

- the migration's own `SET LOCAL lock_timeout = '5s'` bounds only its DDL
  while it applies;
- the `SET lock_timeout TO '5s'` mark on the opening and on the helper bounds
  each Eve command's wait behind a demotion or removal that has not committed,
  for every calling role and whatever the session sets: after five seconds the
  command stops with `55P03`, refused, having written nothing;
- the operator script's `lock_timeout` (30s) bounds a removal's wait for the
  commands in flight.

Release 11 requires both the Core surface-host repair (AL-2671) and AL-2910.
The admin rollback floor is the first build containing #3136 (develop merge
`53d8facd85`). Release 10 (`992a0536e`) exempts emergency-off from the
operator check and sends it through the service client. While that admin
still serves, its HTTP exposure matches release 10. Once this
migration commits, the compatibility RPC refuses the old admin-role stop,
even for an operator using that old route. The service-key branch used by
the checked operator path remains available for M-6.

- **Before dispatch, while Release 10 serves on its own schema**, record
  Eve's global state, connected [as the job does](#connecting-as-the-job-does),
  and keep the complete output with the release record. It covers every
  configured channel, disabled, paused, stale and outside the sweep included:

  ```sh
  psql "$DB" -X -c "select release_enabled, emergency_off, kill_switch_state, policy_status, state_version, now() as recorded_at from public.eve_governance_state where id = 'global'"
  psql "$DB" -X -c "select r.id as launch_id, r.activated_at, m.id as manifest_id, m.revision, m.deployment_id, m.policy_version from public.eve_launch_records r join public.eve_launch_manifests m on m.id = r.manifest_id where r.status = 'active'"
  psql "$DB" -X -c "select max(version) as newest_migration from supabase_migrations.schema_migrations"
  psql "$DB" -X -v ON_ERROR_STOP=1 -v release11=false -f eve-channels.sql
  ```

  Save the query below as `eve-channels.sql`, its psql lines included. It
  gives one row per organization and channel, with what delivery reads
  before it sends (`packages/api/src/eve/notifications/control.ts` and
  `delivery.ts`): the global gate, the channel's switch and pause, its saved
  policy version against the governance state version, and for email its
  recipients and a connected sender. `candidates` counts the enabled, not
  opted-out settings held by a live administrator of the organization with
  an email address, and `recipients` those the worker would send to. The
  query also checks the active delivery policy and a configured budget.
  `db_eligible` reports these prerequisites for a qualifying notice.
  `last_delivered` is historical evidence only.

  `release11` names the schema and the worker the query describes, and psql
  stops when it is missing or not a boolean:
  - `false`, **only before dispatch.** Release 10 has no
    `public.mail_suppression_key`, and its worker reads no email suppression
    (`992a0536e:packages/api/src/eve/notifications/delivery.ts`), so
    `recipients` equals `candidates`.
  - `true`, **only once the release's `apps/admin` serves on the migrated
    database.** `20261218010000` adds the key, and that worker skips an
    address with a bounce, spam or manual suppression in the notice's own
    organization (`packages/api/src/email/consent.ts`). `recipients` leaves
    those out. `unresolved` counts addresses that have no key: that worker
    cannot read their consent, and retries them without sending.

  Between the two, no run of the query describes the worker that serves.
  Stop on any query error, and on any doubt about which schema or worker
  serves.

  ```sql
  select :'release11'::boolean as release11 \gset

  select c.tenant_id, c.channel, c.enabled, c.paused, c.minimum_severity,
         c.policy_version = g.state_version as version_current,
         case when c.channel = 'email' then rcpt.candidates end as candidates,
  \if :release11
         case when c.channel = 'email' then rcpt.unresolved end as unresolved,
  \endif
         case when c.channel = 'email' then rcpt.recipients end as recipients,
         case when c.channel = 'email' then sender.ready end as sender_ready,
         (g.release_enabled and not g.emergency_off and g.policy_status = 'ready'
          and (g.kill_switch_state ->> 'all_automation')::boolean is false
          and (g.kill_switch_state ->> 'active_runs')::boolean is false
          and (g.kill_switch_state ->> 'force_approval')::boolean is false
          and exists (
            select 1 from public.eve_action_policy_catalog a
            join public.eve_approval_policies p on p.trust_zone = a.trust_zone
            join public.eve_operational_budgets b
              on b.scope_type = a.budget_scope_type and b.scope_id = a.budget_scope_id
            where a.action_id = 'engineering.notification.deliver' and a.is_active
              and a.write_class = 'operational' and p.operational_mode = 'allow'
              and (g.kill_switch_state ->> a.governance_domain)::boolean is false
          )
          and c.enabled and not c.paused and c.policy_version = g.state_version
          and (c.channel <> 'email' or (rcpt.recipients > 0 and sender.ready))) as db_eligible,
         (select max(r.updated_at) from public.eve_notification_records r
           where r.tenant_id = c.tenant_id and r.channel = c.channel
             and r.status = 'delivered') as last_delivered
    from public.eve_notification_channel_configs c
    cross join public.eve_governance_state g
    cross join lateral (
      select count(distinct rc.profile_id) as candidates,
  \if :release11
             count(distinct rc.profile_id) filter (
               where public.mail_suppression_key(p.email) is null
             ) as unresolved,
  \endif
             count(distinct rc.profile_id)
  \if :release11
               filter (
                 where public.mail_suppression_key(p.email) is not null
                   and not exists (
                     select 1 from public.email_suppressions es
                      where es.tenant_id = rc.tenant_id
                        and es.email = public.mail_suppression_key(p.email)
                        and es.suppression_type in ('bounce', 'spam', 'manual')
                   )
               )
  \endif
               as recipients
        from public.eve_notification_recipient_configs rc
        join public.profiles p on p.id = rc.profile_id
        join authz.memberships m on m.user_id = p.user_id and m.tenant_id = rc.tenant_id
       where rc.tenant_id = c.tenant_id and rc.enabled and not rc.opted_out
         and p.email is not null
         and m.role = 'staff' and m.is_tenant_admin and m.is_active and m.revoked_at is null
    ) rcpt
    cross join lateral (
      select coalesce(bool_or(s.is_connected and nullif(s.default_from_email, '') is not null
                              and nullif(s.resend_api_key_encrypted, '') is not null), false) as ready
        from public.tenant_email_settings s
       where s.tenant_id = c.tenant_id
    ) sender
   where g.id = 'global'
   order by c.tenant_id, c.channel;
  ```

  Notification delivery runs in the `apps/admin` deployment (`withEve` in
  `apps/admin/next.config.ts`). **Keep one record per worker:** Release 10
  before dispatch, and Release 11 after promotion. With each, keep the time,
  the newest migration, and the ID of the `apps/admin` deployment that
  serves. For each organization and channel keep the query's row, the
  results of the checks below, whether that worker would deliver a
  qualifying notice and, if not, why.

  Use only existing, approved, nonsecret evidence, and record each
  setting's presence, validity or match as `t` or `f` alone. The deployment
  operator checks the server environment without reading a value, as step
  2 of the [Release 11 domain preflight](#release-11-domain-preflight-and-read-back)
  checks `SUPABASE_SECRET_KEY`. Never read, copy or print a secret, a stored
  sender key, a webhook or an address, and never put one in SQL or in the
  release record. A check that cannot be verified stops the release until
  it can: unknown is not ineligible, and cannot waive delivery evidence.

  - **The sweep, on both builds.** The trimmed `EVE_GITHUB_TENANT_ID` must
    pass the UUID check in `packages/eve-runtime/src/notifications/sweep.ts`.
    A missing or malformed setting stops the sweep before it claims
    **either** channel; stop the release until it is verified. A tenant
    match below compares that setting, trimmed and ignoring case, with the
    row's `tenant_id`.
  - **Release 10 (`992a0536e`) delivers for one organization.** Its worker
    claims due notices with `claim_due_eve_notification_records` for the
    configured organization alone
    (`supabase/migrations/20260718093000_eve_email_discord_notifications.sql`),
    so email **and** Discord need a tenant match. Record every other
    organization's channel as outside the sweep, whatever `db_eligible`
    says.
  - **Release 11 delivers for every organization.** Its worker lists the
    due notices of all of them with `due_eve_notification_records`
    (`supabase/migrations/20261223040000_eve_notification_budget_wait.sql`).
    Discord alone needs a tenant match: another organization's Discord
    notice ends `terminal_failed` with
    `discord_channel_of_another_organization` and sends nothing. Email goes
    from each notice's own organization's sender to its recipients. So
    before dispatch, list every other organization's email channel that is
    `enabled` `t` and `paused` `f`, whatever else blocks it now: Release 11
    could reach it, and the release authorizes no new organization's email.
  - Confirm the delivery action's policy, governance domain (currently
    `production_writes`) and budget configuration match the release record.
    A forced approval or disallowing policy blocks automatic delivery.
    Preserve deliberate holds. Investigate an unexpected refusal before
    dispatch. The query does not consume a budget or predict the next
    window. If an eligible notice is deferred for budget after promotion,
    wait for the recorded retry and verify its outcome. A deferral proves
    no delivery.
  - **Email recipients.** Require `recipients` above `0`, and `unresolved`
    `0` where the query shows it. Both builds parse every administrator
    address in the worker's list, opted-out ones included
    (`packages/api/src/eve/notifications/store.ts`): one malformed address
    fails the organization's email, which the counts cannot show. Confirm
    a deliverable recipient from existing operator evidence without
    recording addresses; a failed consent read leaves the check open. Each
    recipient must already be approved for platform-owner notices
    (`openspec/specs/eve-email-discord-notifications/spec.md`): the
    administrator flag approves no one. Never lift a suppression or add a
    recipient to make a channel deliver.
  - **Email sender.** `sender_ready` reads the database alone. Both workers
    decrypt the stored sender key with `RESEND_ENCRYPTION_KEY`
    (`packages/api/src/email/crypto.ts`); without it every email attempt
    fails and is retried until its attempts run out. Record whether the
    serving deployment has it. Release 11 also reads
    `RESEND_ENCRYPTION_KEY_PREVIOUS` during a
    [rotation](../guides/features/resend-integration.md#rotate-resend_encryption_key-critical),
    never in place of the current setting; record whether it is set.
    Presence proves neither that a key matches the stored one nor that a
    send succeeds.
  - **Discord.** Require a tenant match, and that the configured
    `EVE_DISCORD_WEBHOOK_URL` passes `validDiscordWebhook` in
    `packages/api/src/eve/notifications/delivery.ts`, on both builds, for
    the approved destination. Never copy the webhook, put it in SQL or
    print it in the release record.
  - A known missing setting, invalid webhook or organization mismatch makes
    that channel ineligible. Record the reason. If the channel should be
    working, resolve the discrepancy before dispatch and take a new
    baseline, keeping the first.

  The channels that pass every check form the **Release 10 set**: what the
  serving worker would deliver. Hard suppressions are counted after
  promotion, on the migrated schema.

  If `emergency_off` is already `t`, a stop is on: leave it on, do not engage
  another, and note in the release record that it predates the release.

- Name Eve's starting state in the release record. The restore after
  promotion and the check "Eve release restored" follow it. The blocking
  switches are every switch but `force_approval`: activation and the canary's
  close refuse while any of them is engaged (`eve_launch_blocked`).

  | State                      | The record shows                                           |
  | -------------------------- | ---------------------------------------------------------- |
  | 1. Stopped                 | `emergency_off` `t`                                        |
  | 2. Not released            | `release_enabled` `f` and `emergency_off` `f`              |
  | 3. Released                | `release_enabled` `t` and every blocking switch `f`        |
  | 4. Released under a switch | `release_enabled` `t` and at least one blocking switch `t` |

  A switch the record shows engaged was set by a person: only an
  authenticated administrator actuates a switch
  (`packages/api/src/eve/governance/control.ts`). It stays engaged through the
  restore, because a stop a person set stays a person's to clear. In state 4,
  name who set each one and keep the output with the record:

  ```sh
  psql "$DB" -X -c "select distinct on (target) target, actor_profile_id, created_at, change_summary from public.eve_audit_events where action = 'kill_switch.set' and result = 'succeeded' order by target, created_at desc"
  ```

- Then, in states 2, 3 and 4, engage Eve's emergency off in Mission Control's
  Eve settings on the serving build, note the time, and leave it on until the
  release's `apps/admin` is promoted. From the moment this
  migration commits until that promotion nothing else stops Eve's delivery:
  the serving build's emergency off sends the actor role `admin`, and
  `set_eve_release_safety_control` now refuses every role but `super_admin`
  with `42501` (`eve_launch_safety_permission_required`), even for a verified
  operator, while the candidate's own Eve settings serve only once it is
  promoted. Before the migration the serving build's emergency off still
  works, and delivery reads it before each notice, so a stop engaged then
  holds through the window. After promotion, only a verified platform
  operator on an aal2 session, on the operations address, clears it.
- **While the database runs ahead of the serving admin**, keep the stop on
  and restore nothing. Once `20261218020150` commits, the Release 10
  worker's claim function is gone: its sweep fails with `PGRST202` and
  changes nothing until the release's `apps/admin` serves. A quiet
  notification lane in this window proves neither readiness nor an empty
  queue, and no snapshot taken in it counts as either record. If the
  promotion fails, follow the recovery at the end of this section.
- **After promotion, before the restore**, confirm that the release's
  `apps/admin` serves on the migrated database. With the stop still on, run
  the newest-migration query above and the `release11=true` channel command
  of the check "Eve release restored" below, repeat the deployment checks
  with Release 11's rules, and keep the output as the **Release 11
  record**, apart from the first. The stop and the advanced state version
  make every `db_eligible` `f` here. Project the **Release 11 set** from
  the channels the first record shows `enabled` `t`, `paused` `f` and
  `version_current` `t`, the ones saved again below: those that pass every
  Release 11 check with this record's `recipients`, `unresolved` and
  `sender_ready`. Compare it with the Release 10 set and, before the stop
  is cleared, account in the release record for each difference:
  - **Another organization's email channel** that Release 11 reaches stays
    held. Leave it out of the save below: delivery refuses it under its
    earlier version (`policy_version_mismatch`) until a verified operator
    saves it. Name it for the owner of Eve operations.
  - **An email channel that lost its last recipient** to a bounce, spam or
    manual suppression in its own organization leaves the set. Record the
    channel and how many recipients suppressions removed (`candidates` less
    `unresolved` less `recipients`), never an address, and lift or add
    nothing.
  - **Anything else** stops the restore: a nonzero `unresolved`,
    `candidates` that differ from the first record, a setting that passed
    before and fails now, a new destination, or any difference without a
    cause in the record. Keep the stop on and investigate until the record
    explains it.

  The **expected set** is the Release 10 set less the channels held or
  dropped above. A change of worker alone authorizes no delivery.

- After the release's `apps/admin` is promoted and the Release 11 record
  accounts for every difference, restore the recorded state. A
  verified platform operator on an aal2 session, on the operations address,
  takes each step in **Eve Operations**, and leaves every switch the record
  shows engaged as it is.
  - **State 1.** Restore nothing and leave the stop on.
  - **State 2.** Select **Clear emergency (keep release off)** under
    **Launch readiness**, step 2 of
    [Return to a launchable state](../guides/operations/eve-emergency.md#return-to-a-launchable-state).
    Nothing more: release stays off, and `all_automation` and `active_runs`
    stay engaged until a later launch review clears them (step 3 there). With
    release off, Eve's governance refuses every action before it reads a
    switch (`packages/api/src/eve/governance/kernel.ts`), so the two change
    nothing until then.
  - **State 3.** Select **Clear emergency (keep release off)**, then clear
    `all_automation` and `active_runs`. The stop rolled back the active launch
    record and its manifest, and no earlier manifest, review or activation
    resumes Eve. Generate a new manifest for the promoted build and follow
    [the Eve launch runbook](../guides/operations/eve-launch.md) from section 1
    through section 4,
    [Activate and complete the canary](../guides/operations/eve-launch.md#4-activate-and-complete-the-canary)
    (the button reads **Activate this deployment**), and section 5. Then save
    the channels again, as below.
  - **State 4.** Select **Clear emergency (keep release off)** and clear
    nothing else yet. For each switch the record shows engaged, ask the person
    the query above names (where it names no one, the owner of Eve operations)
    whether to lift it for the launch.
    - If they lift it: clear each switch the stop engaged that the record
      shows clear, then, on their word, their switch, and follow state 3's
      launch through section 5. Engage their switch again as soon as the
      canary closes, then save the channels again, as below. Activation and
      the canary's close both refuse while it is engaged, so it is off from
      before the new manifest until the canary closes, at most 15 minutes
      after activation.
    - If they keep it, stop there. Eve stays unreleased, held by that switch,
      and `all_automation` and `active_runs` stay engaged as in state 2. Eve
      cannot be released while a blocking switch is engaged; it is released
      again through the launch runbook once that person lifts the switch. Hand
      it to them in the release record.
  - **Save the channels again** (states 3 and 4, after a launch). Every
    change to Eve's governance (the stop, the clear, each switch, the
    activation) advances its state version, and delivery refuses a channel
    saved under an earlier one (`policy_version_mismatch`,
    `packages/api/src/eve/notifications/control.ts`). After the last such
    change, for each channel the record taken before dispatch shows
    `enabled` `t`, `paused` `f` and `version_current` `t`, eligible or not,
    except a channel the Release 11 record holds, a verified operator
    holding that organization's administrator row selects
    **Pause**, waits for that save to succeed, then selects **Resume** and
    verifies that the original settings are back with the current policy
    version. If either save is unconfirmed, reread the channel before
    retrying. If Pause succeeded and Resume failed, resolve the failure
    and resume that channel before sign-off.
    Include a channel missing a recipient or sender at the time of the
    record so it can deliver when one is added. A disabled or paused channel
    needs no save because turning it on stamps the current version.
    Leave a channel recorded `version_current` `f` as it is. Saving it
    would turn on delivery the record shows refused.
- Check "Eve release restored" with the queries below. `<since>` is the
  activation time after a launch, the time the stop was engaged in state 2 or
  in state 4 with the switch kept, and the time of the record in state 1.

  ```sh
  psql "$DB" -X -c "select release_enabled, emergency_off, kill_switch_state, policy_status from public.eve_governance_state where id = 'global'"
  psql "$DB" -X -v ON_ERROR_STOP=1 -v release11=true -f eve-channels.sql
  psql "$DB" -X -c "select tenant_id, channel, count(*) as delivered, min(updated_at) as first_delivered from public.eve_notification_records where status = 'delivered' and updated_at > '<since>' group by tenant_id, channel order by tenant_id, channel"
  ```

  What closes the check depends on the recorded state:
  - **State 1.** The first query shows the four values of the record, the
    second shows every channel as the Release 11 record does, and the third
    returns no rows.
  - **State 2, and state 4 with the switch kept.** The first query shows
    `release_enabled` `f`, `emergency_off` `f`, `policy_status` as recorded,
    and `kill_switch_state` as recorded except `all_automation` and
    `active_runs`, which are `t`. The second shows every channel's `enabled`
    and `paused` as recorded and `db_eligible` `f`, and the third returns no
    rows. `version_current` is not compared: no channel delivers while
    release is off, and the next activation advances the version again. In
    state 4 the release record also names the switch kept, who set it, and
    that Eve stays unreleased until they lift it.
  - **State 3, and state 4 with the switch lifted.** The first query shows
    `release_enabled` `t`, `emergency_off` `f`, and `kill_switch_state` and
    `policy_status` as recorded, a lifted switch engaged again. The second
    shows every channel's `enabled`, `paused` and `minimum_severity` as
    recorded, `version_current` `t` on each channel saved again, and
    `db_eligible` as recorded, except `f` on each channel the Release 11
    record held or dropped. Repeat the deployment checks above with Release
    11's rules. The set of eligible organization and channel pairs must
    match the expected set.
    If it was nonempty, the third query must show at least one new
    `delivered` notice for a pair in that set and none outside it. If it
    was empty, the third query must return no rows. For example, a Discord
    channel for a different organization cannot supply delivery evidence
    even if `db_eligible` is `t`.

  Keep the release open if a channel of the expected set lost its
  destination, a channel outside it became eligible, a delivery went to a
  pair outside it, a difference from the Release 10 set has no cause in the
  release record, or the evidence is incomplete. Investigate the change
  before signing off.

- Notices are not held during the stop and are not sent later. A notice Eve
  raises while the stop is on is refused when it would be queued and leaves
  only an audit event, `notification.enqueue_suppressed`. A queued notice that
  comes due is closed as `suppressed` (`cancelled` if it had expired), with
  `provider_response_class` `policy_suppressed` and an audit event
  `notification.delivery_suppressed`. Both builds do this
  (`packages/api/src/eve/notifications/delivery.ts`). Neither clearing the
  stop nor a new activation sends any of them. List them from the time the
  stop was engaged:

  ```sh
  psql "$DB" -X -c "select created_at, tenant_id, action, target, evidence_summary from public.eve_audit_events where action in ('notification.enqueue_suppressed', 'notification.delivery_suppressed') and created_at >= '<stop time>' order by created_at"
  psql "$DB" -X -c "select id, tenant_id, channel, status, updated_at from public.eve_notification_records where provider_response_class = 'policy_suppressed' and updated_at >= '<stop time>' order by updated_at"
  ```

- Between this migration's commit and the admin's promotion, the serving
  build (`992a0536e`) still serves Eve to every tenant administrator, as
  production did in release 10. Its Eve routes act through the service client, so
  these migrations' operator checks do not reach them; the app checks the
  administrator flag, and the operator list only for the governance change.
  The difference between the release-10 database and the migrated one, for
  every function and table that build's Eve code uses, is this:
  - **Eve settings** (`/settings/eve`) opens, and all but one of its panels
    read what they read in release 10. That is the governance state with the 20
    latest run summaries across organizations, launch readiness, retention,
    engineering monitors, admin memory, model policy and the approval budget.
    Every table they read keeps `service_role`'s `SELECT`, and they name
    their columns, so no added column shows.
  - The notification panel does not load. Its `GET` writes the default
    channel rows before it reads
    (`992a0536e:packages/api/src/eve/notifications/route.ts:60`), and
    `service_role` lost `INSERT` on `eve_notification_channel_configs`, so
    the request fails and the panel shows its load error instead of the
    notification settings and records.
  - These writes still succeed. Each runs the same function body as in release 10,
    with an empty search path, and the helpers it calls answer a
    service-client call as they do today:
    - admin memory: create, edit, delete and auto-save;
    - model policy: draft, evaluate, activate, roll back and budget override;
    - approval requests and decisions, and the audit tracer check;
    - the engineering monitor worker's runs and findings.
  - Everything else it writes fails, and the panel shows that route's error:
    - launch manifests, reviews, permission grants, activation and canary
      close, retention holds and replay artifacts: their functions now take
      other arguments or are gone;
    - notification settings and records: `service_role` lost `INSERT`,
      `UPDATE` and `DELETE` on those tables, and
      `claim_due_eve_notification_records` is gone;
    - its emergency off and clear: `set_eve_release_safety_control` takes
      `super_admin` only and has no clear.

  Nothing in that window goes beyond release 10, and some of it is
  refused. To close Eve to tenant administrators for the window anyway, the
  operator may block `/settings/eve` and `/api/admin/eve/` on the admin
  domain at the edge from dispatch until promotion, then lift the block.

- If the admin's promotion fails, or the admin is rolled back, after this
  migration has committed, Eve stays stopped. Leave the emergency off on and
  run none of the restore steps above yet, and keep the database protection
  in place. Then, in this order:
  1. Recover an admin build that matches the migrated database. Either
     dispatch Release again from the current release branch with the original
     app selection ([partial-promotion recovery](#if-a-promotion-fails-part-way)),
     or select a compatible admin deployment at or above the floor, or fix
     forward. Rolling admin below the floor reopens the HTTP exemption and is
     prohibited.
  2. Verify the serving deployment. Record the deployment ID actually serving
     each app and check the migration health response on each promoted
     domain. Confirm that the admin domain serves the recovered build, that an
     aal2 operator can use the operations host, and that ordinary staff access
     is refused.
  3. Take the Release 11 record, then restore the recorded state with the
     steps after promotion above for the state the record names, and close
     the check "Eve release restored" with that state's evidence (in state 4
     with the switch kept, the evidence that Eve stays held by it). Only then
     declare the release complete.
- The migration Down restores the predecessor's privileges and is reserved
  for an intentional database reversal.
- `ALTER POLICY` takes each of the 29 Eve tables in `ACCESS EXCLUSIVE` mode
  until the migration commits. `lock_timeout` (5s) bounds each wait: a long
  reader makes it stop with `55P03` before anything is applied; dispatch the
  release again when Eve is quiet.
- Its committed-check and its Down are in the file's header.

### Eve notices: operators only, and no email yet (AL-2910: `20270312004000`)

`20270312004000_al2910_eve_notice_recipients.sql` lets only a platform operator
who administers the organization be a recipient of Eve's email notices. The
`apps/admin` build that ships with it sends no Eve email: Core has no mail
sender of its own yet, and that build never uses an organization's connection.
The migration replaces three functions and changes no row.

For a release that carries it:

- **Before dispatch**, pause each organization's email channel that is
  `enabled` `t` and `paused` `f`: until `apps/admin` is promoted, the older
  build still mails notices through an organization's connection. A verified
  operator holding that organization's administrator row selects **Pause** in
  **Eve Operations**. Confirm with the [email query](#checks-on-each-database)
  that no enabled email channel is left unpaused, and let a notification sweep that is
  already running finish. A pause does not advance Eve's governance state, so
  Discord and the active launch go on.
- **After promotion**, leave them paused until task 2.1a of
  `add-eve-email-discord-notifications` gives Core a sender. If the release also
  follows the `20270145010000` steps, leave email out of **Save the channels
  again**.
- An email notice raised or due while its channel is paused is suppressed. It is
  not sent later.
- **If a channel cannot be paused** because no operator administers its
  organization, use the emergency off instead, with the record and the restore
  steps of the section on the verified operator. Discord notices raised or due
  during the stop are lost.
- After promotion no email channel delivers, whatever `sender_ready`,
  `recipients` and `db_eligible` say in the query of the section on the
  verified operator above. Leave email out of the expected set. On a channel
  that is on, an email notice that comes due ends `terminal_failed` with
  `platform_sender_unavailable`, or `cancelled` with the class
  `recipient_ineligible`, and is not sent later. The audit history gives the
  reason.
- A stored setting that names an administrator who is not on the operator list
  sends nothing once this build serves: a notice may still be queued for it, and
  the worker cancels it. Nobody has to change it.
- To go back, promote the previous `apps/admin` build first, with email channels
  paused, then run `rollback_20270312004000_al2910_eve_notice_recipients.sql`.
  This build's worker cannot read a notice from a database without the new key.

### Member comments (AL-2671)

**Expansion shipped in release 11 and the contract in release 13. Keep the rollback limits below.**

**Expansion only in the first release.** Ship
`20270158000000_al2671_comment_reader_expand.sql` with the donor and missionary
builds that call `public.post_comments_for_reader(uuid)`. Keep the contract
out of this merge and release. A successful migration, a green health route
or an empty comment list alone cannot establish compatibility.

Run the rehearsal before a push to `production` or a manual Release dispatch.
The job stages, checks and promotes in one command. Its route probe runs
without a member session. There is no pause for manual checks between the
probe and promotion.

1. **Before release**, rehearse on an isolated database with a populated
   update, a named comment and a reply. Apply the expansion and verify the
   previous builds still show the thread. Then sign in on the candidate
   donor and missionary builds. On each surface check the count, bylines,
   permitted avatars and absence of an age for an undated comment. In the
   comments response check the reply's `parent_id` and absence of login IDs.
   Check that an assignment without access gets 404 for that update and
   verify staff moderation separately. Stop if any check fails. A database
   rehearsal alone cannot verify the signed-in apps.
2. **Immediately after promotion**, record the release run, database head,
   build commits and deployment IDs actually serving each app. Verify
   migration health against the expected heads and repeat the signed-in
   checks on those deployments. Record the results. On failure, withhold
   sign-off and fix forward or restore a known compatible build. For a
   [partial promotion](#if-a-promotion-fails-part-way), follow the recovery
   procedure and recheck every serving app, including any skipped on retry.
   Leave the expansion in place throughout recovery. Remove it only if every
   reader build and rollback target has retired and the old reads are available.
3. **Hold the contract merge** until a completed earlier release has passed
   those checks. Record that every pre-reader instance and in-flight request
   has drained, no alias or client still uses the old reads, and every
   eligible rollback build uses the new reader. Check traffic and deployment
   inventory across both apps. Missing evidence or a rollback to a pre-reader
   build keeps this gate closed. Never combine the two releases.

**Privacy remains open until contract.** During expansion a signed-in member
can still read `post_comments.user_id` on visible updates. The old
`public.post_comment_authors` and its executable `authz.post_comment_author_names`
helper still key names by login. Existing same-tenant reaction reads and
the ability to request another user's interactions also remain. The new
GET returns no login ID and has no legacy fallback. Staff retain their
separate moderation read throughout.

**Contract in a later release only.** Before merging the contract, attach
the expansion evidence above to the release record. Recheck it immediately
before the release trigger. Compare each serving deployment's commit, ID,
project and `/api/health/migrations` result with the recorded successful release.
Verify the applied migration list includes `20270158000000` and the
recorded Supabase head is at least that version. Identify a tested reader
deployment for each app as its rollback target. Stop on any mismatch.

Migration `20270250040000_al2671_engagement_privacy.sql` requires the
authenticated reader and rejects an older recorded head. Only a disposable
replay with no recorded heads can start without a previous release. The job
records heads **before** app promotion, so the SQL check cannot prove that
a deployment succeeded or that an old client retired. Never advance a head
by hand to satisfy this check. A refusal (`55000`) requires investigating
the missing prerequisite before retrying.

- On an isolated database, apply the contract and check the previously
  promoted reader builds, the release candidate and the rollback builds
  before dispatching Release or pushing to `production`. Repeat the signed-in
  thread, 404 and moderation checks above. Confirm a non-staff reader gets
  no comment table or old naming RPC rows, no naming-helper execution and
  only permitted reactions. Check counts and a current Member Care session's
  own editor folder. Stop the release if the rehearsal fails.
- Immediately after promotion, repeat these checks on every serving build,
  including any the release skipped. If no apps need promotion, check them
  as soon as the migration and release gates finish. Record the results
  against the actual deployment IDs and database head. Hold privacy sign-off
  until all checks pass. On failure, recover using the tested reader builds
  or a forward fix and recheck the serving deployments.
- For failed promotion or application rollback keep the contract and serve
  only the tested reader builds. A pre-reader build would silently lose
  comments. If the database change itself must be reversed, use
  `rollback_20270250040000_al2671_engagement_privacy.sql` through the
  reviewed database recovery procedure. It keeps the reader and its grant,
  restores the prior member and naming access, and reopens the reaction and
  login exposure. Withdraw privacy sign-off and recheck populated reads
  and moderation. Keep the expansion installed. Any return to pre-reader
  builds requires this database reversal first and a new retirement review.

### Import file and staging purge (AL-2671: `20270258010000`)

`20270258010000_al2671_import_purge.sql` adds the import worker's purge
step. It ships report-only: it finds and reports what it would delete and
deletes nothing until the owner turns deletion on (ADR-IM-015 point 12).

Once `apps/admin` is promoted, each `import-schedule` run first works on
active imports, then runs the purge with its own budget of 10 seconds. A run
starts every ten minutes. When staff check, commit, reverse, stop or resume
an import, the server also requests a run. One run works at a time. If the
request fails, the server logs `[imports] run_not_requested`. Repeating an
action on the same batch, at the same state and row count, within 24 hours
can count as a duplicate without a log message. In either case the next
scheduled run can pick up the work.

The import part takes one chunk from each active import in turn for up to 180
seconds. When a chunk fails, its import keeps its 60-second lease, and the run
takes no new chunk later than 30 seconds after it claimed the failed one, so an
import loses at most one lease a run. The fifth lost lease in a row pauses the
import. With only scheduled runs that can take about 50 minutes from the
first failure. With back-to-back runs requested by staff in any organization
it can take as little as five minutes.

Allow at least 240 seconds for the function. A shorter limit can end a run in
the middle of a chunk, which also costs a lease.

The purge always reads its report first. The run output carries it as
`purge.deletes`, `purge.total` (batches due now) and `purge.due` (the first
100 in the order the purge takes them: batch, organization, state, date and
any purge problem, no row content). While `purge.deletes` is false the run
stops there.

With deletion on, a run takes up to ten due batches. A step removes the
batch's uploaded file from the private `core-imports` bucket through the
storage service and checks that it is gone, each call limited to 5 seconds,
then deletes up to 1,000 of the batch's staged rows. A call that runs out of
time counts as not removed. The step that deletes the last row records
`purged_at` and one `import.purged` audit row with no row content.

**Keep this purge and the Data Tools retention sweep in report-only mode.**
Only the owner may turn on deletion for this purge, and only after confirming
all four conditions below.

1. At least 7 days have passed since the release that carries this migration
   was applied and `apps/admin` promoted. From then on every draft's page has
   shown the date from which it can be discarded, so a draft whose date passed
   while the purge was report-only has had its full 7 days of notice
   (ADR-IM-019 point 14) before the first run that deletes. Turning deletion
   on sooner would discard such drafts with less notice.
2. The hosted signed-upload link lifetime is comfortably under 24 hours (the
   storage service's default is 7,200 seconds; see below).
3. The owner has reviewed the reports since promotion. `purge.due` lists the
   batches due for deletion and `purge.failed` is 0. A Legal hold on the whole
   ministry stops the purge for every batch of that ministry. `purge.due`,
   `purge.total` and the query for late batches below still list or count those
   batches even though the purge passes over them.
4. A member can place a Legal hold under its own Phase 12 permission, the
   system records each use of that permission, and a confirmed hold protects
   the file even while a purge is running. This condition is still open.
   The ministry's Legal hold commands remain closed.

**Holding a single batch.** Before a run claims the batch, the owner can set
`held` in the production project's SQL editor as `postgres`. Replace both IDs
and have a second person review the statement before running it.

```sql
UPDATE private.import_batches
   SET held = true
 WHERE id = '<batch ID>'
   AND tenant_id = '<ministry ID>'
   AND purged_at IS NULL
RETURNING id, state, held, purge_at, purge_tried_at;
```

Require exactly one row with the requested batch ID and `held` true. No row
means the batch was already purged or an ID is wrong. If `purge_tried_at` is
not empty, a run has already claimed the batch. Check the file in storage.

A run that has already claimed a batch deletes none of its rows once the hold
is recorded, but it can still remove the uploaded file in the seconds that
follow. The batch's `purged_at` stays empty and its `purge_problem` keeps what
an earlier attempt left there. A batch of more than 10,000 rows also takes
several runs, and its file goes in the first step. If a run has claimed the
batch or deletion has ever been on, wait a minute. List every batch of the
ministry that a run has taken and left unfinished. Check in storage that each
file is still there. Report a missing file to the person who asked for the hold.

```sql
SELECT id, object_key, purge_tried_at, purge_problem
  FROM private.import_batches
 WHERE tenant_id = '<ministry ID>'
   AND purged_at IS NULL
   AND purge_tried_at IS NOT NULL
 ORDER BY purge_tried_at DESC;
```

**Turning on deletion.** Only after all four conditions hold may the owner
run the following statement in the production project's SQL editor as
`postgres`, giving the reason.

```sql
SELECT private.set_import_purge_deletes(true, '<why deletion is turned on now>');
```

It records the new value, the time, the database role that ran it and the
reason in `private.import_purge_settings`, and one `import.purge_deletes_changed`
audit row. `false` with a reason returns the purge to report-only. No tenant,
staff or service session can read or change the setting. To read it:

```sql
SELECT deletes, changed_at, changed_by, reason FROM private.import_purge_settings;
```

The file and the staged rows are kept at least until the batch's `purge_at`,
which the import commands set. Once deletion is on, the runs after that date
delete them, unless the batch or its ministry is held:

| Batch                                                   | File and staged rows can be deleted from                |
| ------------------------------------------------------- | ------------------------------------------------------- |
| An upload that was never checked                        | 24 hours after the last upload attempt                  |
| A checked file that was not committed                   | 14 days after the check finished                        |
| A check paused during validation                        | 14 days after it last paused or resumed                 |
| A rejected or stopped batch                             | 14 days after the check finished                        |
| A committed batch, reversed or not                      | 30 days after the commit, when its reversal window ends |
| A batch running, or paused while importing or reversing | Never, while it stays so                                |

An upload attempt either issues the upload or retries it, and a retry signs a
new upload link. Each link is valid for 7,200 seconds (2 hours, the storage
service's signed-upload lifetime; the owner confirms the hosted value), so an
unchecked upload is purged at least 22 hours after every link it was given
has expired, and within 24 hours and one run of its last attempt.

An unchecked upload, an uncommitted checked file or a check paused during
validation is first marked `rejected` with the problem `expired` (a paused
check also loses its phase), so nothing can check, commit, resume or upload it
again, and the Imports page shows it as Discarded. From 7 days before its
date, the page shows the date from which it can be discarded if nothing
changes; resuming a paused check restarts its 14 days. A running batch, and a
batch paused while importing or reversing, is never purged: its file may still
be needed to finish or reverse it. A run skips a batch if the owner sets
`held` before the run claims it. Once the hold is released, a run with
deletion on can purge it as soon as its `purge_at` has passed. A Legal hold
on the whole ministry stops the purge of all its batches until it is released.

The Imports page says only when a file and its rows can be deleted at the
earliest, that deletion may come later, and that a held import, or one paused
while importing or reversing, keeps them. That stays true while the purge is
report-only and after deletion is on.

The purge keeps the batch record for the life of the account: its state,
counts, digest, expected and actual totals, problem, who issued and committed
it, its outcomes and its bindings. Every Party, donor, worker, fund, gift and
external identifier the import wrote keeps its `import_batch_id`.

Each run takes the organization tried least recently first, then the batch
tried least recently, then the oldest date. One organization's failing,
locked or large batches therefore never hold back another organization's: a
due batch of another organization is purged in the same run or the next.

A batch whose file cannot be removed keeps its file and its rows. Its status
reports `purge_problem` `file_not_removed`, kept apart from the import's own
`problem`, and the run output counts it under `purge.unremoved`. It is tried
again no sooner than one hour after its last try, and while fewer than ten
batches are due a run, within one hour and ten minutes. The problem clears
when a step succeeds. To list such batches, and batches whose purge is more
than a day late, run this read-only query:

```sql
SELECT tenant_id, id, state, purge_at, purge_problem
  FROM private.import_batches
 WHERE purged_at IS NULL
   AND NOT held
   AND (purge_problem IS NOT NULL
        OR (purge_at < now() - INTERVAL '1 day'
            AND (state IN ('uploading', 'ready', 'rejected', 'committed', 'reversed', 'stopped')
                 OR (state = 'paused' AND phase = 'validate'))))
 ORDER BY purge_at;
```

For a release that carries it:

- Until `apps/admin` is promoted, the older build never calls the purge:
  nothing is reported or deleted, and the Imports page shows what it showed
  before.
- After the promotion, every run reports and nothing is deleted until the
  owner turns deletion on.
- Once deletion is on, batches whose date passed while the purge was
  report-only are purged over the first runs, ten a run. With the first
  precondition above met, each of their drafts has shown its date for at least
  7 days by then.
- Its committed-check, its locks, its Recovery and its Down are in the file's
  header.

### Import explanations and gifts dated in the future (AL-2671: `20270357338000`)

`20270357338000_al2671_import_explanations.sql` adds
`private.import_rows.detail`, two functions that only `tenant_guard` executes,
and replaces `tenant_guard.stage_import_chunk` and
`tenant_guard.import_batch_status` in place. It rewrites no row and sets
`lock_timeout` to `5s`.

The apps and the database can ship in either order. The running release ignores
the added keys, and a file check that the running release's worker carries out
stores the explanations the database can give by itself. The new app shows a
general sentence for a row without an explanation, and a short ID for a legal
entity without a name.

From this migration on, the file check refuses a new gift dated after today in
its legal entity's tax time zone. A row that was checked before the migration is
not checked again: not when the rest of its file is checked, and not when the
file is imported. Run this read-only query right after the migration, as role
`postgres`. It uses the file check's own rule, so it needs the migration. Run it
again a few minutes later: a part of a file that was being checked while the
migration committed can still join the list.

On the upgrade from release 13, `legal_entities.tax_time_zone` starts
`NULL`. Until staff save the issuer's zone, `import_gift_date_in_future`
uses UTC+14. A date already reached there may still be tomorrow for that
issuer. Repeat the query immediately after saving each zone and before
organizations commit `ready` imports or resume imports `paused` in phase
`apply`. Keep affected imports on hold and follow the instructions below.
An import already `committing` is absent from the list and its future gifts
are posted.

```sql
SELECT b.state, r.tenant_id, r.batch_id, b.phase, count(*) AS future_gifts,
       max(r.payload->>'gift_date') AS latest_date
  FROM private.import_batches AS b
  JOIN private.import_rows AS r ON r.tenant_id = b.tenant_id AND r.batch_id = b.id
 WHERE (b.state IN ('validating', 'ready') OR (b.state = 'paused' AND b.phase IN ('validate', 'apply')))
   AND r.kind = 'gift'
   AND tenant_guard.import_gift_date_in_future(
         r.tenant_id, (r.payload->>'legal_entity_id')::uuid, (r.payload->>'gift_date')::date)
 GROUP BY 1, 2, 3, 4;
```

For each import it lists:

- `ready`: ask the organization not to import it. They start a new import with the
  same file, which checks every row again and refuses the future gifts. The old
  import does not block the new one, and the purge deletes its rows after 14
  days.
- `paused` in phase `apply`: ask the organization not to resume it yet. It can
  resume once `latest_date` has been reached in the issuer's zone. If a date is
  wrong, finance decides before anybody resumes or stops the import. Gifts it
  already posted stay and are part of the count. **Stop this import** is final:
  it archives the people this import added and nothing else uses, and a new
  import refuses their old IDs and email addresses. Start a new import only
  after this one shows **Stopped**.
- `validating`, or `paused` in phase `validate`: change nothing in the database.
  Tell the organization now that this file must be checked again. Its check can
  still end as `ready`, because the rows already checked keep their result. Run
  the query again until its check has ended. If it is then `ready`, do the same
  as above. If it was rejected or discarded, it is no longer listed and nothing
  of it can be imported.

If the connection is lost, follow `Recovery` in the file's header. A second run
stops at its first check and changes nothing.

`rollback_20270357338000_al2671_import_explanations.sql`, run as role
`postgres`, restores both functions and drops the column and the two new
functions. Explanations are lost; rows, codes, digests and states are not. It
can run while the apps serve requests, and the forward file can be applied
again after it.

### Pausing refund reduction (WP8c part 2: `20261231030000`)

To pause deferred refund reduction, run
`supabase/migrations/rollback_20261231030000_wp8c2_refund_events.sql` as role
`postgres`. It revokes `EXECUTE` from `service_role` on the four refund
functions and keeps all signed evidence, financial entries, reservations and
receipt protections.

To resume, never reapply `20261231030000_wp8c2_refund_events.sql` by itself
once `20270102010000_wp8c2_disputes.sql` has been applied: it would replace
that later file's definitions. Run `scripts/sql/resume-refund-reduction.sql` as
role `postgres` instead: it sets `lock_timeout = '5s'`, restores `EXECUTE` to
`service_role` on the four refund functions in one transaction, and notifies
PostgREST to reload its schema cache.

On a fresh database, replay every forward migration in order instead.

### Gift dates in the issuer's tax time zone (AL-2671 FR-01: `20270257010000` and `20270257020000`)

`20270257010000_al2671_issuer_tax_time_zone.sql` adds
`legal_entities.tax_time_zone`, with no default. `20270257020000_al2671_gift_date_at_payment.sql`
dates each new online gift once, when its payment is recorded: it takes the
provider's payment time and converts it to that zone. The same statement writes
that date into the gift's intake row (`donations.gift_date`), which then never
changes. Posting copies the date and the zone onto the posted gift and its
receipt facts. Posting no longer reads the database session's date. Until
resolution, the intake row can still show the day the gift was started.
That day is not the gift's final date.

After a release that carries them, set the tax time zone of every legal entity.
Use Mission Control, **Settings → Payments**, field **Tax time zone**, with an
audit reason. It needs `payments.manage_account` and fresh staff proof.
Verify the issuer's zone before saving. Saving immediately dates waiting
gifts with known payment times. Changing the zone later cannot correct them.

Until a legal entity has a zone, its new online gifts are received and their
payments are recorded, but none of them posts. Automatic posting answers
`waiting` and skips them, and staff approval is refused with
`staged_gift_issuer_tax_time_zone_missing`. The gift's page says that the legal
entity has no tax time zone. Once the zone is set, each waiting gift is dated
from its own payment time and its intake row takes the same date. Eligible
gifts can then post at the next run. Adopted gifts still need finance approval.
A later change of zone leaves dated gifts as they are.

For each undated, unposted line-based gift, the migration recovers a missing
payment time (`paid_at`) from the gift's own stored provider evidence when
available. If the issuer already has a zone, the migration dates the gift and
its intake together. Otherwise they wait for staff to set the zone.

A tenant provisioned with the 7-argument `public.provision_tenant` gets its
first legal entity's zone from the last argument. The 6-argument form leaves it
unset, so set it in Payments. [Platform operators](platform-operators.md#provision-an-organization)
says how an operator runs the command.

After release, check for missing issuer zones and undated gifts. Once every
zone is set the first query should return no rows. Check each row from the
second query for missing payment evidence.

```sql
SELECT le.tenant_id, le.id, le.legal_name
  FROM public.legal_entities AS le
 WHERE le.tax_time_zone IS NULL;

SELECT g.tenant_id, g.id, g.paid_at
  FROM public.staged_gifts AS g
 WHERE g.intake_format = 'line_based'
   AND g.gift_date IS NULL
   AND g.status NOT IN ('posted', 'refunded', 'voided', 'failed');
```

A row of the second query whose `paid_at` is empty lacks payment time in its
accepted evidence. It answers `staged_gift_payment_time_unknown` and does not
post. Prefer signed payment evidence when available. Before adopting a
reconciliation snapshot through the API, have an authorized database operator
check the selected case. The parked-work screen does not show its payment time.
In psql, set `tenant_id` and `case_id` to the two UUIDs for this decision.

```sql
SELECT c.kind, c.provider_object ->> 'paid_at' AS paid_at_epoch_seconds
  FROM public.payment_event_cases AS c
 WHERE c.tenant_id = :'tenant_id'::uuid AND c.id = :'case_id'::uuid
   AND c.provenance = 'reconciliation' AND c.event_id IS NULL
   AND c.resolved_at IS NULL;
```

If this returns no row, recheck the organization and case before proceeding.
An empty time means the gift will wait. Another comparison for the same
PaymentIntent cannot supply a missing time. If an adopted case lacks the time,
keep the gift on hold for finance review. Repeating the decision or changing
the issuer's zone cannot add evidence.

Both files set `lock_timeout` to `5s`. They add nullable columns with no default
and create triggers on `public.legal_entities`, `public.staged_gifts`,
`public.parked_provider_resolutions` and `public.donations`. Check the size
of `public.staged_gifts` before release.
The pre-launch lock review assumes a small or empty table. Installing the
triggers blocks writers on those tables until the scan and updates
above commit. The timeout bounds lock acquisition only. The second migration
requests the staging lock without waiting so a concurrent refund can finish
updating the intake. If either file rolls back with a lock conflict or
timeout (`55P03`) or deadlock (`40P01`), check which files
committed and retry the release once the competing work has finished.

**Database rollback requires a maintenance window.** Prefer a forward repair
if the application has already accepted gifts. Before running either rollback,
stop gift intake, payment and reconciliation workers, scheduled and staff
posting, corrections, and receipt issuance and reissues. Drain in-flight work
and keep these writers stopped through recovery. If you cannot keep them
stopped, leave the database guards installed.

The first rollback restores the earlier posting rules. An undated gift can
then post with its intake date, and posting or reissuing a receipt can omit
the issuer zone even for a dated gift. Such writes cannot be fixed by
restoring the triggers later.

With writers stopped, roll back `20270357366406` first if it is installed.
Then run `rollback_20270257020000_al2671_gift_date_at_payment.sql` followed by
`rollback_20270257010000_al2671_issuer_tax_time_zone.sql` as role `postgres`. The added columns and every value already resolved stay,
including each `paid_at` the migration recorded and each intake row's date it
wrote, so the forward files cannot be applied again as they stand.
Resume writes only after a compatible forward repair has restored the guards.
In a disposable rehearsal, verify that an undated gift still waits and that
posting and reissuing a dated gift preserve both its date and issuer zone.

### A signed payment success after adoption (AL-2671 FR-121)

After `20270357366406_al2671_adopted_gift_late_success.sql`, an adopted gift
without a payment time can take it from its own later signed
`payment_intent.succeeded`. When the reducer accepts the matching success, it
records the event and its creation time on the gift. The gift gets its date
once the issuer has a tax time zone. Look for one
`adopted_gift_payment_time_recorded` entry in `audit_logs`. All holds keep
their existing state. Finance must still approve posting.

An open contradiction blocks the date even if the case still names the
original intake. Match the organization, connected account, mode and
PaymentIntent across both intakes. When finance closes the last contradiction
about that payment, the same decision applies the stored success.
The audit entry then names the person who closed the case. A gift
that a refund or a lost dispute already closed also takes its date. It stays
closed, and it has the date if the refund fails or the dispute is won.

`tenant_guard.resolve_parked_provider_work` requires `READ COMMITTED` and
refuses any other transaction isolation level with SQLSTATE `25001`
(`read_committed_required`). Every product path uses the default
`READ COMMITTED`.

The migration does not apply a success processed before it. Redelivery returns
`no_change`. A new time zone, a repeated decision, a failed refund or a won
dispute does not apply it either. One action does: finance closes a payment
contradiction about that payment after the migration. That is a new decision
that dismisses the evidence against the stored success, so the age of the
success does not matter. If the payment has no open contradiction, there is no
command. Keep those gifts for finance review.

This read-only query identifies stored successes to check. If
`open_contradictions` is above zero, the date waits for finance to close those
cases.

```sql
SELECT g.tenant_id, g.id AS staged_gift_id, g.status, o.event_id,
       (SELECT count(*)
          FROM public.payment_event_cases AS c
         WHERE c.tenant_id = g.tenant_id
           AND c.payment_object_id = g.stripe_payment_intent_id
           AND c.kind = 'payment_contradiction'
           AND c.resolved_at IS NULL
           AND (o.provider_account_ref, o.livemode) = (
             SELECT disputed.provider_account_id, disputed.livemode
               FROM public.stripe_connect_events AS disputed
              WHERE disputed.tenant_id = c.tenant_id AND disputed.id = c.event_id
           )) AS open_contradictions
  FROM public.staged_gifts AS g
  JOIN public.payment_observations AS o
    ON o.tenant_id = g.tenant_id AND o.donation_id = g.donation_id
   AND o.payment_object_id = g.stripe_payment_intent_id
   AND o.effect_kind = 'succeeded'
 WHERE g.intake_format = 'line_based'
   AND g.status IN ('needs_review', 'refunded', 'voided')
   AND g.stripe_event_id IS NULL AND g.paid_at IS NULL AND g.gift_date IS NULL;
```

The paired `rollback_20270357366406_al2671_adopted_gift_late_success.sql`
restores the earlier reducer and the earlier staff decision command. It
preserves recorded dates and audit entries. After a reinstall, a success
processed during the rollback counts as one from before the migration.

### How each gift's date was decided (AL-573: `20270271020000`)

`20270271020000_al573_gift_dating_facts.sql` adds
`public.contribution_dating_facts` and an insert trigger on
`public.posted_gifts`. From then on a gift that Asym took in itself gets one
row, in its own transaction, with the basis of its date, the evidence, the rule
set, the time zone and the tax year.

Two things that look like a fault are not:

- **An imported gift** (`posted_gifts.recorded_outside_asym`) gets a row with
  the basis `source_recorded`, whatever its issuer's country. Its rule set, time
  zone, settlement time and method are empty on purpose: the date is the old
  system's own.
- **No row at all.** Gifts posted before this file have none. Neither has a gift
  without a recorded payment time, a gift posted while its time zone was not
  resolved, or a gift for an issuer outside the U.S., which has no dating rules
  yet. No such issuer can be created today, and the posting guard above refuses
  the other two while it is in place.

Read a gift without a row as follows:

- posted, no row: the basis was **not recorded**. The gift's date stands.
- not posted, `staged_gifts.gift_date` empty: the gift is **blocked**, for the
  reasons in the section above.

Expect no rows. In the Release migration log, find the line
`Applying migration 20270271020000` and take the UTC timestamp of the line
after it: the job starts the next file, or ends the push, only once this one
has committed. A gift posted before that moment can have no row and is not a
fault. In psql, set `release_time` to that timestamp. In another SQL client,
replace `:'release_time'` with it in single quotes. Refer any returned gifts
to finance for review.

```sql
SELECT p.tenant_id, p.id
  FROM public.posted_gifts AS p
  LEFT JOIN public.contribution_dating_facts AS f
    ON f.tenant_id = p.tenant_id AND f.posted_gift_id = p.id
 WHERE p.created_at > :'release_time'::timestamptz
   AND (p.gift_date_time_zone IS NOT NULL OR p.recorded_outside_asym)
   AND f.id IS NULL;
```

Rollback: `rollback_20270271020000_al573_gift_dating_facts.sql` stops the
recording. Posting goes on as before, the table and its rows stay, and gifts
posted meanwhile read as not recorded.

### Posted gift change history (AL-2671 R30c: `20270329010000`)

`20270329010000_al2671_r30c_gift_change_history.sql` returns a posted gift's
change history through `read_contribution_change_approvals` and aligns the
column privileges of `public.posted_gift_entries` with
`posted_gift_successors`. It adds two functions in `private`, replaces the
reader in place with four more keys in its answer, and lets `authenticated`
select the entries by column. It reads and writes no table row and sets
`lock_timeout` to `5s`.

The apps and the database can ship in either order. The running release ignores
the new keys, and no app, view or caller-rights function selects the three
columns that leave the grant (`entry_reason`, `actor_user_id`,
`actor_assignment_id`). The new app shows no change history until the database
answers with one.

If the connection is lost, run the query under `Recovery` in the file's header.
`false` means nothing was applied; `true` means it committed. Running the file
again is safe either way.

`rollback_20270329010000_al2671_r30c_gift_change_history.sql`, run as role
`postgres`, restores the earlier reader and grants and drops the two functions.
It can run while the apps serve requests, and the forward file can be applied
again after it.

### Turns for due gifts and receipt files (AL-2671 FR-33: `20270315010000`)

`20270315010000_al2671_fair_posting_and_receipt_queues.sql` makes automatic
posting and receipt file rendering take one item from each organization before
a second one from any, counted over the whole run however many pages it reads.
An item the run tried and could not finish counts as a turn too. The release
that carries it also works each queue until nothing is due or the run's 180
seconds for that queue are used, in place of 25 gifts and ten files a run. It
adds and replaces functions only, so it needs no backfill and takes no table
lock. The release before it keeps working on the migrated database.

Each run's result gives `due`, how many items the run left due, and
`oldestDueSeconds`, the age of the oldest of them. The money schedule reports
them on its `posting` part, and the receipt file schedule on its result. A
`due` that grows from run to run means the queue receives more than a run can
finish. A posting run that finds nothing to do reports `due` 0 and
`oldestDueSeconds` null. `due` null means the run could not read the queue at
its end, and a part whose status is `failed` has neither figure.

For receipt files, `due` counts only receipts that already have a row in
`public.gift_receipt_files`. A trigger makes that row when the receipt is
issued. For receipts it missed, the first claim of each run makes up to 200
rows, oldest receipt first. While more than 200 are missing, a run can report
`due` 0 and leave some for the next one. After `20270357210000`, a receipt
waiting for Finance to confirm what the donor received has no layout yet.
The release 13 worker claims only layouts 1 and 2. Layouts 3 and 4 wait for
the new worker. This query counts the receipts the claim can still add,
using the layout for each receipt's disclosure. On a database that has not
reached `20270357210000`, write `f.facts_version` in place of `f` in both
calls of `private.receipt_file_template`.

```sql
SELECT count(*)
  FROM public.gift_receipt_facts AS f
 WHERE f.fact_reason <> 'void'
   AND private.receipt_file_template(f) IS NOT NULL
   AND NOT EXISTS (
         SELECT 1 FROM public.gift_receipt_files AS r
          WHERE r.tenant_id = f.tenant_id AND r.facts_id = f.id
            AND (r.status = 'ready'
                 OR r.template_version = private.receipt_file_template(f))
       )
   AND NOT EXISTS (
         SELECT 1 FROM public.gift_receipt_facts AS n
          WHERE n.tenant_id = f.tenant_id
            AND n.posted_gift_id = f.posted_gift_id
            AND n.facts_version > f.facts_version
       );
```

To go back, first return the application to a release that does not call
`public.auto_post_due_work` or the three-argument
`public.gift_receipt_file_claim`. Then run
`rollback_20270315010000_al2671_fair_posting_and_receipt_queues.sql` as role
`postgres`. Run it before `rollback_20270257020000_al2671_gift_date_at_payment.sql`,
which also replaces `public.money_due_work`. A later repair that replaces that
function must keep its `auto_post` rows coming from
`public.auto_post_due_work`, or automatic posting goes back to taking the
platform's oldest gifts first.

### Turns for outgoing receipt mail (AL-2671 FR-33: `20270357366500`)

`20270357366500_al2671_fair_mail_turns.sql` makes each run of the mail schedule
take one due receipt mail from each organization before a second one from any,
oldest first within an organization. It replaces four functions only, so it
needs no backfill and takes no table lock. The release before it keeps working
on the migrated database.

A run starts every 30 minutes and sends one mail at a time. It starts no mail
after 120 seconds. One mail can take about 130 seconds when the provider never
answers, so a run still ends inside the 300 seconds that Vercel gives a function.
Only a provider that answers very slowly and also asks for 30 seconds of waiting
after each try can take longer, up to 210 seconds for one mail. If Vercel cuts a
run off, a later run takes up the unfinished mail with the same key, so the donor
gets it once.

There are four kinds of due mail: requests from staff, unfinished mails, receipts
issued again and new receipts. The run takes them in turn, one of each. The turns
between organizations hold inside each kind. It asks the database for up to 100
mails of each kind, and asks again when a list was full. A list of requests holds
at most 25 (`20270357366571_al2671_short_receipt_request_list.sql`), because being
listed already counts as one of a request's three tries. Each expired request
uses one turn too. The sweep counts these in `expired_receipt_requests` so the
worker can ask again after a full page even if every request on it expired.
The new sweep gets that count from a separate private function. A sweep that
started before the migration still gets an array from the original function.

Each organization sends with its own Resend key. After 5 mails in a row that the
provider did not accept, the run leaves that organization's other mails and goes
on with the rest. After 25 mails in a row that failed for any organization, the
run ends. So a broken key or an outage doesn't use up a whole backlog: a mail that
the provider refused is not sent again by itself.

If an entire page is paused or already tried and no request expired, the run
stops. Another read can return the same mail or use more tries for requests
the run cannot send. Mail beyond that page waits for the next run.

The result of the run in Inngest says how many mails were sent (`sent`), and how
many were listed and not reached (`left`). A later run takes those up. A request
waits at least 30 minutes for that, and a receipt issued again goes behind the
others of its organization.

An unexpected preparation error counts as a failure even when the database
can defer that receipt. If a later sweep fails, the error reports how many
mails were tried, sent and left on earlier pages. It cannot say how many
requests the failed sweep listed before the worker lost its answer.

A request that was listed and not reached has used one of its three tries, also
when the run left it because of a broken key. After the third, about three and a
half hours after the first, the gift says "the request expired before sending" and
staff can ask again. Nothing was sent for it.

`rollback_20270357366500_al2671_fair_mail_turns.sql`, run as role `postgres`,
restores the four functions at any time. If
`20270357366571_al2671_short_receipt_request_list.sql` is applied too, take back
the application first, then run its own rollback, then this one. A later repair
that replaces `public.mail_delivery_sweep` or one of its three lists must keep the
turns, or one organization's bulk holds back everyone's mail again.

### When check-in cleanup is inconclusive (AL-2141)

Pair `check-in-cleanup` with `public.delete_expired_check_in_drafts()` from
`20270357366716`. Retire the job before removing that function. Each deletion
is final. Checking a returned count cannot undo an unbounded deletion.

At 04:30 UTC the job runs once across all organizations, even when new writing
is off. Each call deletes up to 100 expired rows in total. It takes drafts and
empty revisions first, then uses the remaining places for superseded operation
IDs, including those of active writers. Each queue takes the oldest unlocked
rows first, using their own deadlines. A count below 100 ends the run. Even a
zero can leave locked rows for the next run. Expired text is already unreadable.

After ten full calls the run reports `deleted: 1000` and
`inconclusive: "page_limit_reached"` and logs a warning. More rows may remain.
Check both queues after the next run. A sustained backlog of drafts can leave
no room for receipts. Escalate repeated warnings or overdue rows to the
service owner for a capacity review. An invalid count, refusal or lost reply
fails the run without automatic retries. Only confirmed deletions count, even
if a call committed before its reply was lost. Check the job and database
versions before retrying. Each run starts with the remaining expired rows.
Keep writing and identities out of diagnostics.

This job leaves writing disabled. Before applying the separate
[90-day policy](../security/function-execute-grants/al-2141-private-check-in.md#how-long-a-check-in-is-kept),
verify a successful scheduled run and measure capacity for both queues at the
expected autosave volume. Prove that restore preserves original deadlines,
later clears, expiry and revoked access. Keep restored reads and jobs closed
until reconciliation succeeds. Removing the period alone still permits
authorized reads and clears of unexpired text.

### When a Giving contract check fails (AL-695)

`giving-contract-check` tells accounting, for each Legal Entity, that Giving's
posted gifts can be used. It runs at minute 17 of every hour. An entity with a
sound record is looked at once a night, between 01:00 and 05:00 of its own time
zone, or of UTC where it has none. One run takes at most 500 entities, about
2,000 of one time zone in a night. `due` of 500 or `left` above 0 means that
some wait for a later night. `busy` means that a release held the lock, and the
check tries again the next time the entity is due. A run fails when it found a
fault or could not check an entity. Only the runs of every other hour may show as failed in
Inngest, because Inngest can pause a function that fails 20 times in a row. In
the other hour the run completes with the same reason in `failed`.

Every failed run sends Sentry one message, `Giving contract check failed`, with
counts and rule names. Where `SENTRY_DSN` is not set for the admin project,
nothing is sent. Then only the log line `[giving-contract-check] run_failed` and
Inngest show it. The log has counts, rule names and codes. The result of a
completed run in Inngest also names the Legal Entities in `faults` and `errors`.
None of them names a gift, a person or an amount.

- `faults` with `rule:<table>.<name>`: that rule is missing, not validated,
  switched off, or no longer the rule the check knows. This holds for every
  organization. It can be a required column, a foreign key, a `CHECK`, a unique
  constraint or index, a trigger, or the policy `tenant_guard_isolation` through
  which the check reads the table. Find the migration or the manual change and
  put the rule back in a new migration. If rows were written by hand or by a
  migration while a trigger was missing, look at them before you put it back;
  the check doesn't compare them with the intake.
- `faults` with `rule:private.<function>`: the text of a function behind one of
  these triggers changed.
- `faults` with `rows:<what>`: posted rows of that entity break the rule. No
  gift of the entity can be released until a migration repairs them.
- `errors` with `environment_not_marked`: the database has no environment
  marker. Nothing is recorded until it has one.
- `errors` with `no_answer`: the call was cut off after ten seconds, or the
  database could not be reached.
- `errors` with `answer_unknown` or `api_refused`: the answer was not one the
  job knows, or the API refused the call. The application and the database are
  probably not of the same release.
- `errors` with another code: PostgreSQL's code for that call. `57014` is a
  check that ran out of time.
- `failed` with `due_unavailable`: the run could not read which entities are
  due, and nothing was checked. `dueError` has the code. `22023` means that a
  Legal Entity has a `tax_time_zone` that PostgreSQL doesn't know. Correct it.
- `failed` with `run_stopped`: the run could not start.

A migration that changes on purpose a rule or one of the six functions the check
knows must also replace `tenant_guard.check_posted_gifts_contract`. It grants
`EXECUTE` to `tenant_guard` before that and revokes it after. Otherwise the
releases of every entity stop within a day. The tests that expect "ready" in
`giving-declares-posted-gifts.realstack.acceptance.test.ts` are red until it does.

Nobody has to press anything after the repair: an entity with a fault is
checked again every hour and is ready after the first check that passes. This
read-only query shows the newest record of each entity:

```sql
SELECT DISTINCT ON (h.tenant_id, h.legal_entity_id)
       h.tenant_id, h.legal_entity_id, h.environment, h.is_enabled,
       h.change_reason, h.proved_at, h.valid_until
  FROM private.accounting_source_readiness_changes AS h
 WHERE h.source_family = 'posted_contributions'
 ORDER BY h.tenant_id, h.legal_entity_id, h.revision DESC;
```

A run that never starts sends nothing. Inngest shows when the schedule last ran.
This read-only query names every active entity that the check has not reached.
It answers with no row while the schedule works:

```sql
SELECT e.tenant_id, e.id AS legal_entity_id, h.proved_at, h.valid_until
  FROM public.legal_entities AS e
  JOIN public.tenants AS t
    ON t.id = e.tenant_id
  LEFT JOIN LATERAL (
    SELECT c.is_enabled, c.proved_at, c.valid_until
      FROM private.accounting_source_readiness_changes AS c
     WHERE c.tenant_id = e.tenant_id
       AND c.legal_entity_id = e.id
       AND c.source_family = 'posted_contributions'
     ORDER BY c.revision DESC
     LIMIT 1
  ) AS h ON true
 WHERE t.status = 'active'
   AND (h.proved_at IS NULL
        OR (h.is_enabled AND h.proved_at < pg_catalog.now() - INTERVAL '9 days'));
```

Nine days, because a sound check writes nothing for seven days and then renews in
the next night. An entity made in the last hours can still be in the list. If the
schedule stops, entities stay ready until 35 days after their last check.

### When a money schedule run fails (AL-2671 FR-117)

A `money-schedule` run in Inngest fails when its work could not be done, and
its error says why. Only the ticks of every other half hour may fail, because
Inngest can pause a function that fails 20 times in a row. In the other half
hour the run completes and its output carries the same reason in `failed`,
with the counts of each part in `parts`. So during an outage about half the
runs show as failed. Every bad tick also logs `[money-schedule] run_failed`.

Accounts stay due and are compared once the cause is gone. Payment requests and
events are tried again too, but not without end. A gift or refund request that
Stripe refuses for our key is closed as `dead_letter` after its fifth attempt,
about two hours into the outage, and an event after its eighth. Those are not
taken up again. Each opens a high-urgency task in Mission Control
(`provider_request_dead_letter` or `provider_event_dead_letter`). Once the cause
is gone, look for those tasks before you close the incident. A missing key does
not use up the attempts of a request, or of an event that needs a read from
Stripe.

Requests for monthly gifts are counted apart. Under a refused key they end as
`parked` or `dead_letter`, a new gift after five attempts and any other request
after eight. Each opens a high-urgency task (`recurring_request_unconfirmed`) with
an item in Needs Attention. Two kinds open none: any request except a stop on a
disconnected account, which has its own task, and a request that no longer
matters, for example because the gift has ended. The task closes when the request
is sent again, confirmed or replaced by a newer one, when the gift ends, or when
the invoice it is about is settled. Staff can also close it on the Tasks page with
what they found at Stripe. That changes neither the request nor the gift, so the
list below still shows the request. If the request is sent again after that and
ends unconfirmed again, in whatever way, the task opens again. After an outage,
list every one that has not been sent again. In psql, set `outage_start`
to the timestamp when the outage began, including its offset. In another
SQL client, replace `:'outage_start'` with that timestamp in single quotes.

```sql
SELECT o.tenant_id, o.group_id, o.request_kind, o.status, o.attempts, o.parked_at
  FROM public.recurring_provider_ops AS o
 WHERE o.status IN ('parked', 'dead_letter')
   AND o.parked_at >= :'outage_start'::timestamptz
 ORDER BY o.parked_at;
```

A `cancel_subscription` in that list is a stop that Stripe has not confirmed, so
the donor may still be charged.

| The reason starts with                                                                   | What it means                                                                                                                                                      | What to do                                                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `provider_credentials_refused no_usable_key`                                             | `STRIPE_SECRET_KEY` is missing from the admin app, or is not a test-mode key                                                                                       | Set the platform account's test-mode key and deploy the admin app                                                                                                                                          |
| `provider_credentials_refused`, a read, `operation` or `recurring_operation`, then `401` | Stripe does not accept the key: it was revoked, rolled or expired. `operation` is a gift or refund request, `recurring_operation` a monthly gift request           | Create a new key in Stripe, set it and deploy the admin app                                                                                                                                                |
| `provider_credentials_refused`, a read, then `403`                                       | Stripe accepts the key but refuses this read: `account_read`, `payment_list`, `refund_list`, `dispute_list`, `ended_payment_read`, `invoice_read` or `refund_read` | Give the key that read permission in Stripe. An account that withdrew its access is a drift task instead, not this reason                                                                                  |
| `part_failed <part> money_due_work_failed <code>`                                        | The database refused the read that lists the due work. `<code>` is its error code                                                                                  | Look up the code in the database's log for that time. `42501` or `PGRST202` after a release means the application and the migrations do not match                                                          |
| `part_failed <part> deadline_passed <function>`                                          | That database function did not answer within five seconds                                                                                                          | Check the database's load and locks                                                                                                                                                                        |
| `part_failed posting auto_post_due_work_failed <code>`                                   | The next page of gifts due for automatic posting could not be read. The gifts of the pages before it were handled                                                  | As for `money_due_work_failed`. The other gifts stay due                                                                                                                                                   |
| `part_failed worker recurring_due_work_failed`                                           | The due work of monthly gifts could not be read                                                                                                                    | As for `money_due_work_failed`                                                                                                                                                                             |
| `every_account_failed <count> <code>`                                                    | Two or more accounts were tried and none was reconciled. `<code>` is the last error                                                                                | `account_read_failed 500` or `no_answer` points to Stripe or the network, so check Stripe's status page. `reconcile_unrecognized_answer` points to a release whose application and migrations do not match |
| `comparison_refused` or `comparison_unrecorded`                                          | The database refused a page of payments, or could not record it                                                                                                    | Read the rest of the reason. Decision 68 in the [money schedule's record](../../tests/docs/adr/0009-wp8a-provider-operation-record.md) explains the refusals                                               |
| `run_stopped <error name>`                                                               | The run stopped before its parts reported. Only a tick that may not fail shows this text                                                                           | Open the failed run of the half hour before or after it for the error                                                                                                                                      |

A reason ends in `unknown` when the error is not one the schedule names. Its
text is held back because it can quote part of a key. Look at `parts` in the
output of the completed run before or after it.

Settings > Payments shows when each connected account's payments were last
compared with Stripe, and warns after three days without a comparison. The time
comes from `public.payment_provider_accounts.payments_compared_at`, which moves
only when a comparison has read the account's payments to the end.
`reconciled_at` moves whenever an account has had its turn, even when Stripe
could not be read, so do not use it to judge whether payments were compared.

### When a settlement schedule run fails (AL-1080)

`settlement-schedule` reads the balance movements and payouts of connected
test-mode accounts at minute 43 of every hour while
`SETTLEMENT_EVIDENCE_ENABLED` is `true`. It fails only in the ticks of every
other hour, so that Inngest doesn't pause it, and logs
`[settlement-schedule] run_failed` in both. The error reads
`settlement_evidence_failed` and names each reason once. One account's failure
does not stop the others. What was kept stays kept, and the next run goes on
from the last page the database holds.

| Reason            | What happened                                                                                         | What to do                                                                                    |
| ----------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `key_refused`     | Stripe answered 401 to the platform's key. The run stopped, as all share it                           | Check the test key of the `admin` project                                                     |
| `access_refused`  | Stripe answered 403 for an account that still has its connection. A second such account stops the run | One account: look at its permissions at Stripe. Two or more: check the permissions of the key |
| `rate_limited`    | Stripe answered 429                                                                                   | Nothing if the next run passes                                                                |
| `no_answer`       | Stripe did not answer in ten seconds                                                                  | Nothing if the next run passes                                                                |
| `read_failed`     | Stripe answered with another error                                                                    | Look at the Stripe status page and the account                                                |
| `malformed`       | An object from Stripe lacks a fact Core needs, or has it in another form                              | Compare the API version in `packages/api/src/stripe/api-version.ts` with Stripe's changes     |
| `page_refused`    | The database refused a page: another order, window, account or live mode                              | Nothing was written. Report it with the account; do not change the checkpoint by hand         |
| `arithmetic`      | A movement's amount less its fee is not its net. Its page was not kept                                | Read `last_failure_object_id` in `private.settlement_accounts` and look it up at Stripe       |
| `database_failed` | A command could not be reached or gave an answer the job does not know                                | Look at the database first                                                                    |

One payout that can't be read doesn't keep the rest. Core goes past it and names
it in `unread_payouts` of `private.settlement_accounts`, with the reason, and
asks for it once in every pass. The run counts as failed until it can be read,
and `payouts_complete_until` stays where it is. A balance movement that can't be
read is different: the balance stops before its page, because `complete_until`
promises that nothing is missing. `last_failure_object_id` names the object.
While the balance of an account is stopped, its payouts wait too. If Stripe
refuses the cursor of the balance itself, the account stays on that page. The
way out is a change of the code. Never edit the checkpoint.

Going past a payout on the list needs its ID and its time of creation. If one of
them is missing or has another form, Core can't tell where the list goes on, so
the whole page fails as `malformed` without an object. Each pass then stops at
that page. The balance is still read, but no payout after that page is kept, and
none is asked for by its ID. Look at the payouts of the account at Stripe for
those dates and compare the API version. Here too the way out is a change of the
code.

`unread_payouts` also names a payout that Core kept, or named as unread before,
and that Stripe no longer knows, with the class `missing`. That is no failure of
the run. Core asks again after an
hour, two, four and so on up to 30 days, or sooner when an event names it.

After the payouts, a pass reads what each one is made of (AL-1081), at most 50
lists, the newest payouts first. Stripe lists the movements only of an automatic,
standard payout whose `reconciliation_status` is `completed`. A list that can't be
read ends alone: the pass goes on, the run counts as failed, and
`private.settlement_member_lists` names the payout, the reason in `class`,
since when there has been no answer, also if the reason changed meanwhile, and
when Core asks again (after an hour, two, four and so on up to a day). Three
answers belong to the account and not to one list: `rate_limited`, `key_refused`
and `access_refused`. They end the pass with its other lists, and the table does
not name them. Look at the failure of the account instead. `arithmetic` means that a movement of that page doesn't add up,
and nothing of the page was kept. `changed` means that a movement came twice, so
the list changed while it was read; Core asks again in the same rhythm and the run
does not fail for it. A list that was read to its end is kept in
`private.settlement_snapshots` even when it doesn't explain the payout. Then
`problems` says why, finance staff see the difference, and Core asks again in the
same rhythm. `in_another_payout` means that Stripe listed the same movement for two
payouts: neither is proved until one of the lists changes. Never edit a snapshot: every role is refused.

For Native books, from `20270357366921`, [Stripe’s advance and its repayment](https://docs.stripe.com/payouts/instant-payouts-with-advance-funding)
can both name the instant payout. Neither means the payout came back. When an
automatic payout goes by balance, compare it with the amount available at the
time of the debit. For example, if an instant payout took $90 against $96.80
due later, $6.80 is still unavailable. With $200 more available, a payout of
$200 clears and one of $200.01 waits. The released payout records the $6.80
as `unavailable` in cents. A list of new gifts alone still goes by its own
movements.

From `20270357366922`, an overdue payout can still be on its way when the
books open. Check the bank statement against the expected day and the date in
the books. If the provider's records leave the arrival unclear, ask support
to compare the statement with the opening balances. When the first report
says the payout failed, it cannot prove whether the bank received it first.

The first hourly pass starts keeping a time for each pending or in-transit
payout in `private.settlement_accounts.open_payout_reads`. Each saved page
counts even if the pass stops or another payout fails. The time on the last
successful request moves to `private.processor_payouts.open_read_until` when
the payout becomes paid. No account-wide timestamp fills in a missing read.
For standard payouts the expected bank day applies unless the first paid report
precedes both the start of that day in UTC and the local opening. Instant
payouts use the local opening time.

Undo 922, then 921, then 909 if you also undo the year close. Once a payout
needs the new evidence or a release has used the new rule, repair forward.

From `20270357366724`, a verified balance pass or a separate retrieval of the named
balance transaction can prove a payout's debit. The payout list may repeat
it, even on another page. `debit_missing` means
there is no independent balance observation for that transaction.
`debit_differs` means the latest one disagrees on the net, currency, payout
identity or kind of movement. Compare the balance transaction and its source
with the payout on the same Stripe account and in the same mode.

An interrupted list can leave a newer debit than the last snapshot.
Before using it, Core must see the same revision in a complete pass with
distinct transaction IDs or retrieve the debit separately. The same check
applies when a corrected payout could resolve an earlier debit mismatch.
An unanswered mandatory request records `read_failed` and withholds the
breakdown. An unchanged mismatch stays visible.

`private.settlement_debit_reads` preserves the request ID when available,
the response digest and the two revisions even when the debit amount stays
the same. Match the account, payout and `list_started_at` to a snapshot
to check which attempt supplied it. A response alone does not prove a
complete list. Retry the read without editing the evidence.

`listed_for` identifies the payout whose list supplied a revision. Each
list can correct its own report of a shared movement. If a complete list
drops a movement, its former report can no longer assign that movement to
a gift. A confirmed payout
transfer listed as a fee on another payout is evidence of a discrepancy.
Core keeps the observation and excludes the transfer from the other payout's
member counts, fees and net. Interrupted passes take up the least recently
attempted lists first, including those never attempted. The first page
counts as an attempt when requested, even if Stripe rate limits the account
before replying with any movements.

Earlier rows in `private.settlement_components` have `from_balance` null.
Core leaves them intact and shows snapshots that relied on them for the debit
as `not_read` until it reads the list again. The regular balance overlap covers
three days. For an older missing or disputed debit, the worker can ask
for the named transaction when it starts the list. A fresh payout list
alone cannot repair it. Never infer the
source from a request ID, a timestamp or a matching amount.

An account whose access is lost or whose binding is disconnected is no failure
of the run. Its reading stops with the next page. A page that was read before the
disconnection and is being saved at that moment is still kept. `complete_until` in
`private.settlement_accounts` says up to when its balance is known.

### Fill existing party kinds

Apply the five AL-570 migrations in order. The fill needs the first three
(`al570_party_kind`, `al570_party_kind_index` and
`al570_households_and_organizations`). The last two
(`al570_household_commands` and `al570_organization_commands`) add the
staff commands. Run the fill as the database owner before staff classify
records. The release job does not run it.

Gifts, new donors and new ministry workers work without the fill. Adding a
worker whose kind is **not known** to a household or as an organization
contact records them as a person. If creation-time donor evidence (the
matching sealed import row for an imported donor, or an unexcluded stored
donor type for a non-imported donor) says church, foundation or organization,
the command returns `not_a_person`; a later edit to `donors.type` alone does
not. Staff must record the worker as a person first. Older organizations have
no profile until their kind is documented.

Use [the job connection](#connecting-as-the-job-does) on the session pooler
(port 5432). Set `BACKFILL_DATABASE_URL` and `BACKFILL_SUPABASE_PROJECT_REF`
as for the donor giving backfill below. Keep the password in `PGPASSWORD`.

```sh
node scripts/db/fill-party-kinds.mjs --lock-timeout 2000
```

By default the job commits one record per transaction in party ID order
across tenants.
On a busy test machine this took about 60 ms per record, or ten minutes for
10,000 records, while batches of 200 took five seconds for the same 10,000.
Use a larger `--batch-size` only during a quiet hour to reduce contention
with settlements. The lock timeout is in milliseconds. After repeated lock
or transaction failures the job reports the SQLSTATE and last committed ID.

`through` is the last ID in the batch. `read` counts parties whose kind is
not known, `filled` counts new decisions and `skipped` counts untouched
imports still eligible for reversal. `refused` counts records that an existing
check refuses. The remainder lack
[a documented fact](../security/party-spine.md#which-facts-count).
The last line gives totals. If a record was refused, the job finishes the
other records and exits with code 1. With the default batch size, `through`
on each `refused=1` line identifies the record to repair.

Run the same command again after a repair, an interruption or when skipped
imports have been used or undone. If `create_person` ran between the last
pass and the household commands migration, run the fill again for those
people. After that migration, `create_person` records the kind immediately.
Each run revisits records without a kind and leaves documented kinds alone.
Stop the fill before rollback.
Repair forward if staff recorded relationships or kinds, including kinds
the fill recorded from staff creation receipts.

### Donor giving backfill

`20270196010000_al2681_donor_giving_backfill.sql` adds the owner-only check
`private.check_donor_giving_coverage`, but no migration fills
`private.donor_giving`: the ledger triggers keep a donor's row current only
from that donor's next ledger write. Fill it with
`scripts/db/backfill-donor-giving.mjs`, by hand, after the release has
migrated the database and before any reader moves to the table. No reader may
move until the script ends with `coverage: complete` for every organization.
The job does not run it. It covers posted gifts only; reconciling legacy
donations is a separate procedure.

Connect as [Connecting as the job does](#connecting-as-the-job-does) says, on
the session pooler's port `5432`. The script refuses the transaction pooler's
port `6543`. Give the address in `BACKFILL_DATABASE_URL` and the project ref
in `BACKFILL_SUPABASE_PROJECT_REF`, never on the command line; the password
stays in `PGPASSWORD`:

```sh
PROJECT_REF='the project ref'
export BACKFILL_DATABASE_URL="$DB" BACKFILL_SUPABASE_PROJECT_REF="$PROJECT_REF"
node scripts/db/backfill-donor-giving.mjs --all-tenants
```

The figures in this paragraph are measurements from one local run (PostgreSQL
17 on loopback, 23 organizations and 411,000 donors, the largest with
250,000), not a promise. With the gift tables in memory this pass took 35
minutes and wrote 1.3 GB of WAL, and the final check of the largest
organization used 268 seconds (the default `--check-timeout` is 600
seconds). Under a 1 GB memory limit a first attempt, stopped after 8,800 of that
organization's donors, ran at 51 donors a second against 288. At that rate that
organization alone would take about 80 minutes. The `--months` pass below took
37 minutes for that organization under the 1 GB limit, about a minute for each
month of its gifts. Until the `--months` pass is complete for an organization, its home page
and Contributions summary use the older readers; at that size those fail, and
the home page shows no statistics. Until the donor pass is complete, its CRM
people list uses the older readers when it is sorted by lifetime giving or last
gift. In this run the lifetime order timed out on its first call even for an
organization of 7,000 donors. Vacuum `donors` after a bulk change to it: one
vacuum took the home page's donor count from 249,736 blocks read to 1,650.

Each call to the database is started with psql's `--no-password`, so a
missing password fails at once instead of waiting at a prompt, and ends after
`--client-timeout` seconds (900 by default, from 30 to 7200). A call ended
that way stops the run with exit `1`. A batch prints that its outcome is
unknown (it may have committed) and the line to resume from, and the cursor
does not move. A check prints that the organization is not verified and the
line to check it again. The list of organizations prints that nothing was
rebuilt.

Each batch of donors (`--batch-size`, 200 by default) is one committed
transaction that waits at most `--lock-timeout` milliseconds (2000) for a
row lock and holds nothing after it commits. A batch that meets a
serialization failure, a lock timeout or a deadlock (`40001`, `55P03`,
`40P01`) runs again, up to `--max-retries` times (5); any other error stops
the run. To stop, press Ctrl+C: the run stops between batches, prints the
last committed donor and exits non-zero. A batch already running is left to
finish; a stop during the pause before a retry ends the pause at once and
starts no further call. Resume one organization with
`--tenant-id <uuid> --after-donor <uuid>` as printed, or simply run the same
command again: a second pass leaves every figure as it was (it still sets
each row's `updated_at`).

At the end the script calls `private.record_crm_donor_giving` for each
organization under `--check-timeout` milliseconds (600000). That function runs
`private.check_donor_giving_coverage` and then checks the CRM list's own rows
(see below); a row of either table that differs counts as mismatched. The
script prints counts and IDs only, never a name or an amount. A complete organization prints
`complete=true` with `missing=0 extra=0 unready=0 mismatched=0`, the last line
is `coverage: complete` and the script exits `0`. Anything else, including a
check that runs past its timeout ("not verified"), exits non-zero. A stop
during the checks starts no further check, never prints `coverage: complete`
and exits non-zero. It names the organization whose check was running, or the
next one if that check had answered, as not verified. If the last
organization's check had already answered, it names that organization and
says coverage is not reported. Each of these prints the line to check again.
To check again without rebuilding, add `--verify-only`.

`--all-tenants` reads the list of organizations once and checks each one at
its own moment. A currency added to a legal entity after the run began, or an
organization created after the list was read, needs another pass before any
reader moves to the summary table.

Donor creation writes each new donor a ready row at zero in every currency of
its organization's legal entities, so a donor created after a run needs no
second run. A currency added to an organization later gets its rows not by a
trigger: run the script again for that organization. After any Down and a
second apply of the upkeep migration on a real environment, run the backfill
job again before any reader trusts the table. The backfill job is not started
while the upkeep migration is being rolled back or applied again; a run that
overlapped one is run again from the start afterwards. An apply of the upkeep
migration that fails with `40P01` or `55P03` has left nothing behind; it is run
again. If the zero-rows migration (`20270197010000`) is itself rolled back,
donors created before it is applied again have no stored row; the backfill job
is run again after it is applied again.

The CRM people list: `20270276230000_al2671_crm_kept_giving_list.sql` adds
`private.crm_donor_giving`, one row a person with the lifetime given and last
gift the list shows, kept by triggers on `private.donor_giving` and
`public.donors`. The migration lists every organization that already has people
in `private.crm_donor_giving_pending` and fills nothing. After the release that
applies it, run the job once more for every organization **without**
`--verify-only`, even when `private.donor_giving` is already complete: the full
pass rebuilds in committed batches of 200 people so the trigger fills
`private.crm_donor_giving` incrementally without blocking concurrent postings,
and then its check compares every row and takes the organization off the
pending list when both tables agree. Do not use `--verify-only` for the first
fill on a large organization: its check creates and locks every missing row in
one transaction, which can block concurrent gift postings and hit the check
timeout. Until the full run completes, the list shows the same people and
figures but keeps the slower path that reads every posted gift. A later
`--verify-only` check that finds a difference puts the organization back on the
pending list so the list returns to that path at once, but `--verify-only` does
not repair mismatched rows; run a full pass without `--verify-only` to repair
them or after a Down and a second apply of `20270276230000`. A full pass
rewrites the CRM row only for people who have a row in `private.donor_giving`.
A person has none when their organization has no legal entity, and so no
currency. If such a person's CRM row differs, the check still counts it as
mismatched after a full pass, and the organization stays on the slower path,
whose figures are right. To repair it, call
`private.refresh_crm_donor_giving` with the organization and that person's
donor ID, then run the script with `--verify-only`.

After a Down of `20270276230000` the script still rebuilds and checks
`private.donor_giving`. There is no CRM list row to check then, and after the
counts line it says that the CRM list's own rows were not checked.

Monthly giving: `20270211010000_al2681_giving_month_upkeep.sql` adds
`private.giving_month`, monthly giving per organization, currency, month and
shard, kept from the release on by the same ledger triggers, with the
owner-only rebuild `private.rebuild_giving_month` and the bucket law
`private.check_giving_month_coverage`. The migration creates the table empty.
No reader uses an organization's months in `private.giving_month` until the
months backfill has printed its counts line with `complete=true` after the
release: that check runs through `private.record_giving_month_coverage`
(`20270270010000`), which writes the organization's row in
`private.giving_month_coverage` when the bucket law answers complete and
removes it when it does not. Until an organization has that row, the Mission
Control home trend and the Contributions summary read its posted lines as
before (`public.staff_giving_months` answers `ready = false`), so a partial
total is never shown as the total; from then on they read its kept months.
Both screens count the gifts whose designated part is above zero, which
`20270270008000` keeps in each bucket as `designated_gift_count` beside the
gross `gift_count`. It adds that count as null in every bucket it finds, a
null count is filled only by a rebuild of its bucket from the ledger, and the
bucket law counts a bucket whose count is null as not ready. After the release
that applies `20270270008000` and `20270270010000`, run
`node scripts/db/backfill-donor-giving.mjs --months --all-tenants` once, even
where an earlier run printed `coverage: complete`: that earlier run neither
filled the count nor recorded anything, and `--verify-only` alone answers
`complete=false` until every bucket of the organization was rebuilt. Until
this run every existing organization keeps the posted-line reads; organizations
created after `20270270010000` receive their coverage row automatically via the
`tenants_giving_month_coverage` trigger on `public.tenants` and start on the
kept-months path immediately. Run the same full
command again after a Down and second apply of `20270270008000`, which adds
the count as null again; after a Down and second apply of `20270270010000`
alone, which drops only the recorded rows, `--verify-only` is enough. While `private.giving_month`
is missing, after a Down of `20270211010000`, no row counts and both screens
read the posted lines. A ledger write after the release touches only its own
bucket (one currency, one month, one of the 16 shards). A bucket that is missing or not ready is filled
from the whole ledger at that write. A bucket that is ready moves by the
amounts of the write from then on; the upkeep computes it again from the
ledger only for a change it marks inexact. A write therefore does not repair a
wrong figure in a ready bucket: the owner-only rebuild does. The other shards
of that month stay missing until a write touches them or the months backfill
runs.

Run the months backfill by hand, connected as above, any time after the
release that applies `20270211010000`. Run it again after any Down and second
apply of `20270211010000` or `20270187010000`, which leaves the month table
empty, and never while one of them is being rolled back or applied; a run
that overlapped one is run again from the start afterwards:

```sh
node scripts/db/backfill-donor-giving.mjs --months --all-tenants
node scripts/db/backfill-donor-giving.mjs --months --tenant-id <uuid> --after-bucket <currency>:<YYYY-MM-01>:<shard>
```

The first line rebuilds every organization. The second rebuilds one
organization after the bucket it names; without `--after-bucket` it starts at
that organization's first bucket. Each call to `private.rebuild_giving_month`
is one committed transaction that rebuilds up to `--batch-size` buckets (1 to
16, 16 by default) from the ledger, in (currency, month, shard) order, under
the same `--lock-timeout`, `--max-retries`, `--client-timeout` and
no-password rules as the donor run. On a database that keeps meeting
`55P03`, run again with a lower `--batch-size`. The output, line by line:

- `organizations: 2`: how many organizations the run covers.
- `organization <uuid>: batch 3 committed through bucket usd:2026-04-01:9.`:
  the bucket key (currency, first day of the month, shard) that call ended on,
  committed. No donor and no amount is printed.
- `organization <uuid>: batch after usd:2026-04-01:9 met SQLSTATE 55P03; retry 1 of 5.`:
  a lock wait, a serialization failure or a deadlock; the same call runs
  again.
- `organization <uuid>: rebuilt in 12 batches.`: no bucket of that
  organization is left to rebuild.
- `organization <uuid>: complete=true expected=12 stored=12 missing=0 extra=0 unready=0 mismatched=0`:
  the counts of `private.check_giving_month_coverage`, in buckets, as
  `private.record_giving_month_coverage` returns them after recording the
  answer: with `complete=true` the screens read that organization's kept
  months from then on; with `complete=false` they keep reading its posted
  lines.
- `coverage: complete` and exit `0`: every organization of the run is
  complete. `coverage: NOT complete` and exit `1`: at least one is not, and
  its counts line names it.

The line the script prints after a stop (Ctrl+C), an error, or a call that
ran past `--client-timeout` (its outcome is unknown, and the cursor does not
move) resumes one organization: it names the organization and the cursor in
the form `--after-bucket` takes, such as
`--months --tenant-id <uuid> --after-bucket usd:2026-04-01:9`. A stop or an
error before that organization's first committed batch prints the line
without `--after-bucket`. A resumed run prints `coverage: complete` for that
one organization alone, and the organizations after it in an interrupted
`--all-tenants` run were never rebuilt: the gate is met only when
`--months --all-tenants` prints `coverage: complete`, or, once every
organization was rebuilt, `--months --all-tenants --verify-only` does. A
stop, or a call past `--client-timeout`, during the checks prints a
`--verify-only` line to check again. Running the whole command again
rebuilds every bucket again and leaves every figure as it was (it still sets
each bucket's `updated_at`). A stop never prints `coverage: complete`. To
check without rebuilding, add `--verify-only` to either line without
`--after-bucket`.

After any Down and a second apply of `20270211010000` or `20270187010000`,
the month table starts empty again and the months backfill runs again; it
never overlaps a Down or an apply. Roll `20270211010000` back before
`20270187010000`, and apply them again in the order `20270187010000`, then
`20270211010000`: the month upkeep takes the row type of `20270187010000`, so
while the month objects exist the Down of `20270187010000` stops with `2BP01`
("cannot drop type private.donor_giving_change because other objects depend
on it") and changes nothing, and the month Up applied first stops with
`42704` (the type does not exist). Applying `20270187010000` again creates
that row type with `USAGE` for `PUBLIC`, and `20270196010000` takes it away
only when it is applied again. Its Up creates
`private.check_donor_giving_coverage` with `CREATE FUNCTION`, so while that
function exists it stops with `42723` and its `REVOKE` is rolled back with
it. A rollback that reaches `20270187010000` therefore includes
`20270196010000`: its Down runs after the Down of `20270211010000` and before
the Down of `20270187010000` (it grants on the row type, which must still
exist), and it is applied again after `20270187010000`. The month Up waits for ledger writes that are
already open, at most 2 seconds at each lock it takes (the four ledger tables,
then `private.donor_giving`, before it replaces the maintainer) and, on a busy
database, stops with `55P03` and changes nothing; it is run again.

### The database's certificate

Every connection the job opens to a hosted database checks the server's
certificate and its host name against the project's CA (review L6). The
target check refuses a hosted `RELEASE_DATABASE_URL` unless it says
`sslmode=verify-full`, once. `require` checks nothing without a CA file, and
`verify-ca` never checks the host name. A loopback address, which only the
tests use, is not affected.

At the start of each step the job writes `RELEASE_DATABASE_SSL_CA` to a file
in the runner's temporary directory that only the job can read. It adds the
file to the address as `sslrootcert`, and removes it when the step ends,
whether the step passed or failed. A step stops before it connects if a
hosted release has no `RELEASE_DATABASE_SSL_CA`, or if `RELEASE_DATABASE_URL`
names a CA file of its own. It reads the CA first (review M3): the secret
must hold exactly one PEM certificate and nothing else, a CA, valid now. A
stop says what it found (how many certificates, the subject, the dates, the
SHA-256 fingerprint), never the content. The job pins no fingerprint: the
owner compares it with the one in the step that sets the secrets, and a CA
that Supabase rotates, or that expires, is set again without a release of ours
(see [If the CA is rotated or expires](#if-the-ca-is-rotated-or-expires)). A
CA that Supabase replaces before its expiry date still passes that read: the
step starts, and its first connection fails with a certificate verification
error, which leads to the same section. A hosted step
also stops unless its `psql` is version 16 or later, because an older libpq
ignores `PGREQUIREAUTH` without a word. The same floor holds wherever one of
the three builders that start `psql` from an address connects to a hosted
one: the job's own SQL, the CMS runner, and `scripts/lib/psql.mjs`, which the
reset guard uses (review N6). The workflow reuses a suitable runner client
or installs Ubuntu's `postgresql-client` on `ubuntu-latest`.
Each client checks the chain to that CA and the host name:

- The job's own psql and the reset guard's marker read: libpq, with the file
  as `sslrootcert`.
- The Supabase CLI's `db push` and `db reset` (2.121.0): the file as
  `sslrootcert` in `--db-url`. That version runs both commands in its
  TypeScript code on node-postgres, which reads `verify-full` as
  `rejectUnauthorized` with the CA and the host name.
- Payload's migrations as `cms_owner`: the CA as `PAYLOAD_DATABASE_SSL_CA`, as
  in step 3, and the same CA file as `PGSSLROOTCERT` for the runner's psql.

The same PEM is set twice, under two names, because two holders read it.
`RELEASE_DATABASE_SSL_CA` lives in the GitHub release environments, and only
the release job reads it. `PAYLOAD_DATABASE_SSL_CA` lives on the admin app in
Vercel, where Payload's run-time connection as `cms_runtime` reads it. Neither
reads the other's settings: the job holds no application environment, and no
application holds the job's secrets. So the owner sets each once for each
project. In the migrate step the job turns its secret into what the CMS runner
needs: `PAYLOAD_DATABASE_SSL_CA` for Payload, and `PGSSLROOTCERT`, a file
holding the same PEM, for the runner's own psql. The runner refuses a hosted
migration without both, or whose address does not say `sslmode=verify-full`
(review L7). It reads that file with the job's own check of the CA (one
certificate, a CA, valid now), and refuses `PGSSLROOTCERT=system`, which
libpq reads as the machine's whole certificate store; its `psql` builder does
the same for any hosted address (phase 15), and refuses one for which no CA
file is named at all (phase 16). It reads
`PAYLOAD_DATABASE_SSL_CA` with the same check, and refuses it unless it is the
very certificate that file holds: node-postgres trusts every certificate in
it, so a bundle of authorities would otherwise pass (phase 16).

Until review L6 the address said `sslmode=require`. The job's psql and the CLI
then encrypted the connection without checking the certificate; only Payload
checked it.

The pooler's certificate names `*.pooler.supabase.com` and
`*.pooler.supabase.co`, and chains through Supabase Intermediate 2021 CA to
Supabase Root 2021 CA. That is true on both projects' pooler hosts (TLS
handshakes on 18 November 2026). The direct host was not checked: it has an
IPv6 address only.

### If the CA is rotated or expires

The project's CA today is Supabase Root 2021 CA, self-signed, valid from
28 April 2021 to 26 April 2031 (10:56:53 UTC), SHA-256 fingerprint
`80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA`.
On that date every step stops at its start with "RELEASE_DATABASE_SSL_CA's CA
expired on ...", and nothing connects. If Supabase rotates it sooner, the CA
the job holds still reads as valid, so no step stops at its start. The step's
first connection fails instead, with a certificate verification error: `psql`
says `SSL error: certificate verify failed`, and the Supabase CLI and Payload
report a certificate error of their own. That error does not name this
section: any certificate verification error in a hosted step leads here. The
new CA has a new fingerprint, so the recorded one cannot confirm it. Then:

1. Take the new CA from the project's Database settings (SSL configuration),
   signed in to Supabase with your own account. Never take it from a message,
   a link or a file someone sends: this certificate decides which server the
   job trusts.
2. Check it:
   `openssl x509 -noout -subject -issuer -startdate -enddate -fingerprint -sha256 -ext basicConstraints -in <file>`.
   The subject and the issuer name Supabase Inc (a root CA names itself as
   its issuer), `basicConstraints` says `CA:TRUE`, and today lies between its
   two dates. Then check that the project's pooler chains to it, with a TLS
   handshake and no login:
   `openssl s_client -starttls postgres -connect <pooler host>:5432 -servername <pooler host> -CAfile <file> -verify_hostname <pooler host> -verify_return_error </dev/null`
   must print `Verification: OK` in the middle of its output, after the
   certificate chain, and `Verify return code: 0 (ok)` near its end.
3. Set the matching project CA in `RELEASE_DATABASE_SSL_CA` in each configured release environment and in `PAYLOAD_DATABASE_SSL_CA` on admin wherever it reads that project. Refresh non-production deployments where the CA changed. For a settings-only production change there is no commit or push. Dispatch **Release** anew with operation `release` and `apps: all`; check that the plan logged `build` for admin, donor and missionary and that each production domain serves the ID the run logged.
4. In the same pull request as a document change, record the new CA's name,
   dates and fingerprint here and in step 2 of
   [Switching it on](#switching-it-on). No code changes: the job pins no
   fingerprint.

## Secrets and variables

Names only. Values live in GitHub environments and never in the repository.

Production builds succeed on all three Vercel projects with `E2E_AUTH_BYPASS` set to `false` or left unset.

| Where                                | Name                                                                                                                                                                           | Kind                  | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Environment `release-production`     | `RELEASE_SUPABASE_PROJECT_REF`                                                                                                                                                 | variable              | The project production-target deployments use. Until WP11: development, `pnmlrbgjiqzzsthsoikm`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
|                                      | `RELEASE_DATABASE_URL`                                                                                                                                                         | secret                | `postgres` on that project's **session pooler** (`postgres.<ref>@<pooler host>:5432`), `?sslmode=verify-full` and no other SSL option. The password goes in the login part (`postgres.<ref>:<password>@`), percent-encoded, never as a `password=` query parameter, which the job refuses. The pooler host is the one the project's Database settings name: development's is `aws-1-us-east-1.pooler.supabase.com`, the preview project's `aws-0-us-west-2.pooler.supabase.com`                                                                                                                                                                                                                                                                                                                                                                                                    |
|                                      | `RELEASE_CMS_OWNER_PASSWORD`                                                                                                                                                   | secret                | 32 to 256 printable ASCII characters, no spaces                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
|                                      | `RELEASE_CMS_RUNTIME_PASSWORD`                                                                                                                                                 | secret                | As above, different from the owner's; the same value goes into the admin app's `PAYLOAD_DATABASE_URI`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
|                                      | `RELEASE_DATABASE_SSL_CA`                                                                                                                                                      | secret                | The project's CA certificate, the PEM from its Database settings (the same value as the admin app's `PAYLOAD_DATABASE_SSL_CA`). Every step checks the database's certificate and host name against it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
|                                      | `RELEASE_SEED_LOGIN_PASSWORD`                                                                                                                                                  | secret                | 32 to 72 printable ASCII characters, no spaces: the password every seeded login gets on a hosted rebuild                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Environment `release-preview`        | `RELEASE_SUPABASE_PROJECT_REF`; `RELEASE_DATABASE_URL`, `RELEASE_CMS_OWNER_PASSWORD`, `RELEASE_CMS_RUNTIME_PASSWORD`, `RELEASE_DATABASE_SSL_CA`, `RELEASE_SEED_LOGIN_PASSWORD` | 1 variable, 5 secrets | Values for disposable preview project `btewedpsxwsjczvmegby` (us-west-2, pooler `aws-0-us-west-2.pooler.supabase.com`): `RELEASE_SUPABASE_PROJECT_REF` is `btewedpsxwsjczvmegby` (must differ from `release-production`); `RELEASE_DATABASE_URL` is that project's session-pooler URI from Supabase Database settings (`postgres.btewedpsxwsjczvmegby:<pct-pw>@aws-0-us-west-2.pooler.supabase.com:5432/postgres?sslmode=verify-full`, no `sslrootcert` or `password=`); `RELEASE_CMS_OWNER_PASSWORD` and `RELEASE_CMS_RUNTIME_PASSWORD` are freshly generated 32–256 printable ASCII passwords (distinct from `release-production` and from each other); `RELEASE_DATABASE_SSL_CA` is the project's CA PEM (`Supabase Root 2021 CA`, from Database -> SSL settings); `RELEASE_SEED_LOGIN_PASSWORD` takes the same value as in `release-production` and `QA_PREVIEW_TEST_PASSWORD` |
| Environment `release-owner-approval` | none                                                                                                                                                                           |                       | Holds no secret. Its required reviewer (the owner) approves each marker change and each first rebuild                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Repository (exist today)             | `VERCEL_TOKEN`, `VERCEL_ORG_ID`                                                                                                                                                | secret                | Unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
|                                      | `VERCEL_{ADMIN,DONOR,MISSIONARY}_PROJECT_ID`                                                                                                                                   | secret                | Unchanged                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
|                                      | `VERCEL_{ADMIN,DONOR,MISSIONARY}_AUTOMATION_BYPASS_SECRET`                                                                                                                     | secret                | Unchanged; used as a header to reach staged and preview deployments. The admin value is also the job-function registration's proof: the register step sends it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Repository or `release-preview`      | `PREVIEW_DATABASE_VERCEL_ENVIRONMENT_READY`                                                                                                                                    | variable              | `true` (any letter case; GitHub Actions `==` is case-insensitive) only once the Vercel `preview-database` custom environment exists and is wired in all three projects; leave unset (or not `true`) in both the repository and `release-preview` while deferred on cost (D-38), keeping `preview-database` green as a database rehearsal without touching Vercel (and `commit_sha` dispatches never touch Vercel regardless of its value)                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Repository or `release-production`   | `RELEASE_REGISTER_JOB_FUNCTIONS`                                                                                                                                               | variable              | `true` once Inngest is configured in production; unset otherwise                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Until WP11 makes the production-named project (`btewedpsxwsjczvmegby`)
production's database, `RELEASE_ENVIRONMENTS` in
`scripts/release/lib/release-environment.mjs` configures the `production`
release environment to refuse `btewedpsxwsjczvmegby` (which serves as the
disposable preview database) and `preview` to refuse `pnmlrbgjiqzzsthsoikm`
(development, production's database until WP11). That `forbiddenRefs` line in
`scripts/release/lib/release-environment.mjs` is the one WP11 changes when
switching production to its own database. Naming a production candidate
(`PRODUCTION_CANDIDATE_PROJECT_REF`) makes both environments refuse that
project too, until WP11's reviewed promotion change admits it to `production`.

The cms_owner login is derived from `RELEASE_DATABASE_URL` (same host,
`cms_owner.<ref>`, `sslmode=verify-full`), so the job holds one connection
string per environment.
The job hands it to Payload's migrations as `PAYLOAD_MIGRATION_DATABASE_URI`
with `CMS_HOSTED_MIGRATION_REF` set to the project ref; the runner checks that
the user is `cms_owner.<ref>` on that project's pooler and that the address
says `sslmode=verify-full`, with the project's CA. No application environment
holds that variable: a protected
deployment that has it refuses to start Web Studio. GitHub-hosted runners have
no IPv6, so the direct host (`db.<ref>.supabase.co`) will not connect; use the
session pooler.

## Database contract

Read `environment` and both entries of `expected_heads` from
`public.platform_health()`. Release 14 recorded Supabase `20270357366583`
and Payload `20261125_120829_clean_baseline`. Expect `shared` on development,
including production domains and `core-development`. Check unfinished
[Release runs](#dispatched-operations) separately in GitHub Actions.

For ordinary migrations, `scripts/release/lib/release-environment.mjs`
allows `disposable`, `shared` or `production` in the production environment
and only `disposable` in preview. Production refuses the preview project
and preview refuses development. Only the disposable preview database can
be rebuilt for rehearsal. A recorded head permanently closes `first-rebuild`.

The SQL objects belong to WP1.1 (slice 1.1a, migration
`platform_schema_marker_and_health`). The release code reaches them only
through `packages/api/src/health/release-contract.mjs`; tests run against a
stub of the same shape (`tests/unit/scripts/release/support/test-database.ts`).

- `public.platform_health()`, the wrapper of the definer `platform.health()`,
  EXECUTE for `service_role` only, returns jsonb
  `{"environment": "disposable"|"shared"|"production"|null, "expected_heads": {"supabase"?: text, "payload"?: text}, "applied_heads": {...}, "checked_at": ...}`.
  A ledger with no recorded head is absent and counts as behind.
- `platform.record_migration_head(p_ledger text, p_head text)` records one
  ledger's head, forward only.
- `platform.advance_environment(p_kind text)` moves the marker to `shared` or
  `production`; the release code also refuses a database with no marker.
- The marker migration writes `disposable` when `public.profiles`,
  `public.donors` and `public.donations` are empty, that is, on a database being
  built from source. Auth rows do not count, so a hosted reset that keeps Auth
  users still yields the marker.
- `requireDisposableDatabase({databaseUrl, action})` and the `bun run supabase`
  wrapper refuse to reset a database not marked `disposable`, with no override.
- `cms_owner` and `cms_runtime` are login roles that `postgres` can alter.
  WP1.2's migration `*_cms_database_roles.sql` creates them without a
  password (connection limits 2 and 10); the job sets both passwords.

### Resuming refund processing

After `rollback_20261231030000_wp8c2_refund_events.sql` pauses refunds, run `scripts/sql/resume-refund-reduction.sql` as the migration runner. It restores the four service-role EXECUTE grants for claiming and reducing refunds in the public and tenant-guard schemas, then reloads the API schema cache. This supersedes the replay instruction in the original refund migration header. The current dispute reservations, scheduler and signed-event reducer stay in force.

## Switching it on

Steps 1–7 describe the first switch-on. The undo instructions for steps 1–6 are historical. Keep the environments, credentials and staged deployment settings in place. Steps 1–4 left the June deployments serving; steps 5–6 rebuilt development and changed settings. The production push in step 7 released the new apps. Do not repeat the first rebuild. Use the checkpoint and step 7 checks for later releases; a compatible rollback is not guaranteed.

**Preconditions.** WP1.1 (the health function, marker, reset rule and CMS
roles) and WP1.2 (Payload as `cms_runtime`, migrating as `cms_owner`) are
merged with this change. The owner has decided the census (record D-15): all
hosted data are fixtures, and the production deployments point at the
development database until WP11. There are two hosted projects and no third,
because nothing may raise the Supabase bill: development is the shared
database, and the production-named project (`btewedpsxwsjczvmegby`) is
rebuilt from source as the disposable `preview` project and the project of
WP1.6's hosted proofs. WP11 decides production's own database. The steps
below follow those decisions.

1. **Create the GitHub environments `release-production` and
   `release-owner-approval`.** Settings, Environments, New environment. For
   both, deployment branches and tags: _Selected branches_, rule
   `production`. `release-owner-approval` must have you as a required
   reviewer, and holds no secret: every marker change and every first rebuild
   waits there for your approval (plan 7.5). Leave _Prevent self-review_ off
   if you dispatch those runs yourself, and turn off the administrators'
   bypass of its protection rules, so that the approval cannot be skipped.
   On `release-production` a required reviewer is optional, and makes every
   release wait for approval.
   Check: `gh api repos/Asymmetric-al/core/environments/release-owner-approval --jq '[.protection_rules[].type, .deployment_branch_policy]'`
   lists `required_reviewers`; `gh api repos/Asymmetric-al/core/environments/release-production --jq .deployment_branch_policy`.
   Keep both environments after switch-on.
2. **Add the secrets and the variable of `release-production`** from the
   table above. Generate the two CMS passwords and the seeded-login password;
   they are new and used nowhere yet. `RELEASE_DATABASE_URL` ends in
   `?sslmode=verify-full` and names no other SSL option. `RELEASE_DATABASE_SSL_CA`
   is the PEM of the project's CA certificate: the file the project's Database
   settings offer under SSL configuration, which Supabase's guide calls
   `prod-ca-2021.crt`. Before you add it, run
   `openssl x509 -noout -subject -fingerprint -sha256 -in prod-ca-2021.crt`.
   Until Supabase rotates its CA (this one expires on 26 April 2031) it
   prints `CN = Supabase Root 2021 CA` and the fingerprint
   `80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA`,
   the CA both projects' poolers chain to. If it prints another name or
   fingerprint, follow
   [If the CA is rotated or expires](#if-the-ca-is-rotated-or-expires)
   instead. If `RELEASE_DATABASE_URL`
   is already set, edit it in both `release-production` and
   `release-preview`: it must end in `?sslmode=verify-full`, with the password
   in its login part. Until then every release stops at its target check,
   before it connects.
   Check: `gh secret list --env release-production` shows the five secrets and
   `gh variable list --env release-production` the variable.
   Keep these entries after switch-on.
3. **Stage production deployments.** Turn off _Auto-assign Custom Production
   Domains_ for admin, donor and missionary (Vercel, Project Settings,
   Environments, Production). This comes before the code ships, because
   `bun run release:production` runs `verify:deployment-discipline`, which
   requires staged deployments. Before step 7, manual promotion was the emergency path. After switch-on, release through the Release workflow, not by promoting in the dashboard; the one dashboard deployment action left is the Instant Rollback named in the Undo of step 7.
   Check: `bun run verify:deployment-discipline` passes
   `production deployments are staged (custom domains not auto-assigned)`.
   Keep auto-assignment off after switch-on.
4. **Ship the code.** Before opening the release source pull request, run `bun run ci:preflight -- --full` once in a built worktree: `bun run release:production` runs one full `ci:preflight` profile (and the pre-push hook runs a second full profile at the push) and builds the apps before unit tests (unlike CI, where `test-unit` runs without prior build artifacts), so build-tree checks such as generated output under `packages/eve-runtime/.output` surface only in a built tree (caught at release 9, #2902). Open a draft pull request into `production` from [a branch that stays at the chosen commit of `develop`](production-release.md#standard-path). Wait for all six required checks on the exact commit: `ci-gate`, `e2e-gate`, `e2e-smoke-gate`, `migrate`, `release-source-gate` and `smoke`. Check `release-source-gate` separately on Production Source (`pull_request_target`). Require SUCCESS for `test-e2e`, `test-e2e-cms`, `test-e2e-data-tools`, `instant-nav` and `e2e-gate` on the `pull_request` run; a skipped push-run result is not a pass. Never cancel a CI run on a commit that is to be released: GitHub's `production` branch protection refuses the push (`GH006`) while a cancelled check run remains on the commit (release 10 attempt 2). On a push to `develop` the job `e2e-gate` is skipped (its condition in `.github/workflows/ci-integration.yml` admits only a pull request into `production` or a push to `production`), and a skipped check of that name satisfies the branch protection of `production` while the pull request's own run is still running the browser suite. So read the checks on the pull request's own runs: `gh run list --event pull_request --commit <sha> --json workflowName,status,conclusion` must show CI and CI Integration `completed` with conclusion `success`. Do not start the release command while either is queued or in progress, whatever the pull request's merge box shows: the command reads none of the pull request's checks (`scripts/release/production.mjs`). After the [before-release checks](#an-ordinary-release-in-order), run `bun run release:production` in a detached session from a clean `develop` checkout at that commit on a quiet machine with no competing heavy work (release 10 failed at load ~48 on 20 cores when unit tests timed out, and passed at load under 12); its fast-forward closes the draft as merged. Do not merge it by hand. The command runs the full `ci:preflight` profile itself and pushes the commit that profile ran on, by its object id, never `HEAD`; right before the push it refuses when `HEAD` is another commit or a tracked file differs. The pre-push hook then runs the full profile a second time before the push leaves the machine, because a push to `production` always gets the full profile: that second run is the check that the tree being pushed is the tree that was tested. On 24 November 2026 the two runs together took about 50 minutes on a developer machine. Start no other heavy job on that machine between the two, and leave the release checkout alone until the push has gone: if it is moved by hand between the command's last check and the hook's run, the hook tests what is checked out while the commit the command named is pushed. Vercel’s Git integration deploys nothing. **First push only, complete in release 1.** At switch-on the first push stopped in migration preflight because the database predated WP1: it had neither the health function nor the environment marker. No deployment was created; the domains continued serving their previous builds. That was the expected result before the first rebuild, not the result of an ordinary release.
   Judge release readiness by the pull request's own `pull_request` workflow runs (CI and CI Integration) plus `release-source-gate`, never by GitHub's rolled-up status on the commit: a later `push`-event run on `develop` can overwrite a failed or skipped pull-request check with a pass (seen on 23 November 2026 on #2759 at `9a21667c9`). On a release pull request into `production`, `bun run verify:comments` compares against `origin/production`; on the release push it compares against the revision before the push, which is the previous `production` tip. Either way, any comment that reached `develop` before the source comment ban (#2754) fails `lint` on the release pull request and must be removed from `develop` first (seen in #2762).
   Historical check for release 1 only: the first push fails in the migrate step with “predates WP1”; Vercel lists no new production deployment for the commit (`vercel list admin --scope asymmetric-al`).
   The release 1 revert applied only before the rebuild. Keep applied migrations in source so replay matches the database. Fix forward.
5. **The first rebuild of development** (WP1.7, complete in release 1). Do not dispatch it again. Its input is the census
   sign-off, decision D-15 (all hosted data are fixtures). Dispatch
   **Release** with operation `first-rebuild`, environment `production`,
   `census_signoff` a link to the issue, pull request or comment in
   `Asymmetric-al/core` that records D-15 (the job accepts no other link),
   confirmation `rebuild pnmlrbgjiqzzsthsoikm`. Approve the run's
   `owner-approval` job when GitHub asks. It resets the database with the pinned
   CLI directly (the named exception above), applies every migration, which
   creates the marker as `disposable` and the CMS roles, seeds, gives the
   seeded logins `RELEASE_SEED_LOGIN_PASSWORD`, checks the marker, sets the
   CMS role passwords, runs Payload's migrations, the gates and the heads.
   Before the reset it puts the platform's default privileges back and stops,
   naming the entry and resetting nothing, if `postgres` then holds any
   default privilege a replay does not start from
   ([What a reset keeps of the default privileges](#what-a-reset-keeps-of-the-default-privileges)).
   Take a logical backup first. The job runs the rebuild, the gates and the
   heads with no pause, so there is no moment to remove what the reset leaves
   behind before the gates: list it first
   ([What the first rebuild does not remove](#what-the-first-rebuild-does-not-remove)).
   On 18 November 2026 development held nothing the gates read that the reset
   would leave: no Edge Function, no custom function secret, no `vault`,
   `net`, `pgmq` or cron rows (report, section 17). If a leftover the gates
   read remains anyway, the gates fail after the reset, which cannot be
   undone. The database is then rebuilt, seeded and marked `disposable`, with
   no heads recorded. Remove the leftovers as that section lists them, then dispatch `first-rebuild` again with the census link, typed confirmation and fresh owner approval. Its gates must pass before the first heads are recorded.
   Check: the run is green, and its log says the rebuild is complete, the
   seeded logins' password was replaced, the database is marked disposable
   and each role password was either already right or set and verified.
   Signing in as
   `demo-owner@givehope.test` with `demo-password` fails, and with the secret
   succeeds.
   Undo: none after the reset (forward only, plan 7.5); before it, cancel
   the run.
6. **Point the applications at rebuilt development.** This switch was completed in release 1. Change the Production Supabase URL, anon key and service role key together on admin, donor and missionary. The release checks the project ref in `NEXT_PUBLIC_SUPABASE_URL` directly and proves `SUPABASE_SERVICE_ROLE_KEY` by effect through `platform_health` on each staged deployment; it refuses to promote a mismatch. It verifies neither `NEXT_PUBLIC_SUPABASE_ANON_KEY` nor the admin Payload URI/CA pair before promotion. After deployment, sign in on each domain and open Web Studio by hand. Settings do not reach an existing deployment.

   - Inspect project entries **and team shared variables**, by name, linked project, target, branch and custom-environment id. Remove project-level `SUPABASE_DB_URL` entries in the dashboard or with `vercel env rm` from a directory linked to the project. Separately unlink any team-shared entry from every application environment it reaches; deleting a project entry does not remove a team link. Four project entries and one shared entry were found at switch-on. An empty `target` does not cancel a custom-environment link. `bun run verify:runtime-connection-strings` (`scripts/verify/runtime-connection-strings.mjs`) reads both project entries (`/v10/projects/<project>/env`) and paginated team-shared variables (`/v1/env`) and must report `READY`; still read back both inventories by name without values when auditing links.
   - In admin Production and `core-development` set `PAYLOAD_DATABASE_URI` to `postgresql://cms_runtime.<ref>:<RELEASE_CMS_RUNTIME_PASSWORD>@<pooler host>:5432/postgres?sslmode=verify-full` (development pooler: `aws-1-us-east-1.pooler.supabase.com`), with no other SSL option. Set `PAYLOAD_DATABASE_SSL_CA` beside it to the project CA certificate, the PEM from its Database settings. A protected deployment refuses a pooler URL without that pair; Web Studio refuses to start while `PAYLOAD_MIGRATION_DATABASE_URI` is set (`apps/admin/src/cms/payload-database-config.ts`). Test one login first. Never put `PAYLOAD_MIGRATION_DATABASE_URI` in the application. For a branch-scoped Preview entry that refuses replacement, verify that the Git branch is gone and has no open PR; remove that entry’s URI and CA rather than leaving the old privileged login. Leave unrelated variables alone.
   - Set `INNGEST_EVENT_KEY` and `INNGEST_SIGNING_KEY` on all three projects in each environment: Inngest Production for Vercel Production, Inngest Development for `core-development`. Keys alone do not register functions. Check the app, site and donor origins against the [development addresses](./environments.md#51-canonical-development-urls); no staging aliases.
   - Set the three GitHub `VERCEL_{ADMIN,DONOR,MISSIONARY}_AUTOMATION_BYPASS_SECRET` entries from the corresponding bypass Vercel exposes to the deployment (`isEnvVar`), not another protection bypass. Separate credential lookup from the input supplying the value. A secret list date, a 200 without detail or a successful probe using a local copy does not verify GitHub’s copy. GitHub secrets cannot be read back. Prove its copies by a workflow that consumes them: the release job checks `status: "ok"`, deployment ID, commit and project ref on each project. In the operator’s detailed health read-back, expect the `shared` marker and both migration heads. Never log the header or its value.
   - After the rebuild, update the preferred `QA_PREVIEW_TEST_EMAIL` and `QA_PREVIEW_TEST_PASSWORD` pair for hosted smoke. Do not assume the old fallback login survived the reset. Before deployment correct a bad setting in its original scope; never restore a privileged application login. After promotion use step 7’s recovery boundary.

   **Development checkpoint — before the production push.** This was the order for release 1. For a candidate that needs pending migrations, rehearse on preview and refresh development after production as in step 7. For each project request `POST /v13/deployments?teamId=<team-id>&forceNew=1` using the team ID in `TEAM` in `scripts/release/vercel-release.mjs`. Supply the project name and ID, `gitSource` of type `github`, repository id, ref `develop` and exact candidate SHA, `customEnvironmentSlugOrId: core-development` and `build.env.CORE_QA_FORCE_BUILD_SHA` equal to that SHA. Include `gitMetadata` with `commitRef`, `commitSha` and `remoteUrl`; omit `buildMachine` so deployments inherit each Vercel project's configured build machine (admin uses fixed Enhanced 8 vCPU / 16 GB—historically, a standard-machine preview build of the staff app was killed for memory in Next's type check on 24 November 2026—while donor and missionary use Standard). Omit `target` and never call the promote endpoint for a development checkpoint. Wait for READY and read back target null, custom environment, git ref/SHA, deployment id, `selectionSource: project-setting` (not `deployment-override`), and `purchaseType` matching the project tier (`enhanced` for admin, `standard` for donor and missionary, not `turbo`); verify the corresponding `development-<app>.asymmetric.al` alias actually serves that id. Read ordinary health and migration health with detail: require the candidate, project, id, `shared` marker and both expected heads. Run the three-app hosted smoke and the signed-in checks on rebuilt development. Record evidence with its commit and exceptions; do not pass a rehearsal or a later smoke off as a new full signed-in run. At the first release the full run was at `474c5679f`; the final candidate `e7045ac55` had a separate exact-SHA checkpoint and smoke.

   Check: require `Overall: READY` from `bun run verify:runtime-connection-strings`. Inspect both inventories by name: each project entry and each team-shared entry, all linked projects and every environment each entry reaches. Require the development checkpoint’s detailed migration health to identify the deployment, commit, project ref, `shared` marker and both heads; a status-only response is not proof.
   The release 1 switch is complete. Never restore production settings from disposable preview or recreate the old privileged connections. After promotion follow step 7.

7. **Release.** Note each production domain’s live deployment id first. The checked fast-forward push to `production` **is** the release: it starts the workflow in changed mode. Read the plan. Step 6’s changes must reach all three apps; if any required app would be skipped, use a fresh `release` dispatch at the release commit with `apps: all` and check all three build decisions. Do not rerun an old attempt or use a dashboard redeploy. A second dispatch is unnecessary when the push already builds all three. At switch-on, the June build’s diff overflowed the plan’s buffer: “live commit is not an ancestor” was a misleading reason, although building all three was correct. For a settings-only production change there is no commit or push. Dispatch **Release** anew with operation `release` and `apps: all`; check that the plan logged `build` for admin, donor and missionary and that each production domain serves the ID the run logged.

   Check and record all ten results (run the signed-in check first):

   1. Sign in on all three production domains first and check the expected landing, tenant scope, and posts feeds (release 9's ~7-hour posts-feed outage passed every earlier health and gate check and was caught only by the signed-in check after release). For a signed-in donor with one matching record, `GET /api/donor/payment-methods` returns the wallet list. `POST /api/donor/billing-portal` still returns `503` `billing_unavailable` by design.
   2. Release succeeded and the plan logged a build for each required app.
   3. Check each production domain’s detailed migration health against its promoted ID and SHA, or its recorded live ID and commit if skipped. Check the switch, project ref, `shared` marker and both recorded heads.
   4. Plain migration health returns only status; ordinary health returns 200 and identifies the healthy Supabase connection and build. With `CORE_SERVE_UNDER_PATHS` on, read a dashboard's ordinary health through the donor front, at `https://donor.asymmetric.al<prefix>/api/health`: its own domain answers an unstamped request there with an empty `403`, and only migration health and the webhooks pass on it (`packages/auth/front.ts`). On the unauthenticated surface, retired `POST /api/webhooks/stripe` on all three domains answers `403` to an originless `POST` (#2892; `404` on `GET`).
   5. In the release window, Vercel shows no other deployment of the candidate. Distinguish any earlier development checkpoint of the same SHA.
   6. Run `bun run verify:vercel-production -- --commit <sha>`. Keep its actual exit status. It expects the chosen SHA on all three projects. For a skipped app, [check the recorded live build separately](deploy-checklist.md#4-post-deploy-monitoring-within-30-minutes). Then run `bun run verify:deployment-discipline` and confirm production deployments are still staged. At switch-on it returned BLOCKED (1): CLI 66.6.0 wrote `[SENSITIVE]` for values it could not read and the verifier checked that literal as a value. Since #2758 the verifier accepts the marker, in either letter case, for a variable whose type is sensitive, and reports it only where the type is not sensitive or cannot be confirmed; it returned READY (0) at the release of 24 November 2026 (`aac2b6c0f`). Still require matching READY deployments, normal and detailed health and protected runtime validation, and check both Inngest names separately. Never waive a failure or report the verifier as READY when it is not.
   7. In Web Studio choose the organization and read its pages and media lists; an empty list can be a successful scoped read. Production checks that write demonstration rows (such as uploading/deleting a Web Studio image or creating a Site or page draft) require owner leave when avoiding production writes.
   8. When registration is enabled, check the production Inngest app, sync, functions and schedules from Inngest itself. Compare the sync for the released commit with `packages/api/src/workflows/serve.ts`. Release 14 registered 15 functions and three SDK failure handlers. With daily Check-in cleanup and duplicate scanning, expect 17 functions and three SDK failure handlers. Check any change against the selected commit. Check all twelve schedules, including those whose work is switched off.

      | Trigger                           | Functions                                                                                                                            |
      | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
      | Every ten minutes and on request  | `import-schedule`                                                                                                                    |
      | Every half hour                   | `workflow-dispatch-recovery-scan`, `money-schedule`, `mail-schedule`, `receipt-file-schedule`, `file-cleanup`                        |
      | Hourly at minute 17               | `giving-contract-check`                                                                                                              |
      | Hourly at minute 43               | `settlement-schedule`                                                                                                                |
      | Every six hours on the hour       | `website-recheck`                                                                                                                    |
      | Daily at 03:23 UTC and on request | `crm-duplicate-scan`                                                                                                                 |
      | Daily at 04:00 UTC                | `media-purge`                                                                                                                        |
      | Daily at 04:30 UTC                | [`check-in-cleanup`](#when-check-in-cleanup-is-inconclusive-al-2141)                                                                 |
      | Events only                       | `workflow-smoke`, `inbound-email-processing`, `member-invitation-dispatch`, `receipt-resend-dispatch`, `workflow-chunk-continuation` |

      Leave `CRM_DUPLICATE_SCAN_ENABLED` unset or `false` until the duplicate comparison migration (`20270357366777_al514_duplicate_comparison.sql`) and comparison page are live. The duplicate comparison migration comes first, adding the authenticated-only `RESTRICTIVE` policy that hides an open pair if either original or surviving person is or becomes protected. While the switch is off, the job makes no database call and staff search returns 503. The switch controls the job and route only, so staff with `admin.crm.manage` can still run the database command directly in their own organization. When enabled, staff can file up to 25 pairs per request. An unfinished search wakes the same job as the nightly schedule. Each run visits at most 40 due organizations, with at most 20 batches of 100 pairs per organization. Each batch commits separately. Unfinished searches remain due. When more than 40 organizations are due, the job rotates through them over the following nights so each gets a turn. Review crowded key counts separately. A phone, street and postal code, or mailbox shared by more than 50 people is left out of matching.

      Check the SDK failure handlers for `inbound-email-processing`, `member-invitation-dispatch` and `receipt-resend-dispatch`. The settlement schedule returns at once unless `SETTLEMENT_EVIDENCE_ENABLED` is `true`. See [When a Giving contract check fails](#when-a-giving-contract-check-fails-al-695) for the hourly check. An unsigned serve request answers 401, a sync (`PUT`) included, unless it carries the release's proof.

   9. While Production reads shared development demo data, check Stripe’s **test** publishable mode in its delivered bundles. That does not reveal the secret key’s mode.
   10. Check that the signed-in staff header shows no assistant and that `/settings/eve` is inaccessible on the staff host. Check Eve's session endpoint separately. For each row below, sign in on the indicated host as the indicated caller. Use an account whose only live staff assignment is a tenant administrator membership in each case: the probe names no assignment, and Eve's session check (`packages/api/src/eve/session-ownership/identity.ts`) refuses an account with a second live staff assignment as ambiguous before the operator check, so the last row would fail for a reason that is not the operator's. Run this in that tab's browser console so the request carries the session cookie and uses the same origin. Keep the JSON body empty so the probe cannot start a conversation.

       ```js
       const r = await fetch("/eve/v1/session", {
         method: "POST",
         headers: { "content-type": "application/json" },
         body: "{}",
       });
       console.log(r.status, (await r.json()).error);
       ```

       | Signed-in host                                      | Caller                          | Required status | Exact JSON `error`                                                       |
       | --------------------------------------------------- | ------------------------------- | --------------- | ------------------------------------------------------------------------ |
       | Staff host outside `OPERATIONS_NAMES`               | Non-operator                    | `403`           | `Eve requires the operations host.`                                      |
       | Same staff host                                     | Verified aal2 platform operator | `403`           | `Eve requires the operations host.`                                      |
       | Direct operations host listed in `OPERATIONS_NAMES` | Non-operator                    | `403`           | `Eve requires a platform operator whose session passed a second factor.` |
       | Same direct operations host                         | Verified aal2 platform operator | `400`           | `Missing or empty 'message' field.`                                      |

       The staff-host refusals exercise the host check, which runs before identity lookup. Use the operations host directly, without the organization front, to exercise the operator check. The final `400` confirms Eve admitted the operator and validated the body before creating a session or spending model time. Any other status or error fails its row. [ADR-0241](../adr/0241-eve-is-strictly-internal-platform-operator-engineering-bot.md)

   **Then refresh the development site.** The custom environment `core-development` of admin, donor and missionary serves the `development-<app>.asymmetric.al` addresses and reads the same database as production (`pnmlrbgjiqzzsthsoikm` until WP11). Because it shares production's database, a `develop` commit that requires unreleased migrations cannot be proven directly on `core-development`: to prove an unreleased application change there, cherry-pick it onto the released `production` commit on a throwaway proof branch matching the live schema, deploy that branch and SHA to `core-development`, and delete the remote proof branch through the GitHub API rather than `git push --delete` (which invokes the pre-push preflight hook). The Release workflow never deploys it: `scripts/release/vercel-release.mjs` makes only production-target deployments. On 25 November 2026, after release 6, it was found serving a build of 22 November, five releases behind its database. After the ten checks, make one deployment of the released commit in `core-development` for each project, with the request of step 6's development checkpoint: ref `develop` and the released SHA (the release command pushes only a commit `develop` contains), `customEnvironmentSlugOrId: core-development`, `build.env.CORE_QA_FORCE_BUILD_SHA` equal to that SHA, and `gitMetadata` (omitting `buildMachine` so each deployment inherits its project-configured machine: Enhanced for admin, Standard for donor and missionary). Send no `target`: the release job's own deployments send `target: "production"`. Never call the promote endpoint (`/v10/projects/<project-id>/promote/<deployment-id>`), which moves the production domains. Change no variable. Wait for READY; read back target null, the custom environment, the ref, the SHA, the deployment ID, `selectionSource: project-setting` (not `deployment-override`), and `purchaseType` matching the project tier (`enhanced` for admin, `standard` for donor and missionary, not `turbo`); check that `development-<app>.asymmetric.al` serves that ID. Then read `<prefix>/api/health/migrations` with the project's `x-vercel-protection-bypass` header (require `ok`, the released commit, the deployment ID, development's project ref, the `shared` marker and both heads) on each of the three addresses, and `<prefix>/api/health` (require `ok` and the released commit): on each address with the switch off, and with it on on donor's address alone, `https://development-donor.asymmetric.al<prefix>/api/health` for each dashboard, because a dashboard's own address answers an unstamped request for its ordinary health or a page with an empty `403` (only migration health and the webhooks pass there). `<prefix>` is `/admin` on admin and `/missionary` on missionary when `core-development` builds with `CORE_SERVE_UNDER_PATHS=1`, and empty on donor in either mode and on all three with the switch off ([Serving under paths](#serving-under-paths)). No script in the repository makes this deployment. `scripts/qa/deploy-hosted-preview.mjs`, whose request it copies, refuses `core-development` and runs only in GitHub Actions. Note also that `core-development`'s branch matcher claims ref `develop` on the Vercel projects: any ad hoc Vercel Preview deployment of a `develop` commit must use a different branch/ref (D-272).

   Undo: there is no safe return to the pre-rebuild June build for this first release. Fix forward. For later releases, the Release workflow cannot return an app to an earlier deployment: it always builds the head of `production`. For a partial promotion, [recover forward](#if-a-promotion-fails-part-way). After successful promotion, use _Instant Rollback_ only under the conditions there and never below the first release named under the request-tenant policies above. Also observe the Eve admin floor in [AL-2910](#eve-answers-only-a-verified-operator-al-2910-20270145010000). Otherwise fix forward. Instant Rollback has not yet been exercised on these projects under the release job. Do not undo a rollback from the dashboard’s _Manage_ or with `vercel promote`: Vercel documents that both promote a deployment and re-enable auto-assignment of production domains, which the release job requires off. Leave the rollback in place and release the fix through the Release workflow. That release’s promotion may re-enable auto-assignment as well, so run `bun run verify:deployment-discipline` after it and turn auto-assignment off again if the check reports it on; the next release’s preflight stops while it is on.

8. **The `preview` Supabase project and release rehearsal.** No third Supabase
   project is created: a third project would raise the Supabase bill. The
   preview project is the production-named project, `btewedpsxwsjczvmegby`
   (us-west-2, pooler host `aws-0-us-west-2.pooler.supabase.com`).

   - **GitHub environment `release-preview`:** exists with no branch rule and
     no required reviewer (which pull-request runs require; keep those rules
     open), wired on 29 November 2026 with its six names. Run 50699018334
     rehearsed release 13 on 21 December. Its six names (one variable and five secrets, listed in
     [Secrets and variables](#secrets-and-variables), never values in source or
     logs) are: `RELEASE_SUPABASE_PROJECT_REF` = `btewedpsxwsjczvmegby`;
     `RELEASE_DATABASE_URL` = that project's session-pooler URI from Database
     settings with `sslmode=verify-full`; freshly generated
     `RELEASE_CMS_OWNER_PASSWORD` and `RELEASE_CMS_RUNTIME_PASSWORD` distinct
     from `release-production` and from each other; `RELEASE_DATABASE_SSL_CA`
     = the project's CA PEM (`Supabase Root 2021 CA`, from Database -> SSL);
     and `RELEASE_SEED_LOGIN_PASSWORD` = the same value held in
     `release-production` and `QA_PREVIEW_TEST_PASSWORD`.
   - **Repository smoke secrets:** `QA_PREVIEW_TEST_EMAIL`
     (`demo-owner@givehope.test`) and `QA_PREVIEW_TEST_PASSWORD` were already
     set on 22 November 2026 (D-136).
   - **First rebuild (completed, permanently closed):** the project's one-off
     `first-rebuild` completed on 18 November 2026 (`wp16-hosted-proofs.md`:
     legacy objects removed, SSL enforcement on, project named `preview`,
     gates passing). Recorded migration heads permanently close `first-rebuild`
     on that project; do not dispatch `first-rebuild` again. Future resets run
     through `preview-database` (`preview-rebuild`) on a disposable database.
   - **Rehearsing before a production release:** before a production release
     (including commits whose latest pull request carries no migration, such as
     `develop`'s tip after runner, sweep, or tooling changes), rehearse the
     candidate branch head by dispatching `.github/workflows/qa-smoke-preview-deploy.yml`
     from `develop` with `commit_sha` set to the full 40-character commit SHA
     at the head of a branch in `Asymmetric-al/core` (leaving `pr_number`
     blank). That skips the `deploy` job, verifies via `branches-where-head`
     before checkout that a branch in `Asymmetric-al/core` points to that SHA
     (refusing fork-only, unbranched, and older non-head commits on `develop`
     or other branches before any secret is read), runs only
     `preview-database-smoke` on that exact SHA, never touches Vercel or
     Playwright regardless of `PREVIEW_DATABASE_VERCEL_ENVIRONMENT_READY`,
     writes the result to the job summary (no PR comment), and fails red on a
     bad, unknown, or non-branch-head SHA or any failed/skipped database step. A non-draft,
     non-fork `develop` PR carrying a migration gets the same database rehearsal
     automatically once labelled `qa:smoke` (do **not** dispatch `pr_number` on
     an unlabelled PR — **Gate PR** exits `0` and skips `preview-database` as a
     silent green no-op — and do **not** label a non-migration PR with
     `qa:smoke`, which triggers the ordinary `deploy` job and paid Vercel
     previews with `admin` on `turbo`). Remember that `release.yml` refuses any
     branch other than `production` and therefore cannot rehearse an unreleased
     commit; see
     [Pull requests that carry a migration](#pull-requests-that-carry-a-migration)
     for what `preview-database` proves and cannot prove, and how it refuses
     `pnmlrbgjiqzzsthsoikm` in every step.
   - **Vercel `preview-database` custom environment (deferred behind a variable):**
     Vercel Pro includes one custom environment per project, and
     `core-development` already holds it in `admin`, `donor` and `missionary`;
     a second costs a pack of five at $50 a month per project ($150/month
     total, D-38). So `preview-database` is created only in a free slot, never
     by buying a pack. `PREVIEW_DATABASE_VERCEL_ENVIRONMENT_READY` gates Vercel
     deployment, Playwright Chromium installation, and hosted smoke on the
     labelled migration-PR path (`commit_sha` dispatches never touch Vercel
     regardless of its value). Because `vars.*` reads both repository and
     environment variables and `==` is case-insensitive, leave it unset (or not
     `true` in any letter case) in **both** the repository and `release-preview`
     while deferred. While unset or not `true`, `preview-database` ends green
     after **Record the expected migration heads** without touching Vercel, and
     its report reads `Result: DATABASE REHEARSAL PASS` and explains why hosted
     preview did not run. Only if a free slot is later wired with each project's
     `preview-database` custom environment (no branch tracking; Preview
     variables overridden with `btewedpsxwsjczvmegby`'s
     `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
     `SUPABASE_SERVICE_ROLE_KEY`, admin `PAYLOAD_DATABASE_URI` as `cms_runtime`
     with `PAYLOAD_DATABASE_SSL_CA`, and no `SUPABASE_DB_URL`) should an owner
     set `PREVIEW_DATABASE_VERCEL_ENVIRONMENT_READY=true`.
   - **Check:** dispatch `qa-smoke-preview-deploy.yml` from `develop` with
     `commit_sha` set to `develop`'s full 40-character SHA (or, on a non-draft,
     non-fork `develop` PR carrying a migration, add label `qa:smoke`). Confirm
     that the `preview-database-smoke` job **ran** (not skipped), ended green
     after `record-heads`, skipped Vercel and Playwright, reported
     `Result: DATABASE REHEARSAL PASS` naming `btewedpsxwsjczvmegby` and the
     rehearsed SHA in the job summary (for `commit_sha`) or _Preview Database
     Smoke QA_ PR comment (for a labelled migration PR), and left development's
     recorded heads (`platform_health()`) unchanged. With two rehearsals
     triggered together, the second waits behind the first under `queue: max`.
   - **Undo preview deployments:** unset `PREVIEW_DATABASE_VERCEL_ENVIRONMENT_READY`
     in the repository and `release-preview`. Keep the environment for rehearsals. Each
     `preview-rebuild` reset of `btewedpsxwsjczvmegby` has no undo.

9. **Optional Inngest registration (on).** `RELEASE_REGISTER_JOB_FUNCTIONS=true` was enabled for the first production release after the recovery schedules were slowed to every 30 minutes. Check the sync in Inngest Production. The presence of the two Vercel keys does not establish registration. Before release, compare the projected usage with the active plan's limit. The twelve schedules in step 7, item 8, start `144 + 5 × 48 + 2 × 24 + 4 + 3 = 439` runs a day, or 13,170 in 30 days and 13,609 in 31. Allow for steps, retries and events when comparing executions. On Free, the 50,000-execution monthly cap recorded in D-141 can stop every function, including event-driven ones.

**Turning the whole job off.** Disable the workflow
(`gh workflow disable release.yml`), set `production: true` again in each
`apps/*/vercel.json` through a release, and turn custom-domain
auto-assignment back on. Migrations then have no automated path again, which
reopens D02.

## What still needs a hosted run

Proved locally (unit and real-stack tests against a disposable Postgres):
the order check, preflight refusals, heads, marker, SCRAM passwords, the
fingerprint and gates, the health route's answers, staging and sequential promotion
against a fake Vercel API, the first rebuild's direct reset path and the
marker check after it, and the workflows' structure. CI's `migrate` job runs,
in the merge queue, the real-stack suites of every package of the AL-2671
program (`tests/unit/acceptance/issue-2670` to `issue-2689`), the release
job's, Payload's database-role suite and the Payload qualification
(`bun run cms:qualify`).

Seen on hosted Supabase on 18 November 2026, on the preview project, with the
job's own script
(`docs/audits/core-crm-cms-database-proofs/wp16-hosted-proofs.md`):
`db reset --db-url` and the whole chain; the CMS role migration applied by a
`postgres` that is not a superuser; Payload's migrations as `cms_owner` over
`sslmode=verify-full` through the session pooler, whose certificate chains to
Supabase's root CA; the pinned CLI reading `PGPASSWORD`; both CMS roles through
the session and the transaction pooler, and each role's connection limit; a
sign-in through Supabase Auth with `RELEASE_SEED_LOGIN_PASSWORD`, and the
published password refused; Payload's start-up as `cms_runtime` with no DDL;
a human command on a signed-in token, with the assignment header sent from a
server and from a browser on another origin; and fingerprint equality, once
the replay carries the hosted defaults.

Two pooler behaviours bear on the CMS roles' limits. The pooler keeps a
client's server connection open for about two minutes after the client
leaves, and that connection counts against the role's limit, so `cms_owner`'s
limit of 2 can be full while no client is connected. A later client of the
same role in the same mode reuses that held connection, so the job's CMS
steps, which run one after another on the session pooler, stay within the
limit. In transaction mode a client beyond the limit loses its connection
rather than waiting, and connections held in one mode are not available to
the other.

The pooler also caches each role's credentials: a login right after a
password change can be refused (above, "The CMS role passwords"). Seen on the
second rebuild of the preview project, and the reason the password step now
changes a password only when its secret is refused.

Seen on 22 November: first rebuild of development, fingerprint equality with CI, and Vercel staging, health checks and promotion without a rebuild. On development the full signed-in run showed routing, refusal, admin shell equality, caller-token reads, Web Studio origin checks, editor save, Secure cookie and session renewal. Only one missionary tenant was available; the media refresh renewed the session but missed the scorer’s expected status. No Blob upload, hosted rollback, private-schema inspection or operator enrolment/script test ran. See the [implementation record](../audits/core-crm-cms-database-implementation-record.md), D-145.

Still unobserved here: a deployment into the deferred Vercel `preview-database` custom environment (gated behind `PREVIEW_DATABASE_VERCEL_ENVIRONMENT_READY`), and preview queue contention under GitHub’s `queue: max`. Ordinary hosted pushes with pending SQL and Payload migrations, hosted `preview-database` database rehearsals on `release-preview` (including runs 46233708821, 46372091966, 46382422731, 46405406271, 46459276540 and 50699018334), the Site presentation sweep, proof-gated Inngest registration, and the Bun/Node runtime guard have now been observed through release 14. The [implementation record](../audits/core-crm-cms-database-implementation-record.md) gives the earlier decisions.

- Release 1 (22 November 2026, `e7045ac55`, run 45043933598) promoted all three apps after the first rebuild.
- Release 2 (23 November 2026, `c2c8e9173`, run 45136837286) applied the tenant and giving target changes.
- Release 3 (23 November 2026, `b907962cb`, run 45217733025).
- Release 4 (24 November 2026, `aac2b6c0f`, run 45313962525).
- Release 5 (24 November 2026, `ad804bd2c`, run 45389795829).
- Release 6 (25 November 2026, `142802b34`, run 45580217127): applied thirteen SQL migrations (`20261125010000` to `20261126010000`).
- Release 7 (28 November 2026, `b0eaaea17`, runs 46123681859 and 46126624727; D-311 to D-313, D-315): applied 36 SQL migrations (`20261126020000` to `20261127070100`) and the forward-only Payload migration `20261125_120829_clean_baseline`, exercised the Site presentation sweep and proof-gated Inngest registration (8 declared functions, 4 half-hour schedules), and verified 23 signed-in pages. Run 46123681859 also exposed the `supabase/setup-cli` Bun 1.3.10 downgrade failure (`SyntaxError: Export named 'argon2Sync' not found in module 'node:crypto'`) during the sweep; PR #2873 pinned Bun last and added the `--runtime` guard.
- Release 8 (29 November 2026, `bf45f6c62`, run 46195851423; D-328 to D-331): applied 10 SQL migrations (`20261127090000` to `20261127120200`), 0 Payload migrations, ran green in a single run with the `--runtime` guard, and verified 24 signed-in pages via Core sign-in.
- Release 9 (30 November 2026, `e422ba8cc`, run 46424949834; D-365, D-366): applied 10 SQL migrations (`20261128080000` to `20261129080000`, ledger head `20261129080000` / 216), 0 Payload migrations; went live with 13 route handlers returning an empty 500 on hosting (posts feeds broken for about seven hours until release 10), caught only by the signed-in check after release (21 pass, 2 fail, 1 info).
- Release 10 (1 December 2026, `992a0536e`, run 46505170775; D-368, D-369): 0 migrations, hosting hotfix (#2908) restoring the posts routes; verified 0 of 230 unauthenticated route 5xx answers and 22 pass, 1 flagged (designed `503 billing_unavailable`), 1 info on the signed-in check.
- Release 11 (15 December 2026, `a0425e0122`) applied 179 SQL migrations through `20270213010000` in run 49620791835. The staged admin build failed before promotion. A fresh dispatch (49623594962) found none pending and promoted all three apps.
- Release 12 (17 December 2026, `093a576c44`, run 50049704133) applied 21 SQL migrations through `20270243010000` and promoted all three apps.
- Release 13 (21 December 2026, `26b4bfb78c`, run 50723257244) applied five SQL migrations through `20270251010000` and promoted all three apps. Releases 11–13 kept Payload at `20261125_120829_clean_baseline` and logged job registration.
- [Release 14](../audits/core-crm-cms-database-implementation-record.md#release-14) (28 December 2026, `40e7203b72`, run 52399606808) applied 246 SQL migrations through `20270357366583`, kept the Payload head and promoted all three apps. Job registration succeeded.

Distinguish the still-unobserved items above from the following hosted proofs:

- Seen: the CMS role migration applied by hosted `postgres`, which holds
  CREATEROLE but is not a superuser. Proved first on Supabase's own Postgres
  image (17.11.0.004, `createrole_self_grant` empty): the earlier migration
  stopped at `ALTER SCHEMA cms OWNER TO cms_owner` with "must be able to SET
  ROLE", and this one applies, twice.
- Seen: Payload's migrations as `cms_owner` over `sslmode=verify-full` against
  `RELEASE_DATABASE_SSL_CA` through the session pooler. The pooler's
  certificate names `*.pooler.supabase.com` and chains through Supabase
  Intermediate 2021 CA to Supabase Root 2021 CA.
- Seen: `preflight`, `gates` and `record-heads` with `RELEASE_DATABASE_URL` at
  `sslmode=verify-full` and the CA from `RELEASE_DATABASE_SSL_CA` (review L6).
  A hosted reset under verify-full ran in 44991163443; the ordinary release of that time had no pending SQL (the release of 25 November 2026 had thirteen, above). The operator’s local TLS proof is separate (`wp16-hosted-proofs.md`, section 22).
- Seen: the pinned CLI reading the password from `PGPASSWORD` against the
  hosted pooler.
- Seen: signing in as a seeded login with `RELEASE_SEED_LOGIN_PASSWORD` after a
  rebuild. Supabase Auth accepts the Argon2id verifier and refuses the
  published password.
- Seen: detailed migration health on staged deployments and production domains returned the expected deployment ids, commit, project ref and heads. Without the bypass the public response contained status only.
- Seen: the dispatched first rebuild waited for approval and skipped deploy; the ordinary push skipped approval and ran both database and deploy. Run 50877000460 advanced development to `shared` on 28 December 2026. Rejection, fresh approval on an all-jobs rerun and refusal of an earlier attempt’s approval on a failed-jobs rerun remain unobserved here.
