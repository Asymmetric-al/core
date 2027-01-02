# Worker identity access

Use Mission Control in the worker's organization. Keep legal names, locations,
photos, mailbox addresses and case details out of reasons, review notes,
tickets and monitoring. A reason explains the task. It can be read later.

## Decide who needs access

Open **Settings → Teams**. Under **Security clearance**, check the
number of people who hold clearance and the roles through which they hold it.
Administrators start with clearance. A member manager can remove it or grant
it to an existing staff role. Supply a reason and complete fresh verification.
Reload the counts and confirm the change in the audit log. A person can hold
clearance through more than one role or have a separate grant.

On the worker record choose **Check identity access**. A staff member can ask
for access to that worker for 1 to 365 days or until revoked. A different
person with clearance approves or declines. Check the worker, recipient and
duration before approving. End a grant when the task ends. A membership that
ends or stops being a staff assignment loses its grants. Restoring a membership
does not restore those grants.

Choose **Worker identity access** in your profile menu, or open **Settings →
Security**, to review requests and active grants across the organization. You need clearance for this view, even if you can manage members.
Check the safe worker label and record reference before deciding. A missing
label does not give permission to look up the legal name. If there are more
items than the queue shows, refresh it after completing the oldest items.

Use **Start 24-hour emergency access** only when review cannot wait. Explain
the immediate need and complete fresh verification. The start creates a review
item in the database. The application also sends a warning with the organization
ID to Sentry. A missing warning does not cancel the access. Check **Emergency
reviews** even if no warning arrived. End the grant as soon as possible.
A different person with clearance must review the use after it ends, check the
sensitive reads and record a review note. Expand the reads on that review to
check each reason and time for that grant. Use **Show older reads** until you
have examined all the pages. Expiry alone does not close the review.

## Verify access and follow up

A grant permits requesting the identity. Each opening requires its own reason.
The database checks the current staff assignment, role and grant, and records
the read before it returns the legal name, country and precise location.
A saved screen is no evidence of current access. After an interrupted change,
refresh the worker's access before repeating it.

The signed-in audit endpoint at `/api/admin/worker-clearance/audit` separates
security records from care records. Security Clearance does not confer Member
Care access. Neither an operator role nor a Support session grants clearance.
For the database permissions see [the grant record](../security/function-execute-grants/al-2687-worker-clearance.md).

Before using real identities, qualify the staff readers, real-photo route,
publication rules, monitoring delivery and recovery procedure. Use fixtures to
check an opening, a revocation during use, emergency expiry and a separate
reviewer. Check that alerts contain no identity details. The application
warning and review queue do not prove delivery to a named recipient.

## Recovery

Keep the audit history, ended grants and role decisions. The rollback refuses
once any of those exist. Repair forward on a used database. Before restoring
access after recovery, reconcile membership and grant revocations and every
outstanding emergency review against the independent record.
