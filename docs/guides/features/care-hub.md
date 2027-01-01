# Care Hub (Member Care)

The Care Hub is the Mission Control module for member care: contact history,
care goals and requirements, attention flags and private notes for
missionaries and other personnel. A sealed case holds what only its named
participants may read.

## Where it lives

| Layer               | Path                                                                                                                                                                                      |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Routes              | `apps/admin/app/(app)/care` (`/care`, `/care/directory`, `/care/directory/[id]`, `/care/cases/[id]`, `/care/intakes/[id]`, `/care/settings`)                                              |
| UI, hooks, types    | `apps/admin/features/mission-control/care/` (`components/`, `hooks/use-care.ts`, `member-care.*.ts`)                                                                                      |
| API routes          | `apps/admin/app/api/admin/member-care/{activity,attention,dashboard,directory,goals,private-notes,requirements,thread,sealed-cases,case-files,emergency-access,intakes,receiving}`        |
| Reads               | `packages/api/src/reads/member-care.ts` (each read is recorded in the database; directory capped at 250)                                                                                  |
| Commands and access | `packages/api/src/admin/member-care/` (`mutations.ts`, `private-notes.ts`, `route-helpers.ts`, `sealed-cases.ts`, `sealed-case.ts`, `emergency-access.ts`, `intakes.ts`, `case-files.ts`) |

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
  have it in their review list see a notice on their Mission Control pages. It is
  below the header and scrolls with the page; in the full-screen editors of
  Email Studio and PDF Studio it is the last row. `/care` has no notice, because
  the list itself is there. An open page asks once a minute while its tab is in
  view, and again when somebody comes back to it; the list on `/care` does the
  same. The list goes to the people on the affected cases; if a case has nobody
  left, or there is no case, to the others with Member Care access. It never
  goes to the person who used the access, the worker concerned or an
  administrator without Member Care access. If nobody else with Member Care
  access can review it, nobody is told and the review waits until somebody can,
  so give at least two people Member Care access. The notice says only that
  emergency access was used, in the same words for everybody, and the page keeps
  only yes or no. It cannot be dismissed and goes away with the review. Web
  Studio does not show it, and nobody is told outside Mission Control.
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

## Files of a sealed case

The people on a sealed case can keep files with it. The records and the guarded
functions are in `20270357366686_al2899_case_files.sql`; the bytes are in the
private file store (`docs/security/private-files.md`).

- **Adding** is closed by default until Core can scan files for viruses. The
  page explains why to someone who could otherwise add a file. When adding
  is enabled, a participant can add a PDF, JPEG or PNG of at most 15 MB to an
  open case. Core currently checks only the type and size.
- **Opening:** the participants, and somebody with emergency access that covers
  the case. A file is always a download. Each opening is a line in the log of the
  case and nowhere else.
- **No removal:** nobody can change or remove a file once it is added. The dialog
  says so before the file is sent.
- **Names:** the name of a file stands on the case and in its log, which only
  its leads read. The file store does not know it.

## Conversations from Support

A staff member who may answer a Support conversation can hand it to Member Care
with **More actions > Transfer to Member Care & Seal**. The records and the
guarded functions are in `20270357366577_al2899_support_handover.sql`;
`docs/security/tenant-guard.md` describes them.

- **Move, not hide:** the command copies the whole conversation into the sealed
  record and deletes it from Support, so Support's lists, counts, search,
  reports and exports need no filter for it. A visit to the old address answers
  410 with a neutral sentence, and the open windows drop what they held. Support
  screens, messages, history and errors never say where the conversation went.
- **Moves of several conversations:** the record of such a move belongs to all of
  them. The transferred conversation's line goes into the sealed record with the
  reason, and the record in Support keeps the other lines and their reason. A
  move of this conversation alone leaves Support.
- **Who receives:** `/care/settings` names the people with Member Care access
  who receive conversations. With nobody named who has access now, the transfer
  is refused before anything changes.
- **Who reads:** everybody who receives. Once a sealed case was started from the
  conversation, the people of that case read it instead. Both need Member Care
  access at every read, and "Who can see this" lists them.
- **No receiver left:** conversations stay sealed. People with Member Care
  access see only how many wait, and can name somebody.
- **Never guess the worker:** the carer chooses the worker when they start a
  case. A conversation that is not about a worker stays as it is and can be
  closed.
- **Later replies** follow a sealed conversation, even after it closes, if
  they refer to that conversation alone. The address they came to does not
  change who reads them.
- **Email sent directly to Care** opens a separate intake if it refers to a
  sealed conversation and another conversation. The same happens if someone
  who wrote in an open sealed conversation writes again on the same subject
  or replies to a message Core does not know. Receiving carers can start a
  case or close the intake. A sender or subject alone cannot join two threads.
- **While Core fetches the email**, Support cannot see the sender or subject
  of mail from anyone who wrote in an open sealed conversation. Reply headers
  can arrive without text. Core keeps them through retries and protects replies
  to sealed conversations even when the writer is new. If no text arrives, the
  same references still decide where the mail belongs. Without a known thread,
  a failed fetch from a writer in an open sealed conversation goes to receiving
  carers as a separate intake. Other failed fetches stay visible to Support.
- **Other mail** follows the ordinary inbox rules. If the references point
  to several Support conversations, another inbox or an unknown message, it
  starts a new conversation in the selected inbox. If the address itself is
  unclear, Support can review it.
- **Closing** is refused while a new reply waits to be read.
- **Replies on their way:** a reply by email that still waits ends with the
  handover, so nothing leaves Support afterwards. If its call to the mail
  provider had begun, the sealed copy follows what the provider answers
  (`20270357366781`).
- **A request that Support recorded by phone or in person** (AL-1835) has no
  sender address. The page says how and when the person asked and how to reach
  them, as staff wrote it down.
- **Support replies** that were not sent, or came back, are marked: nothing
  shows that they reached the sender.
- **Files** are not carried over: Core keeps only their names and sizes. The
  conversation page says so.
