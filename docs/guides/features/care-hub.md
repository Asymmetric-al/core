# Care Hub (Member Care)

The Care Hub is the Mission Control module for member care: contact history,
care goals and requirements, attention flags and private notes for
missionaries and other personnel. A sealed case holds what only its named
participants may read.

## Where it lives

| Layer               | Path                                                                                                                                                       |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Routes              | `apps/admin/app/(app)/care` (`/care`, `/care/directory`, `/care/directory/[id]`, `/care/cases/[id]`, `/care/settings`)                                     |
| UI, hooks, types    | `apps/admin/features/mission-control/care/` (`components/`, `hooks/use-care.ts`, `member-care.*.ts`)                                                       |
| API routes          | `apps/admin/app/api/admin/member-care/{activity,attention,dashboard,directory,goals,private-notes,requirements,thread,sealed-cases,emergency-access}`      |
| Reads               | `packages/api/src/reads/member-care.ts` (cached; directory capped at `MEMBER_CARE_DIRECTORY_LIMIT`, 250)                                                   |
| Commands and access | `packages/api/src/admin/member-care/` (`mutations.ts`, `private-notes.ts`, `route-helpers.ts`, `sealed-cases.ts`, `sealed-case.ts`, `emergency-access.ts`) |

## Rules that apply here

- Access: every member-care API route runs through `withOperation` with the
  `care.access` capability, so a staff role alone is not enough. Keep tenant
  scoping on every read and write.
- Writes go through the Zod schemas and commands in
  `packages/api/src/admin/member-care/mutations.ts`; route handlers only parse
  the request and call them.
- Attention priorities, upcoming birthdays and recent check-in counts are
  derived on the client from the loaded personnel data
  (`member-care.derived.ts`); they are not stored or sent anywhere.
- Date helpers (`daysSince`, `formatDate`) live in
  `apps/admin/features/mission-control/care/utils.ts`; reuse them rather than
  adding per-component date math.

## Sealed cases and emergency access

A sealed case belongs to one worker. Its records live in `private` tables that
no role can select. The screens reach them only through the guarded functions
of `20270357349000_al2899_sealed_care_cases.sql`; `docs/security/tenant-guard.md`
lists them. The request and answer schemas are in
`packages/database/sealed-care.ts`.

- **Who reads a case:** its live participants (`lead`, `counselor`, `carer`)
  who hold Member Care access now. Both conditions are checked at every read.
  Core refuses a case about the reader's own record for a login that is linked
  to the worker's record, and the emergency dialog says not to use it for one's
  own record.
- **Everyone else** gets the answer they would get if there were no case. Keep
  it so in pages, lists, details, errors, numbers, the CRM, search and
  `audit_logs`: no badge, count, "restricted" hint, different error or
  different status code. The list of open reviews is not part of this: a carer
  outside a case may see there that a colleague used emergency access, when and
  why. The worker, the case and a take-over do not appear.
- **Emergency access** is offered on every worker's page in the same words. It
  needs a reason and a fresh sign-in, and gives read access for 24 hours to the
  sealed cases that worker has at that moment. It stays in the review list
  until another person reviews it. A carer outside the cases gets one item for
  each use.
- **Notice of emergency access:** while a use waits for a review, the people who
  have it in their review list see a notice at the top of every Mission Control
  page except `/care`, where the list is. An open page asks once a minute while
  its tab is in view, and again when somebody comes back to it. The list goes to
  the people on the affected cases; if a case has nobody left, or there is no
  case, to the others with Member Care access. It never goes to the person who
  used the access, the worker concerned or an administrator without Member Care
  access. The notice says only that emergency access was used, in the same words
  for everybody, and the page keeps only yes or no. It cannot be dismissed and
  goes away with the review. Web Studio does not show it, and nobody is told
  outside Mission Control.
- **Take-over:** when the case has no lead left, the person with emergency
  access can take it over while the review of that access is still open. After
  the review they start emergency access again first. So every take-over is
  reviewed, and until then this person cannot change who is on the case or
  close it. A participant's review says whether they read of a take-over; when
  that has changed, nothing is settled and they read it again.
- **Sent twice:** the same words sent again from the same open form are stored
  once. The browser gives each note, case start and emergency start a request
  id and keeps it with the draft while the outcome is unknown and the words are
  the same. The database answers a repeat with what it saved the first time.
- **Asking again:** the sealed reads ask the server at every visit and whenever
  somebody comes back to the tab. A 401, 403 or 404 withdraws the data from the
  query cache through `withdrawOnRefusal`; the log and the people go with their
  case. What somebody wrote leaves the mutation cache when the answer is there.
- **Log:** a lead reads who opened and changed the case. The log holds no note
  text and is not part of `audit_logs`.
- **Telemetry:** addresses carry opaque ids only, and
  `packages/lib/monitoring/sentry-policy.ts` keeps the care addresses out of
  error reports. The one event for emergency access names the organization and
  nothing else.
