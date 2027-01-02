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

## Set, open or remove a real photo

Staff who may restrict a worker's publication can choose **Set real photo** or
**Remove real photo** on the worker record. Each change needs a reason. This
right does not let them open the photo. Use a JPEG, PNG or WebP picture of 4 MB
or less. Location and camera details are removed before it is stored. Never put
a real photo in the media library, a post, a profile or a care note instead.

The photo appears under the legal name after **Show legal name**, to
people with clearance or a live grant for that worker. The identity and the
photo are two openings, so the sensitive reads show both. The photo's record
has the reason "Opened the real photo". Each time the browser loads the picture
is a new opening.

Only the picture itself is recorded. A request for its headers alone or for a
size that the photo does not have answers 404 and records nothing.

A replaced, removed or erased photo stops opening at once. Each cleanup marks
as deleted every real photo that no worker record uses and whose file record
last changed more than 24 hours ago. Replacing or removing a photo does not
change its file record, so the next cleanup can take a photo that was uploaded
more than a day before. The file is removed 35 days after it is marked. If a
change ends with an unknown outcome, reload the worker before you repeat it.

## Verify access and follow up

A grant permits requesting the identity. Each opening requires its own reason.
The database checks the current staff assignment, role and grant, and records
the read before it returns the legal name, country and precise location.
A saved screen is no evidence of current access. After an interrupted change,
refresh the worker's access before repeating it.

The signed-in audit endpoint at `/api/admin/worker-clearance/audit` separates
security records from care records. Security Clearance does not confer Member
Care access. Neither an operator role nor a Support session grants clearance.
For the database permissions see [the grant record](../security/function-execute-grants/al-2687-worker-clearance.md)
and [the real-photo record](../security/function-execute-grants/al-2687-restricted-real-photo.md).

Before using real identities, qualify the staff readers, real-photo route,
publication rules, monitoring delivery and recovery procedure. Use fixtures to
check an opening, a revocation during use, emergency expiry and a separate
reviewer. Check that alerts contain no identity details. The application
warning and review queue do not prove delivery to a named recipient.

## Recovery

Keep the audit history, ended grants and role decisions. The rollback refuses
once any of those exist. The real-photo rollback refuses while any worker's
photo or its file record exists. Repair forward on a used database. Before restoring
access after recovery, reconcile membership and grant revocations and every
outstanding emergency review against the independent record.
