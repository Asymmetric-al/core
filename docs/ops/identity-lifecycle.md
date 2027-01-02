# Identity operations

[ADR-0239](../adr/0239-tenant-erasure-is-distinct-from-account-closure.md)
defines the scope of each operation. These are the database commands and
cleanup worker for WP10. Keep the controls unavailable until the entry points,
mail delivery, provider follow-up, alerts and restore checks are qualified.
Before accepting real erasure requests, verify the Release 12 retirement of
the legacy donor and missionary profile keys. Erasure removes the live
account links. It does not rewrite retired compatibility columns. A database
still holding those historical keys is ineligible for activation.

## Choose the operation

| Request                            | Authority                                                                         | Effect                                                                                                                                                                                                                                                                       |
| ---------------------------------- | --------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Erase a person at one organization | Tenant administrator with `people.erase`, fresh proof, a reason and a request key | Anonymize mutable Party and giving details, end links and active memberships here, withdraw controlled worker publications and request the applicable monthly stops. End a dedicated donor login for this organization. Keep shared logins and other organizations' records. |
| Close my account                   | Owner of the signed-in login with a code sent to that login's mailbox             | Close the profile, end its links and memberships and request stops on the person's own monthly gifts. Keep the organizations' Parties, posted records, and authorship keys.                                                                                                  |
| Lock a compromised login           | A different platform operator with MFA and a reason                               | Revoke the sessions and request an Auth ban. Keep the login and its history.                                                                                                                                                                                                 |

Move the last administrator's responsibilities first. A platform operator
must leave the operator list before closing their account. Ending sessions
prevents renewal. An issued access token can outlive the session, so the
database also blocks writes to a closed profile and refuses to link or
reactivate it. Every operator command also checks for a live session and
a login lock. After a lock the operator remains on the list for audit
purposes but cannot issue another command, even with a new session.

## Command boundary

Both erasure functions deny execution to signed-in users. Keep those grants
withheld until a separate activation migration. Before activation, recheck
drafts and superseded releases for protected names after erasure, confirm
the independent journal and demonstrate recovery of unresolved provider stops.
The database tests grant access only inside disposable transactions.

After activation, call `erase_person` from the administrator's session. Keep
the request key across retries. Review any household names in the result.
For a lock, use `lock_login` in the operator's own context. Never run either as
a database owner on behalf of a person.

The closure endpoints must get the user and session identities from verified
Auth state. Never accept either identifier from the browser. The service
calls `issue_closure_code` with the digest. Send a code only to the mailbox
returned for that request. A donor login's generated address cannot receive
mail. In that same session call `prove_closure_code` and then `close_account`.
A code lasts ten minutes. A new code supersedes the old one and five wrong
attempts end it. Keep the code, digest and address out of workflow events,
logs and operator messages.

A successful database command records work that the external services still
owe. Follow up immediately on each entry in `login_obligation_ids` for
erasure or on `login_obligation_id` for a closure or lock. Retrying an
erasure with the same key returns the same IDs.
Do not report a completed provider action on the strength of that response.

If a closure reports `account_changed` or erasure reports `donors_changed`,
the database rolled back the entire operation. Review the current links,
then retry the full command with the same request key or session while
the proof remains valid. Never issue a partial stop from the old selection.

## Interrupted work

The existing `workflow-dispatch-recovery-scan` schedule runs twice an hour.
It runs the identity sweep alongside dispatch recovery and sign-in maintenance. The sweep claims at most
eight login and image jobs for five minutes each. It retries deferred stops
separately. The recovery job logs only a fixed code if the sweep fails.

1. Use `identity_obligation_health()` through the authorized service to check
   open counts, age and attempts by kind. Check the latest cleanup run and
   the deployment's database version. Never export object paths or addresses
   to a monitoring service.
2. Restore connectivity or correct the deployment. Let the next sweep retry
   after the lease and backoff expire. Leave the ledger in place. Repeating
   an erasure or issuing another code cannot repair a provider outage.
3. Confirm Auth has soft-deleted or banned the login and no sessions remain.
   For a folder, the worker asks Postgres for up to 100 eligible object names
   and removes them through Storage. Postgres checks the original cutoff.
   More batches can remain, and a later upload must survive.
4. Verify the counts fall. Investigate any persistent open row, including an
   inaccessible object or a pending provider cancellation. Keep a provider
   stop open until the provider confirms it. Never hard-delete an Auth user,
   directly delete Storage metadata or edit the ledger to clear an alert.

## Pending monthly gifts

A signed-in monthly checkout can still be waiting for its first paid invoice
when the owner closes the login. The intake actor identifies that checkout
even before a donor exists. The retry job also checks for checkouts that
committed after the scan. The same email alone does not select a checkout.
Expect an open `stop_gift` until the subscription can be stopped or the
checkout is confirmed never to have started. A queued cancellation still
needs the provider worker and its confirmation.

Erasure also records pending monthly gifts started by the linked login
using the checkout actor at this organization. A later invoice can attach
the gift to a new giving record. Follow the saved gift ID through the stop.
Never match stops by mailbox or change the shared login at other organizations.

## Pages after erasure

Changing a release ID must never restore a withdrawn page. The erasure
records where a withdrawn release used a protected name, using references
to the retained text. The publish check compares the proposed content
against those passages even after the account links and names are gone.
Remove the identifying content before publishing a replacement. Do not
change the retained release, its withdrawal record or the erasure record.
Recheck these references before changing the text normalizer or the
retention policy for release bodies.

## Limits and recovery

`stop_old_gift` marks an older subscription that needs cancellation at its
provider. This worker does not claim those jobs. Verify their handling before
activation. The same applies to the operational alert path and the outside
recovery journal. Keep any restored environment offline until it has
reconciled erasures, closures, locks and gift stops with independent records.

Posted facts, historic authorship and withdrawn release bodies remain.
Erasure is irreversible. After any command has run, repair forward and keep
the guards. A database rollback cannot recover removed images or restore a
withdrawn publication. Rehearse on disposable data only.

Roll back the outside journal's identity migrations first: `20270357366953`,
then `20270357366952`, then `20270357366874` down to `20270357366870`. In another
order the older files remove tables and columns that the journal still uses.
