# Resend Email Integration

Multi-tenant email sending through Resend. Each tenant connects its own Resend
API key and verified sending domain.

## Quick Start

### 1) Create a Resend API key

1. Open [Resend API Keys](https://resend.com/api-keys)
2. Create a key with at least **sending access**
3. Copy the key (starts with `re_`)

A key with sending access only cannot list domains. Its setting sends, but
inbound mail is held until the organization connects with a key that can list
domains ([Webhook Organization Resolution](#webhook-organization-resolution)).

### 2) Verify a domain in Resend

1. Open [Resend Domains](https://resend.com/domains)
2. Add your domain
3. Complete DNS verification
4. Use a `from` address on that verified domain

### 3) Connect from Admin

1. Go to `Settings -> Integrations -> Resend`
2. Enter API key, default from email, and sender name
3. Save connection and run **Send Test Email**

## Package Surface

The shared email package lives in `packages/email` and exports:

- `validateResendApiKey()`
- `sendEmail()`
- `sendTestEmail()`
- `createResendClient()`
- `RESEND_ERROR_CODES`

## API Endpoints

The admin integration UI now uses:

- `GET /api/email/connect` (hydrate persisted tenant state)
- `POST /api/email/connect`
- `DELETE /api/email/connect`
- `POST /api/email/test-send`
- `GET /api/email/templates`
- `POST /api/email/templates`
- `POST /api/email/templates/test-send`
- `POST /api/email/templates/[templateId]/test-send`
- `POST /api/email/assets/upload`
- `GET /api/email/receiving`
- `POST /api/email/receiving/key`
- `POST /api/email/receiving/check`
- `POST /api/email/receiving/change`
- `POST /api/email/receiving/domains/check`
- `POST /api/email/webhooks/resend`
- `POST /api/email/webhooks/resend/connection?id=<id>` (called by an
  organization's own Resend account)

`POST /api/email/connect` validates the API key with Resend and persists tenant
settings in `tenant_email_settings`. API keys are stored encrypted. A key that
was ever saved for receiving is refused with `422` before Resend is asked, there
and in the test sends: it may only read mail
([setting up a receiving connection](#setting-up-a-receiving-connection)). The
database asks the same once more while it saves, so two people who save the same
key for both uses at the same moment cannot pass each other.

The connect flow now fails fast when `defaultFromEmail` does not use one of the
account's exact verified Resend domains or subdomains. This prevents a
"connected but unsendable" state where the first failure would otherwise happen
later during `POST /api/email/test-send` or production delivery.

Successful connects also persist a sanitized validation snapshot
(`senderIdentities`, `domainAuthentication`, warnings, score, and derived
deliverability booleans). `GET /api/email/connect` now hydrates directly from
that stored snapshot instead of revalidating against Resend on every page load.
Legacy connected rows without a snapshot are treated conservatively:
`connected = true`, `sendReady = false`, and the admin UI asks the tenant to
reconnect once to refresh sender/domain metadata.

Deploy note: apply
`supabase/migrations/20260402100000_resend_validation_snapshot.sql` before, or
in the same rollout as, any app version that reads or writes
`tenant_email_settings.validation_snapshot`.

Disconnecting asks for a recent password. It ends receiving too, so the dialog
first shows what ends, and `DELETE /api/email/connect` carries what the person
saw. If that changed meanwhile, or a page from before this release sends
nothing, the answer is `409` and nothing ends. When the receiving details cannot
be read, the dialog says that all of receiving ends, and the request carries
`{"unreviewed": true}`. So a broken receiving setup never keeps anybody from
disconnecting.

When a tenant disconnects Resend, the stored default sender fields remain
available so the admin form can preserve the last known `from` address, sender
name, and reply-to email for the next reconnect flow.

`POST /api/email/test-send` can use either the explicit key sent by the client
or the tenant's stored encrypted key. It also re-checks that the chosen sender
address still matches a verified domain before attempting the provider send.
Before opening the delivery, the gateway prepares a test request for the active
organization administrator who asked. A supplied settings ID must belong to
that organization. A settings test can use a sender supplied for this call
before any settings have been saved. Template tests require a saved connection.
Each intentional test gets its own provider key.

Every test send then goes through the mail gateway
(`packages/api/src/email/gateway.ts`): it opens one `email_send_logs` record of
purpose `test_send` before the provider is called, so a test email is never
sent without its record. The record names the asking staff member as a `typed`
recipient and never holds the typed address, which lives only for the send.
When no record can be kept, or the consent read or the record's open fails
before the provider is called, the route answers 503
`delivery_records_unavailable` and sends nothing.

Test sends take the transactional consent rule, do-not-contact included: an address whose donor asked for no contact, or that is hard
suppressed in the organization (bounce, spam complaint, or a manual block), is
not mailed, and the route answers 422 with the reason (`consent_do_not_contact`
or `consent_suppressed`) so staff see why nothing was mailed. Marketing
opt-outs do not stop a test send, even of a campaign template. A typed
address is checked against every donor of the organization reachable at it,
by the donor's own address or through a login whose current address at the
identity provider has the same key, and any one of them that asked for no
contact refuses the send. The mail
schedule never takes up a `typed` record, since it cannot be rebuilt: a test
send the provider did not answer is reported as one that may still arrive,
its record stays open until it expires `unknown`, and the person sends again.
Eve's operator notices never go through an organization's connection. Core
sends none by email until it has a mail sender of its own
([Eve operator notifications](../operations/eve-operator-notifications.md)).
The purpose `operator_notification` stays for the records already written.

Sign-in links and their notices go through the same gateway, by
`packages/api/src/identity/auth-mail-store.ts`, under the organization's auth
sender. Each message is one `email_send_logs` record of its own purpose:
`auth_recovery`, `auth_registration`, `auth_sign_in`, `auth_invitation`,
`auth_address_change_current`, `auth_address_change_new`,
`auth_account_claim`, `auth_monthly_gift_proof`, `auth_account_address` and
`auth_account_closure` use source kind `auth_request`. The account-claim link adds the organization's giving history
to the account. The monthly gift proof link lets a donor show that a monthly
gift matched only by its email address is their own (AL-3339). Its mail names
the login and the issued link, and opens only while that proof is still open.
No screen sends it yet. The account address mail
(`packages/api/src/auth/account-address-request.ts`) carries no link to redeem,
only the address of the person's donor account at that organization. A person
asks for it on the shared donor address, and each organization where they have
a donor account sends its own. Its source is that donor membership. The account
closure mail (`packages/api/src/identity/account-closure/connection.ts`) carries
the one-time code that a person enters to close their own account (AL-2683). It
goes to the login's real mailbox. Its source is the person's own live membership
at the sending organization, and it opens only while that code is open. It sends
only while `ACCOUNT_CLOSURE_ENABLED` is on. The sign-in
mail carries one link and one code for the same issuance. A person asks for it
on an organization's own donor address, and that organization sends it. Its
recipient is `typed` and carries the issued link's id, because no login may be
known and the record must be the same for everyone. An
invitation names the stored invitation as its source. Recovery, registration, sign-in and the two
address-change links name their respective issued links. A refusal before
an address-change link is issued names the requesting membership. Each call
keeps its own nonce in the provider key, so two intentional mailings of one
invitation remain separate. The notice to the former address,
`auth_address_changed`, uses the applied change as both its source and the
stored part of its key. Recovery, registration, the account claim, the
monthly gift proof, the account address, the current address of a change and the notice name the
login. An invitation names the inviting staff member,
and the new address of a change the person asking, as `typed` recipients: the
address lives only for the send and no record, stored error text or log line
holds it. The mail schedule never takes up an auth record.

The person's own second confirmation of the same change reaches the notice's
one record. A notice whose call failed is sent once more, as a new record; a
sent notice is answered as it is. A notice still `submitting` gets no call
while its claim is under ten minutes old; after that, and while the request
is under 23 hours old, the claim takes it again and the gateway asks the
provider once more, under the record's own key and
with the same request (a changed request is refused as `request_changed`), and
the record ends as the provider answers. A repeat under the same key is how an
unanswered call becomes known without a second mail, and the notice tells the
old address that the sign-in address changed, so its delivery is worth the
extra request.

An invitation takes the transactional rule, do-not-contact included, over
every donor of the organization reachable at the address, by the donor's own
address or through a login whose current address at the identity provider
has the same `normalize_email` key. `public.login_ids_at_address`, which only
the service path may execute, answers those logins' ids and nothing else,
from the provider's own record rather than the profile's stored address, which
a change of sign-in e-mail leaves behind; the donors are then read inside the
organization. Every other auth message
refuses only on a hard suppression in the organization (bounce, spam
complaint, or a manual block). What a refusal leaves:

- An invitation refused before its link is issued leaves a `suppressed`
  record and the invitation row with no link. Both invite routes answer `201` with
  `delivery: "not-mailed"` and a `reason`: `do_not_contact`, `suppressed`, or
  `unavailable` when the mail could not be sent. The members screen and the
  worker record's invite dialog say which, in the alert that says nothing was
  mailed. Staff revoke it and invite again once the reason is gone; the new
  invitation is mailed.
- A change of sign-in e-mail refused at the current address leaves that
  record and sends nothing; one refused at the new address leaves that record
  and still mails the current one.
- Recovery, registration and sign-in refused before the link is issued leave no record:
  no login may be known yet, and a record never holds an address.
- Anything the gateway refuses or fails after the link is issued is a record
  like every other sender's.

`POST /api/email/webhooks/resend` verifies Svix signatures and keeps each event
under its verified `svix-id`, then sends every outbound event to
`mail_delivery_apply_event` and stores inbound metadata only under the one
organization that proved its recipient domain
([Webhook Organization Resolution](#webhook-organization-resolution)).

`POST /api/email/webhooks/resend/connection?id=<id>` takes the calls of an
organization's own Resend account
([The signed address of a receiving connection](#the-signed-address-of-a-receiving-connection)).

## Email Studio Template Sends

Email Studio stores templates in Asym tables and sends exported HTML/text through
the existing Resend service layer. React Email Editor is the editor runtime, but
it does not own delivery. The production path is:

```txt
email_templates/email_template_versions
  -> merge-tag validation and substitution
  -> sendEmail(...) in packages/email/resend.ts (deep module: packages/email/resend/send.ts)
  -> email_send_logs
  -> Resend webhook events
```

`POST /api/email/test-send` remains the generic Resend connection test.
Template-specific testing uses `POST /api/email/templates/test-send` for current
draft editor output or `POST /api/email/templates/[templateId]/test-send` for a
stored template. These routes send the actual edited HTML/text through the
same gateway as the connection test, open a `test_send` record with
`metadata.source = "email_studio_template_test_send"` before the call, and never
expose decrypted API keys to the client.

## Where to Change What

Use this map when extending behavior:

- Sending API/client surface:
  - `packages/email/resend.ts` — public barrel; keep importing from here
  - `packages/email/resend/send.ts` — Prepared message send and retries
  - `packages/email/resend/webhook.ts` — Resend webhook authority verification
  - `packages/email/resend/inbound.ts` — inbound retrieval (body is not in the webhook)
  - `packages/email/resend/validate.ts` — Tenant-owned Resend connection validation
  - `packages/email/resend/sdk.ts` — sole `new Resend(...)` construction
  - `packages/email/types.ts`
  - `packages/email/constants.ts`
- Tenant integration state + key management:
  - `packages/api/src/email/connect.ts`
  - `packages/api/src/email/settings-store.ts`
  - `packages/api/src/email/crypto.ts`
- Email Studio templates:
  - `packages/api/src/email/templates.ts`
  - `packages/api/src/email/template-store.ts`
  - `packages/api/src/email/template-test-send.ts`
  - `packages/api/src/email/assets.ts`
- Webhook ingestion and tenant resolution:
  - `packages/api/src/email/webhooks/resend.ts`
  - `packages/api/src/email/webhooks/mail-event.ts` — what an event says about
    sent mail, for both addresses
- The signed address of a receiving connection:
  - `packages/api/src/email/webhooks/resend-connection.ts` — the HTTP side
  - `packages/api/src/email/receiving/ingress.ts` — the signature and what
    happens to the event
  - `packages/email/resend/received.ts` — reading received mail
  - `packages/email/mail-origin.ts` — what a tested mail server wrote into the
    original
  - `packages/api/src/workflows/adapters/received-mail.ts` — reading one message
    with the receiving key
- Inbound retrieval and attachment handling:
  - `packages/api/src/email/webhooks/resend.ts`
  - `packages/email/resend.ts` (deep module: `packages/email/resend/inbound.ts`)
- Admin integration routes/UI wiring:
  - `apps/admin/app/api/email/connect/route.ts`
  - `apps/admin/app/api/email/test-send/route.ts`
  - `apps/admin/app/api/email/templates/**/route.ts`
  - `apps/admin/app/api/email/assets/upload/route.ts`
  - `apps/admin/app/api/email/webhooks/resend/route.ts`
  - `apps/admin/app/api/email/webhooks/resend/connection/route.ts`
  - `apps/admin/app/(app)/settings/integrations/resend/page.tsx`
  - `apps/admin/app/(app)/settings/integrations/resend/receiving/` — the card
    **Receiving mail**; `receiving-words.ts` decides what it says in which state
- Persistence/schema/types:
  - `supabase/migrations/20260402090000_resend_email_foundation_backfill.sql`
  - `supabase/migrations/20260402100000_resend_validation_snapshot.sql`
  - `supabase/migrations/20260426100000_resend_email_rls_grants.sql`
  - `supabase/migrations/20260511023547_email_studio_react_email_builder.sql`
  - `supabase/migrations/20260511024000_email_assets_storage_bucket.sql`
  - `packages/database/types/database.ts`
- Regression tests:
  - `tests/unit/packages/api/email/webhooks-resend.test.ts`
  - `tests/unit/packages/api/email/connect.test.ts`
  - `tests/unit/packages/api/email/test-send.test.ts`
  - `tests/unit/packages/api/email/templates.test.ts`
  - `tests/unit/packages/api/email/template-test-send.test.ts`
  - `tests/unit/packages/api/email/assets.test.ts`
  - `tests/unit/apps/admin/app/settings/integrations/resend/receiving-mail.test.tsx`
  - `tests/fixtures/base-ui-compliance/specs/receiving-mail.spec.ts` — the same
    page in a browser

## Environment Variables

Use these variables when wiring server-side defaults/webhooks:

- `RESEND_API_KEY` (required for webhook signature verification and retrieval of mail first stored by the webhook)
- `RESEND_WEBHOOK_SECRET` (required for webhook signature verification)
- `RESEND_ENCRYPTION_KEY` (required to encrypt/decrypt tenant API keys and
  receiving secrets at rest)
- `RESEND_ENCRYPTION_KEY_PREVIOUS` (optional; set only during a rotation: read,
  never written)

All four variables are server-only and are validated by `packages/env` for
protected deployments:

- `RESEND_API_KEY` must start with `re_`.
- `RESEND_WEBHOOK_SECRET` must start with `whsec_`.
- `RESEND_ENCRYPTION_KEY` must be at least 32 characters, and so must
  `RESEND_ENCRYPTION_KEY_PREVIOUS` when it is set. Rotate them with the runbook
  below.

Do not expose these as `NEXT_PUBLIC_*` variables or log their values.

## Sending Contract

Core sends to one bare mailbox. Its domain has two or more labels made of ASCII letters, digits or hyphens. An address such as `reader@bücher.de` is refused. Core does not convert the domain to Punycode.

The invitation and change-of-email entry points validate typed addresses with `typedMailbox`. It calls the same `isBareMailbox` check as both gateway paths. An invalid invitation recipient returns `unavailable` before link issuance. A change of email returns HTTP 400 and `EMAIL_CHANGE_INVALID` before password verification. The gateway returns `not_sent` with `recipient_invalid` and makes no provider call.

All production Resend sends must include a stable idempotency key. Use a
deterministic `<event-type>/<entity-id>` key for single sends and a
`batch-<event-type>/<batch-id>` key for future batch sends. Resend idempotency
keys expire after 24 hours and must be 256 characters or fewer.

Single email requests are capped at 50 recipients. Future campaign and bulk
delivery work must use explicit chunking/batching before calling Resend; batch
sends are limited to 100 email objects and do not support attachments or
scheduling.

### Mail whose text a person wrote

A newsletter copy or a Support reply cannot be made again from a template. It is
rendered once with `prepareEmail`, sealed with `freezeMail` and stored in
`private.mail_frozen_messages` in the same transaction as its mail record
(`20270357366540`). `freezeMail` adds the `asym_record` tag, by which the webhook
knows that an event has a mail record. `deliverFrozenMail`
([`frozen-mail.ts`](../../../packages/api/src/email/frozen-mail.ts)) is the only
code that sends it.

- Opening a message and claiming it both take the shared organization status lock.
  A suspended or closed organization cannot start a call. An unanswered earlier
  call still counts as uncertain when the organization stops.
- `mail_frozen_claim` checks the source, the recipient, the restrictions and the
  sender again and counts the call before it returns the sealed message. Anything
  that changed since the message was stored stops it. The mail record keeps the
  restrictions as they were at the open and at the last claim.
- A worker of another `VERCEL_ENV`, or one that does not hold the encryption key,
  cannot read the stored provider key or finds it blank, leaves a message that may
  still go as it is. It gets the code `other_environment` or `key_not_held`, and the
  message waits for a worker that can send it. It does end a message that may no
  longer go, because the deadline, the source, the recipient, the restrictions and
  the sender are checked first.
- `sendPreparedEmail` in [`prepared.ts`](../../../packages/email/resend/prepared.ts)
  makes the request itself, byte for byte as the Resend library would. The library
  hides the HTTP status, and it reports an answer it cannot read as a lost
  connection. One call is one request: a redirect is not followed.
- A provider key or a submission key that a header cannot carry unchanged ends the
  message as `failed` before any request, with the code `provider_key_unusable` or
  `submission_key_unusable`.
- An error from the provider counts only when the HTTP status, the status in the
  answer and the type are together one entry of `SEND_ERRORS`, which says what that
  error means for one message. No other error ends a message as `failed`.
- Three causes allow a follow-up with the same bytes and key. The connection can
  break or time out before the whole answer arrives, the provider can return its
  typed 500, or another request may still be running under that key. There are at
  most three calls in total. The wait is random up to five minutes after the first
  call and ten minutes after the second, within the time left. A valid
  `Retry-After` sets the minimum wait. If that wait cannot fit, the outcome stays
  `unknown`. An acceptance found later can still settle it.
- A definite rate or quota rejection ends this message. The record says `failed`
  if the provider rejected the first call and `unknown` if an earlier call might
  have succeeded. The worker does not issue a fresh key.
- `mail_frozen_due` selects due messages for the worker's environment and keys
  before taking a page. This includes the key named on an unchanged v2 sender
  credential. A changed sender still needs a claim to record why it stopped.
  Each organization gets a turn in order of its oldest eligible message.
  Listing skips expired messages without locking them. The ordinary sweep and
  a direct claim both keep a known refusal at expiry and record an uncertain
  call as `unknown`. The worker must still claim each record before sending.
- A worker that vanished, a refusal after a call without an answer, and any other
  answer end as `unknown`, and are never sent again. The code says why an answer
  does not count. For the first four, `error_message` on the mail record starts with
  the HTTP status:
  - `contradictory_provider_evidence`: the HTTP status and the answer disagree, or
    the answer holds a message id and an error, or a second error under `error`.
  - `malformed_or_missing_provider_code`: the answer is not a JSON object, uses a name
    twice in one object, gives its type or status in another form, or has no error type
    and no usable message id. `JSON.parse` keeps only the last of two equal names, so
    the adapter counts the names in the text itself.
  - `provider_contract_drift`: a known type at another status, or a type that does not
    say by itself what became of the message, such as `validation_error`.
  - `unknown_provider_code`: a type the list does not have.
  - `idempotency_payload_conflict`: the key was used for other bytes. The provider says
    so itself, with 409 `invalid_idempotent_request`.
- A message lives at most 23 hours. Its sealed text is cleared when its record
  ends; digests, versions and call counts stay.
- A class of message can be stored only when the database has its function
  `private.mail_source_<purpose>`. Today `support_reply`, `reply_mailbox_check`
  and `reply_route_check` have one, and their two switches are off.

### Support replies by email

While `SUPPORT_REPLY_SENDING_ENABLED` is not `true`, a reply is stored in Support
Hub and nobody gets an email. With it on, the old route
(`/conversations/[id]/replies`) refuses, so a page that was open since before
cannot store a reply that looks sent, and a reply goes out like this
(`20270357366781`,
[`reply-mail.ts`](../../../packages/api/src/admin/support-hub/reply-mail.ts)):

1. A reply answers the newest message that a person wrote. It answers automatic
   mail only when nobody wrote, and never a delivery report. The composer shows
   who the reply goes to: that message's own `Reply-To`, or its sender when it
   names none. The reply stops when that is more than one address, one that Core
   cannot compare with the blocked addresses, or one of the organization's own:
   an address that an inbox or the organization receives at, sends from or takes
   answers at, or that a saved route names. It also stops when nobody read the
   `Reply-To` of the message. The worker saves this address and the body in one
   transaction. A delayed attempt cannot replace the address after a newer
   dispatch takes over or after the body has been saved.
2. The words are kept as a private draft of one person, with a revision and the
   message they answer. The server fills the merge fields. It takes the donor's
   name from their own email while the conversation holds none. A field without a
   value, or a field in the address of a link, stops the reply. Each save answers
   what the finished email looks like and its digest, and says whether it still
   goes the way the composer showed before. When it does not, or when the words
   hold a field, the writer sees the finished email before they send it.
   The draft also keeps the address its writer saw. A newer message can come from
   somebody else and change the recipient. The composer then names both addresses
   and shows the finished email first, also after a reload or in another window. A
   newer message from the same address does not ask for that.
3. Sending names the draft, its revision, that digest and the address its writer
   confirmed. The reply is made again and stops when anything differs: a newer
   message from the donor or a colleague, another address, a changed sender or
   signature. The server compares the address itself, so a page that skips the
   check cannot send the words to somebody else.
4. One transaction takes the draft, writes the message into the conversation and
   stores the sealed email. It answers with IDs only, because the conversation may
   be with Member Care by the time that answer arrives. A repeat with the same
   draft, revision and digest answers the same reply. A repeat with another digest
   is refused.
5. The email leaves right after that. While a call may have reached the provider
   and nobody knows, the reply shows `sending`. The mail schedule takes up a reply
   that is due again (`listDueFrozenMail`), under the rules for
   [mail whose text a person wrote](#mail-whose-text-a-person-wrote), and its
   ordinary sweep ends one that ran out of time.
6. The provider's signed reports name the Message-ID of the reply. Core keeps it, so
   an answer that names only our reply finds the conversation, or its sealed copy
   when Member Care has it by then. The conversation may have moved: the worker
   first asks which inbox it is in now (`inbound_email_answered_inbox`) and goes by
   the address only when the answer names no single conversation.

Staff can be field workers too. One who goes by another name in public, or must
not be shown there, signs a reply with that public name or with none, and without
their own address or picture (`private.support_reply_author`). A reply that still
waits does not go out when that name changes.

Before the database takes a reply, and before each call to the provider, it checks
again that the organization is active and that the writer is still staff and an
active agent. It locks those rows, the link of the login and the public name first
(`private.hold_support_reply_author`). A change stored before that check stops the
reply. A change that comes later waits until the check is stored.

A reply can go out only when answers can come back: the inbox needs an address
whose domain the organization has proved for receiving
(`private.mail_return_address_proved`). A reply does not close or reopen a
conversation. A reply that never left, came back, or may not have arrived opens a
resolved one again, once. A complaint does not, because the message arrived.

Turn the switch on only when the release before this one is no longer one to go
back to. That release cannot read the states `delayed`, `not_sent`, `unknown` and
`suppressed`: one such reply hides its whole conversation there.

### Proving a mailbox outside Asym

An organization needs a mailbox that it reads outside Asym to test an address
whose mail comes to Asym. While `REPLY_CHECK_SENDING_ENABLED` is not `true`, no
such mailbox can be mailed. With it on, a check goes like this (`20270357366825`,
[`reply-mailbox.ts`](../../../packages/api/src/email/reply-mailbox.ts)):

1. A staff administrator who holds `system_messages.reply.manage` and proved the
   password again types the mailbox and a name for it. An address whose mail
   arrives in Asym is refused, because a code sent there proves nothing.
2. Core mails one code from the organization's default sender. The code is in the
   text of the mail only, never in its subject, its sender or a link. Core keeps a
   keyed digest that is bound to the organization, the check and the person, and
   never the code.
3. The same person types the code within 15 minutes, with the password proof still
   fresh, and has five tries. Another person's code does not work, so a mail that
   was forwarded proves nothing. A new code ends the one before, and the code of a
   mail that came back proves nothing either.
4. The proof is stored as a new version of that mailbox and never changed. It
   counts while the person who gave it is still such an administrator, until the
   provider reports that the mail with its code came back, or until mail to the
   mailbox arrives in Asym (`private.reply_mailbox_proof_problem`).

A person waits one minute before the next code. Core also limits codes for each
person, organization and address and in total, and tells the person only when the
next one may go. Operators hear of many addresses, many organizations or repeated
wrong codes through Sentry, which gets the organization's id and no address.

The mail carries `Auto-Submitted: auto-generated`. `freezeMail` adds that header to
the mail that checks an address. It stores no mail of another purpose that has it.

Such a mail can come back into Asym, for example because the mailbox passes its mail
on. The provider reports a Message-ID for every mail it sends, and Core keeps it for
the mail that checks an address (`private.reply_check_message_ids`), including
`newsletter_reply_check`. An incoming message of the same organization with that
Message-ID is that very mail. The database closes it in the transaction that stores
it (`private.close_reply_check_copy`), before staff, the router or a history can read
it, and keeps only that it came (`private.reply_check_copies`).

Every other message is a person's own message and stays, also when it quotes or
forwards the mail: a mail program gives it a new Message-ID. The database replaces
only a mailbox code in its subject and text with `[code removed]`
(`private.hide_reply_mailbox_code`). It never decides by the subject, the sender, a
quote or an attachment. A Message-ID counts only inside its organization: when the
mail of one organization reaches Support of another one, it is an ordinary message
there, without the mailbox code.

The evidence can't tell some things apart, so these stay ordinary messages:

- A newsletter code in a person's message. It is six digits, like any other number.
- A code inside an attachment. Core doesn't open it.
- A message with more than a thousand mailbox codes. No person quotes the mail that
  often, and replacing them all would keep the database busy.
- The mail itself, when a person or a rule sends it on as a new message, or when it
  arrives before the provider has reported its Message-ID and a conversation already
  has it.

### Proving a public address whose mail comes to Asym

An organization can keep a public address, such as its help address, and let its mail
come to Asym. Before that address may be switched on, one person proves that mail to it,
and an answer to it, really arrive (`20270357366827`,
[`reply-route.ts`](../../../packages/api/src/email/reply-route.ts)). The same switch,
`REPLY_CHECK_SENDING_ENABLED`, lets the test message leave.

1. A staff administrator who holds `system_messages.reply.manage` and proved the
   password again names the setup of the address and one of their own proved mailboxes.
   The check belongs to exactly that version of the setup, its inbox, its receiving
   address and its receiving connection.
2. Core mails one fixed test message to that mailbox, with the public address as its
   Reply-To. Nobody can choose its text, its sender or another recipient. The page shows a
   reference that starts with `TEST-`.
3. The person answers the test message, and writes one new message to the public address
   with only the reference as its subject. Both have to come from the same mailbox within
   24 hours. The answer has to be in the thread of the test message.
4. A staff administrator accepts, and names the person on the staff who reads what
   arrives. The proof is stored as a new version of the address and never changed. The
   address has to be switched on within seven days. After that the proof lasts until
   its receiving connection changes.

An address in use can be tested again in the same way. That is needed when the
organization connects another Resend account, because the earlier proof stops counting
then. A new test changes nothing about the proof that the address runs on.

A message counts only with the evidence of the receiving connection: the provider said
that it came to exactly the receiving address of this setup. Headers alone prove nothing.
While the original of a message isn't read yet, the message waits, at most until the test
ends. The page says when a message came late, looked automatic, went to another address,
came over another connection, or belongs to an earlier test, and it says what is still
missing. That the email service took the test message proves nothing either.

What this proves is the way that mail takes. It doesn't prove who wrote: a person who
knows the receiving address can write there directly and name the public address too.

Only the two messages of a check stay out of Support Hub, with the test message itself
when it comes back. A message that quotes the reference, or comes from somebody else, is
an ordinary message (`private.mail_reply_check_match`).

The page of an administrator uses these addresses under `/api/email/reply-destinations`
([`reply-destinations.ts`](../../../packages/api/src/email/reply-destinations.ts)): `GET`
for everything that is proved or under way, `mailbox-checks` and
`mailbox-checks/[id]/confirm` for a mailbox, `route-checks` and
`route-checks/[id]/accept` for a public address. Reading needs no fresh password.
Every change does.

### Saved Support routes

A saved route says which Support inbox gets the mail for an address, or for a
whole domain. A Support agent saves one for an email that waits
(`20270357366820`,
[`inbound-routes.ts`](../../../packages/api/src/admin/support-hub/inbound-routes.ts)).
An email waits while its review is open, and also when its last run gave up. A
save adds a route or uses the one that is there. It never moves a route to
another inbox. Only a tenant administrator does that, on the route itself.

`POST /api/admin/support-hub/inbound/routes` answers with a `status`. Every
answer but `saved` changes no route and lets no email go.

| `status`                | HTTP | Meaning                                                                                |
| ----------------------- | ---- | -------------------------------------------------------------------------------------- |
| `saved`                 | 200  | The route is there. An email that it settles is on its way.                            |
| `confirmation_required` | 409  | A route for a whole domain needs `domainDefaultConfirmed`.                             |
| `conflict`              | 409  | Another inbox already gets this mail. A tenant administrator also gets its `routeId`.  |
| `reserved`              | 409  | A guided Support address setup holds this address.                                     |
| `not_waiting`           | 409  | The email waits for no route, for example because a colleague settled it a moment ago. |

- `resumedPendingReviews` counts the other emails that went with the save: up to
  50, oldest first. `morePendingReviews: true` says that more wait. The job
  `support_route_resume` then lets the rest go, 50 at a time, and looks at the
  routes again each time. A route that was moved, turned off or deleted decides
  then, not the job.
- The same save again, after a lost answer, gives the same answer and sends
  nothing twice. It also does not start a run again that gave up. That is what
  `POST /api/admin/support-hub/inbound/retry` is for.
- A body that could not be fetched is fetched again.
- An email whose addresses lead to two inboxes stays in review.
- An unknown inbox, or one without an email address, is refused with 400.
- An email that is being judged while somebody saves its route follows that route.
- `saved` with `dispatch: "dead_letter"` is 409: the route is there, but the email
  could not be handed over and needs an operator.

`PATCH /api/admin/support-hub/inbound/routes/[routeId]` answers 409 and changes
nothing when one address would get two inboxes, or when a guided setup holds it.

While the organization is suspended the job waits, and emails stay in review. An
email that was already on its way comes back: the dispatch recovery scan sends it
again when the organization is active. When the organization is closed the job
ends.

## Consent & Suppression Enforcement (Outbound)

Resend does **not** manage a suppression list for transactional email, so the
application enforces its own consent before every outbound send. The single,
reusable, fail-closed gate is `evaluateEmailConsent()` in
[`packages/api/src/email/consent.ts`](../../../packages/api/src/email/consent.ts).
Call it (or a path that already does) before `sendEmail`.

### Enforcement model

Enforcement is **message-type aware**, matching the CAN-SPAM "transactional or
relationship" carve-out and this schema's own `EmailMessageType` +
`bypassListManagement` design. A donation receipt or a contribution-correction
notice is _transactional_; a campaign or appeal is _marketing_. A receipt is
stricter than other transactional mail: the accepted contract ("Phase 3
Cross-channel Consent Gates Recipient Delivery") also stops it for
`do_not_email`.

| Signal (per recipient)                      | Blocks marketing | Blocks a receipt | Blocks other transactional |
| ------------------------------------------- | :--------------: | :--------------: | :------------------------: |
| donor `do_not_contact` (all channels)       |        ✔         |        ✔         |             ✔              |
| suppression `bounce` (dead address)         |        ✔         |        ✔         |             ✔              |
| suppression `spam` (complaint)              |        ✔         |        ✔         |             ✔              |
| suppression `manual` (admin/provider block) |        ✔         |        ✔         |             ✔              |
| donor `do_not_email` (email opt-out)        |        ✔         |        ✔         |             ✘              |
| suppression `unsubscribe` with no list      |        ✔         |        ✘         |             ✘              |
| suppression `unsubscribe` from one list     |  that list only  |        ✘         |             ✘              |

When several apply, the recorded reason is the first of do-not-contact, a hard
suppression, then do-not-email. The gateway tells the gate that a mail is a
receipt from its purpose: `receipt` (the first receipt, a resend and a reissue)
and `updated_receipt` (the retired corrected receipt).

The donor's own "News and appeals" switch in the donor portal records an opt-out
with no list, not `do_not_email`: turning it off writes one `unsubscribe` row
(`source = 'user'`) for the donor's address, and the choice stops no receipt.
Turning it on removes that row and also sets `do_not_email` to false; it leaves
every other suppression and `do_not_contact`. The switch shows off while either
fact holds, and the page says that receipts are not emailed only while
`do_not_email` is set. `public.update_donor_portal_profile` writes the choice and
`public.donor_own_news_opt_out` answers the donor with yes or no.

Both take the address from `private.donor_mail_key`, which chooses as the receipt
sender does: the address on the donor record, else the sign-in address of the one
login linked to the Party. With neither, the choice is refused. The opt-out
belongs to the address, so a login address and a donor record with the same
mailbox share it.

A finished change of sign-in e-mail carries the opt-outs over. In each organization
where the login is the only one linked to a donor whose record has no address that
can be mailed, `private.carry_news_opt_outs` copies every `unsubscribe` row, with
and without a list, from the old sign-in address to the new one, in the transaction
that marks the change applied. A bounce, a complaint and a manual block stay with
the old mailbox. The old rows stay too, because another record can share that
mailbox. No screen changes the address of an existing donor record today; code that
comes to do so must carry the opt-out over.

Until `20270319020000` the switch stored "off" as `do_not_email`, while its page
said that receipts always arrive. That migration converted those choices: each
flagged donor with a linked login and a usable address got the opt-out with no
list, and the flag was cleared. Other flagged donors kept the flag. Nothing in
the application sets `do_not_email` any more.

A list is an `email_suppression_groups` row, named by `email_suppressions.group_id`.
A marketing message says which list it is sent to in `suppressionGroupId`. An
opt-out from another list lets it through only when both lists exist in the
organization. A message that names no list, or a list the organization does not
have, is stopped by every opt-out of the address. "Stop all marketing" is an
opt-out with no list, and so is an older or imported opt-out whose list is not
known. Deleting a list clears it from its opt-outs, which then stop all
marketing; the delete is refused while an address on that list already holds an
opt-out with no list. Two lists that one address left cannot both be deleted,
because each delete would leave it an opt-out with no list. No application code
writes a list opt-out yet, and no marketing sender exists. The mail gateway judges
every mail as transactional, so the first news sender must have its mail judged as
marketing; otherwise no opt-out from news stops it. It must also send to the
address that `private.donor_mail_key` gives, because a donor's opt-out is on that
address.

Rationale: an `unsubscribe` row is an opt-out from news or from one list, a
different fact from `do_not_email`, a bounce, a complaint or a manual block, so
it stops no receipt. The accepted contract names `email_suppressions` and keeps
unsubscribe, bounce and complaint as distinct `suppression_type` values "rather
than interchangeable consent verdicts"
([Suppression / Unsubscribe / Bounce / Complaint](../../../openspec/contracts/outbound-communications.md)),
so the gate honours each row by its type. A global `do_not_contact`, a hard bounce, or a spam complaint stops
all transactional mail — the last two also protect deliverability and honor
Resend's terms. A donor can still download their own receipt whatever stops
the email, because a download is not contact. Because one address can carry both an `unsubscribe`
and a `bounce`, the gate reads **all** suppression rows for the address, not
just one. An address with more than 150 rows stops every send, because the gate
cannot tell what it did not read; `private.member_invitation_handoff_allowed`
and `public.staff_receipt_delivery_states` use the same limit. PostgreSQL derives the suppression key from the original recipient field with
`public.mail_suppression_key`. The webhook, row trigger, migration and consent
lookup use that same function. The key folds case with the database's ICU `en-US` collation: ASCII and
non-ASCII letters lowercase by ICU `en-US` rules (for example, `É` matches `é`,
whereas Turkish `İ` lowers to `i` plus a combining dot above so `İ@…` does not
match `i@…`). A missing key stops the send before the provider call.

Before promotion, the first event-path migration locks the suppression table and rewrites every readable historical row. Equal keys merge only within one organization and suppression type. A five-second lock timeout or a failed write rolls back the migration. The later privacy scrub cleans old reason text. The Release query counts retained unreadable addresses separately so they cannot consume later scrub passes.

Run the release query after migration. The database push does not display counts returned by SELECT. If `unreadable` is above zero, review the matching rows in an owner session:

```sql
SELECT id, tenant_id, suppression_type, email
FROM public.email_suppressions
WHERE public.mail_suppression_key(email) IS NULL
ORDER BY tenant_id, id;
```

A Unicode-letter domain, a malformed mailbox or an unsupported compatibility spelling can have no key. Such a row blocks no address the gateway can send to. The operator decides whether to retain or delete each row.

If PostgreSQL reports a version change for the ICU collation after an upgrade, the owner refreshes the version and rebuilds stored keys with writers serialized. Run this in an interactive owner session to see the rewritten, merged and unreadable counts:

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.email_suppressions IN SHARE ROW EXCLUSIVE MODE;
ALTER COLLATION private.mail_legacy_star REFRESH VERSION;
REINDEX INDEX public.mail_scrub_suppressions;
SELECT private.mail_suppressions_normalize();
COMMIT;
```

### Fail-closed

`evaluateEmailConsent()` **throws** if consent cannot be determined (a lookup
error). Callers must not send when consent is unverifiable; a thrown error keeps
the send retryable rather than permanently marking a recipient suppressed. An
unrecognized message type is treated as marketing (stricter).

### Corrections and receipts

The correction and its receipt decision commit together. Retrying the same correction key uses that decision, even if the ordinary receipt has since gone out. For older corrections, an existing snapshot or dated delivery record may establish the outcome. An unresolved decision requires staff review before any new mail.

A replacement by email or PDF withholds an unsubmitted original. Before submitting a corrected email, the gateway checks its version and refund eligibility under lock. A refund before the first receipt goes out ends a waiting replacement. A provider call already in flight may still arrive. Its answer stays with that attempt, and the gift keeps its newer delivery pointer.

A worker-publication restriction queues a new receipt version when frozen designations or the permission recorded on a private file are stale. Staff and donor downloads remain held until the safe file is ready. The file schedule waits 30 minutes between render failures and parks the third failure. Rendering and download do not send mail.

An ordinary public rename preserves the name approved for the receipt. The mail schedule may submit one safe reissue for a gift with no prior acceptance or uncertain attempt. If an applied correction has no verified PDF, the schedule records one “Not sent” delivery and gift detail explains that the corrected PDF is pending. A previously accepted receipt needs a reviewed linked resend. A receipt manager with an active staff assignment can authorize one resend of an unknown delivery after personally inspecting a provider case that confirms non-delivery at the exact message ID or submission key. The database checks stored provider events itself. It records the manager, timestamp and reference privately. Silence, elapsed time or a donor report alone leave the outcome unknown. The original delivery history remains intact; later acceptance before the new claim cancels the copy.

The receipt-file schedule runs every 30 minutes. Each database call gives historical discovery 3.5 seconds, leaving time within the five-second budget for file work. With a renderer, the schedule claims one file at a time and starts no new one after 180 seconds. Each claim goes to the organization that has had the fewest files in this run, so an organization with a backlog does not hold back the others. Ten failed renders in a row end the run, so a provider that is down uses one attempt of ten files at most. The result reports how many files are still due and how old the oldest is; receipts that have no file row yet are not counted, and the first claim of a run makes up to 200 such rows. Without a renderer, the schedule makes a single hold call that can prepare up to ten safe versions.

Requests to the PDF provider stay one at a time. The 180 seconds in each half hour, the three attempts per file and the 30 minutes between them limit how many there are; a file that is already stored is never rendered again.

A local PostgreSQL 17 benchmark started with 24,032 versions, including 24,000 ready worker PDFs, half newly restricted. Ten one-file claims examined all 24,032 versions and prepared ten successors in 18.953 seconds of database time. The longest claim took 3.728 seconds. Starting from the same backlog, one hold call examined 4,454 versions and prepared ten successors in 3.878 seconds. These measurements exclude PDF rendering and vary with the stored gifts and database load.

Run this as the migration owner to see how much historical discovery and file preparation remain:

```sql
SELECT
  (SELECT count(*) FROM public.gift_receipt_facts f
   WHERE NOT r.finished AND f.id <= r.ceiling
     AND (r.last_id IS NULL OR f.id > r.last_id)) AS unexamined_versions,
  (SELECT count(*) FROM private.receipt_reissues WHERE completed_at IS NULL) AS pending_reissues,
  (SELECT count(*) FROM public.gift_receipt_facts f
   WHERE f.fact_reason = 'worker_restricted'
     AND NOT EXISTS (
       SELECT 1 FROM public.gift_receipt_facts newer
        WHERE (newer.tenant_id, newer.posted_gift_id) = (f.tenant_id, f.posted_gift_id)
          AND newer.facts_version > f.facts_version
     )
     AND NOT EXISTS (
       SELECT 1 FROM public.gift_receipt_files file
        WHERE (file.tenant_id, file.facts_id) = (f.tenant_id, f.id)
          AND file.status = 'ready'
     )) AS pending_successor_files
FROM private.receipt_reissue_rollout r
WHERE r.singleton;
```

Before rolling back the receipt migration, redeploy or drain every application using the newer receipt functions. Keep `private.receipt_reissues`, `private.receipt_reissue_rollout`, and `private.receipt_resend_authorizations` whenever they hold queued reissues, issued receipt versions, or non-delivery resend-authorization or reconciliation evidence; draining writers does not replace this retention rule, and the migration's inline rollback aborts whenever retained work or evidence is present. Do not run any `DROP TABLE` statement from the migration's rollback block until an operator explicitly confirms all three tables are empty—or, if only a rollout cursor row remains in `private.receipt_reissue_rollout`, verifies zero open reissues in `private.receipt_reissues` and zero authorization evidence rows in `private.receipt_resend_authorizations` and records explicit approval from the owning finance or operations lead to discard the remaining rollout cursor. Restore the previous snapshot and latest-attempt function definitions together, including their original owners and EXECUTE grants. The previous snapshot reader still calls the helper. Deploy the reader that recognizes a withheld refund before enabling that database response on older application instances. A corrected receipt still goes to a donor who already received the original. For a first receipt or its replacement, a full refund on the donation is sufficient even while staging is catching up.

### Audit trail

When a send is skipped, a system-actor audit event is written via
`logSystemAuditEvent()` (action `email_send_suppressed`, `audit_logs.user_id`
is null for these). Path-specific bookkeeping also records it: donation receipts
set `staged_gifts.receipt_status = 'suppressed'`; correction notices log a
`suppressed` `contribution_notification_events` row and raise a follow-up task.

### Gated paths (today)

- `sendStagedGiftReceipt` — donation receipts (transactional, and stopped by
  `do_not_email` too). Staff can send a stopped receipt again once the donor's
  block is gone.
- `sendContributionCorrectionNotification` — correction notices (transactional);
  the Supabase adapter (`notifications/store.ts`) injects the gate.
- `template-test-send` and the Resend connection test (`test-send.ts`) — both
  through `deliverTestSend` (`test-send-mail.ts`): the transactional rule,
  do-not-contact included, whatever the template's message type, checked
  against every donor reachable at the typed address. A refusal answers
  `422 consent_*`. When the admin client is unavailable, or the consent read
  or the record's open fails, the route answers
  `503 delivery_records_unavailable` and sends nothing.
- Sign-in links and notices (`packages/api/src/identity/auth-mail-store.ts`):
  invitations take the transactional rule, do-not-contact included, over every
  donor reachable at the address; recovery, registration, sign-in, a change of sign-in
  e-mail and its notice refuse on hard suppressions only.

### Not yet gated (must gate when built)

- The `notification_queue` and `contribution_approval_notifications` tables have
  **no email consumer/worker yet**. Any future consumer must call
  `evaluateEmailConsent()` before sending.
- Campaign/marketing sends do not exist yet. When added they must pass
  `messageType: "marketing"` and the list they are sent to as
  `suppressionGroupId`. Without a list, every opt-out stops them.

## Error Codes

Common result codes from the email package:

- `invalid_api_key`
- `unauthorized`
- `forbidden`
- `rate_limited`
- `conflict`
- `validation_error`
- `sender_not_verified`
- `webhook_signature_invalid`
- `server_error`

## Persistence Foundation

The Resend hardening pass adds foundational tables for analytics/compliance:

- `tenant_email_settings`
- `email_send_logs`
- `email_events`
- `email_suppression_groups`
- `email_suppressions`
- `email_inbound_messages`

These tables are server-only. RLS is enabled, `anon` and `authenticated` grants
are revoked, and the service role is granted table access, except that it only
reads `email_suppressions` and `email_events` (`20261218010100`). Application
code must continue to access these tables only through server-side `@asym/api`
handlers using the Supabase admin client. One exception: signed-in staff read
which received messages exist and what became of each, never the sender,
subject, recipients, headers or text
([tenant guard](../../security/tenant-guard.md)). `email_events` is
written only by `mail_delivery_apply_event`. `email_suppressions` is written by
that function and, for a donor's own news choice, by
`update_donor_portal_profile`. An inbound message is stored only by
`mail_inbound_store` and, for an organization that receives through its own
Resend account, by `mail_receiving_store`. All four run as their owner.

## Webhook Organization Resolution

`POST /api/email/webhooks/resend` never takes an organization from the event:
not from its payload, its metadata or its tags. A signed event whose type does
not start with `email.`, such as a domain or contact event, is not about mail:
it is answered `200` with `ignored: true` and nothing is stored.

- Every outbound event (`email.sent`, `email.delivered`, `email.bounced` and the
  rest) goes to `mail_delivery_apply_event`. It finds the delivery record that
  carries the event's message, whatever its purpose, and writes in that
  record's organization
  ([Webhook Events for Delivery Records](#webhook-events-for-delivery-records)).
  An event with no message id, or whose message no record carries, is held.
- For a new received message, `mail_inbound_store` reads all visible recipient
  domains and connected sender settings in one PostgreSQL snapshot. Exactly
  one organization must have a verified sender domain matching a recipient.
  No connected match, only unproved matches, or multiple proved matches
  produce `inbound_no_organization`, `inbound_domain_unproved`, or
  `inbound_many_organizations`, respectively. A missing provider message ID
  produces `no_message`. Resend receives HTTP 200 for a recorded hold.
- A signed webhook replay uses the owner of the stored provider email ID,
  even after that organization disconnects or another acquires the domain.
  It requests the same workflow dispatch. This recovers a message whose
  storage succeeded before its first dispatch ledger write failed. The
  original recipients, content and owner stay on the row. A stored conflict
  for a different event remains available to the operator.
- If the first ledger write failed and no webhook retry arrives, the scheduled
  dispatch recovery scan first handles its ordinary due requests, then reads
  the oldest 25 owned messages without an initial dispatch request. It reads
  only identifiers. With healthy ticks every 30 minutes, a message with N
  older unlinked messages is reached within `ceil((N + 1) / 25)` ticks,
  plus the time to finish the last tick. A held envelope has no assigned owner.
  Creating the request links it to the inbox row in the same transaction. The
  request must survive as long as the message does. A transaction removing
  both may delete them in either order.
  Recovery and live handlers share a five-minute work claim, recheck the ledger
  under that claim, and send the same Inngest event ID on a retry after an
  interrupted acknowledgement. A webhook that finds the claim held returns
  `pending` for the recorded handoff.
- The recipients are the `to`, `cc` and `bcc` addresses the event shows. Resend
  sends no envelope recipient: its `received_for` is read from the `for` clause
  of the message's `Received` headers
  ([received emails](https://resend.com/docs/webhooks/emails/received)), which
  any earlier hop can write, so it is no more authority than the visible
  headers
  ([ADR 0025](../../features/support-hub/docs/adr/0025-equal-path-qualified-support-inbox-setup.md)).
  A message whose only recipient on a proved domain is a blind copy the event
  does not show is held, not guessed.
- A failed lookup of the sender domains, unavailable admin access, or a failed
  call of the function answers `503` so that Resend retries. A persistence
  failure answers `503` with `webhook_persistence_failed` and a correlation id;
  database context is logged server-side only.

### Setting up a receiving connection

An organization that wants to receive mail through its own Resend account
(AL-1806) saves a second key there, the receiving key. Resend has no key that
only reads received mail, so this one has full access. Asym uses it only to
read. It is stored sealed, apart from the sending key, and no answer shows more
of it than its last four characters. A key that was ever saved for receiving
never sends, also after it was replaced or removed.

An administrator does this under `Settings -> Integrations -> Resend`, in the
card **Receiving mail**. The card names the next step:

1. Save a second Resend key with **full access**. The page checks it at once.
2. Create a webhook at Resend with the address and the events the page shows.
   Check again.
3. Turn on receiving for a domain at Resend, check again, and add the DNS
   records the page then shows. It shows them only once mail would arrive.
4. Move a domain whose mail comes in at the shared address today. Every other
   domain moves by itself.

In a release that has not tested Resend's mail servers the page stops after the
first step and says so (`source_unqualified`). A finding about a domain counts
for a day. After that the page calls the check old, and mail comes in as before.

| Request                                   | What it does                                                                                                                                                                 | Who                                          |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `GET /api/email/receiving`                | Shows the state and its reason, the findings of the last checks, the signed address, the domains with their DNS records, and how many messages wait. It asks Resend nothing. | Tenant administrator                         |
| `POST /api/email/receiving/key`           | Saves a new key. The key in use goes on until a check proves the new one.                                                                                                    | Tenant administrator, with a recent password |
| `POST /api/email/receiving/check`         | Asks Resend about the account, the signed address and the domains, and records what it finds.                                                                                | Tenant administrator                         |
| `POST /api/email/receiving/change`        | Makes one of the changes below.                                                                                                                                              | Tenant administrator, with a recent password |
| `POST /api/email/receiving/domains/check` | Checks one domain of a proved account.                                                                                                                                       | Tenant administrator                         |

The four requests that are not `GET` answer `200` with an `outcome`. `changed`
means that somebody changed the connection meanwhile: read the state again.
`off` means that `RESEND_RECEIVING_ENABLED` is not `true`. The state can be read
and receiving can be paused, stopped and removed while it is off.

| `change`       | What it does                                                                                                                                                                                                                                                 |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pause`        | Nothing is read with the key. Mail still arrives and waits.                                                                                                                                                                                                  |
| `resume`       | Reading goes on, and the time since the pause is looked up. After `stop_secrets` it answers `not_ready` until everything is complete again.                                                                                                                  |
| `stop_secrets` | For a key that somebody else may have. All keys and signing secrets of the connection end at once and can never be saved here again. The signed address takes nothing until a new key is saved, the signing secret is changed at Resend and a check is good. |
| `cancel_key`   | Drops a key that waits for its proof. The one in use goes on.                                                                                                                                                                                                |
| `move_domain`  | From now on the mail of this domain comes in at the signed address only, for good. A domain the shared address does not serve moves by itself once it is ready.                                                                                              |
| `remove`       | Ends receiving and erases the keys and secrets. A key saved later begins a new connection with a new signed address.                                                                                                                                         |

A check first proves that the receiving key belongs to the account that sends.
It asks with the receiving key for a message that went out with the saved
sending key in the last seven days: a newsletter, a Support reply or a test mail
with the saved key, which carries `connection_key` in `email_send_logs.metadata`
for this. While the sending key stays the same, the signed address it found
before is proof enough, and a proved key stays proved. Only then does it read
the webhooks and the domains of the account. It takes the signing secret of the
signed address from Resend, so nobody has to copy it.

It changes nothing at Resend, sends at most one request every 400 milliseconds
and stops after 30 seconds. It reads up to 1,000 webhooks and 5,000 domains, and
the details of up to 20 domains that can receive. A list it cannot read to its
end counts as `unavailable`, and what was known before stays. A check needs ten
seconds after the one before (`wait`). Saving the sender again checks receiving
by itself.

The state is `ready`, `paused` or `unproved`. `reason` names the first thing
that is missing:

| `reason`             | Meaning                                                                                                                                                                                       |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `disconnected`       | The organization has no Resend connection for sending.                                                                                                                                        |
| `no_key`             | No receiving key is saved.                                                                                                                                                                    |
| `paused`             | An administrator paused reading or stopped the key; `pausedReason` says which.                                                                                                                |
| `key_unproved`       | No check has proved the key. `account.outcome` says why. After `no_recent_message`, send a test mail with the saved key and check again.                                                      |
| `account_changed`    | The sender was saved again since the proof. Check again. Mail still arrives.                                                                                                                  |
| `source_unqualified` | This release has not tested how Resend marks arriving mail, so nobody is shown a signed address. Only a migration changes this.                                                               |
| `events_missing`     | The signed address does not report all eight events: received, sent, delayed, delivered, failed, bounced, suppressed and complained. `address.missingEvents` names the ones to add at Resend. |
| `no_signed_address`  | Resend has no enabled webhook for the signed address, has several, or uses a signing secret that was stopped; `address.outcome` says which. Or Asym has no public address of its own.         |

### The signed address of a receiving connection

An organization that receives mail through its own Resend account (AL-1806) has
an address of its own there:
`/api/email/webhooks/resend/connection?id=<id>`. Its account sends every event
to it, for received and for sent mail. The connection behind the id decides the
organization, before the body is parsed. Nothing in the event does.

It takes a call only with a signature by one of the signing secrets stored for
that connection. While a new secret replaces an old one, both count for 24
hours, as at Resend. An unknown id, a closed connection and a wrong signature
get the same answer, `401` with `call_refused`.

| Answer                               | Meaning                                                                                                                                                             |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `200` `stored`                       | The message is stored for the organization, or was before, and its work is recorded.                                                                                |
| `200` `applied`                      | The event counts for the delivery record of a message this organization sent.                                                                                       |
| `200` `held`                         | The event is on hold: the message names another organization's domain, the event cannot be read or stored, or its delivery record did not come within twelve hours. |
| `200` `left_to_the_shared_address`   | The receiving key cannot read now, and the message is for the domain the shared address serves. That address takes it.                                              |
| `200` `ignored`                      | The body is no event, or the event is not about mail, or it is about mail that did not go out through Asym.                                                         |
| `503` `mail_record_not_found`        | A marked message has no delivery record yet. Resend tries again.                                                                                                    |
| `503` `workflow_dispatch_unrecorded` | The message is stored, but its work is not recorded. Resend tries again.                                                                                            |
| `503` `receiving_secret_unopened`    | This server cannot open the stored signing secret. Check `RESEND_ENCRYPTION_KEY`.                                                                                   |
| `503` `receiving_failed`             | The database did not answer.                                                                                                                                        |
| `503` `receiving_off`                | `RESEND_RECEIVING_ENABLED` is not `true`.                                                                                                                           |

A call is at most 1 MiB. Resend keeps asking for about 27 hours, so a short
outage loses nothing. What an event says is stored without half characters and
without NUL. If the database still refuses it, the event goes on hold without
its words; one about sent mail does so only when it carries Asym's mark. The
next look-up of the account finds a received message again.

### Reading a message of a receiving connection

The inbound job reads such a message with the receiving key of its connection,
and never falls back to a sending key. The database hands out the key for that
one message, or says why no key may read it. A message that came in at the
shared address is read as before.

In one step the job takes the message, counts its files up to the last page and
reads the head of the original. It records the files first, then the mailbox and
the sender's domain that a tested mail server wrote into the original, and the
words last. While the release trusts no mail server, it does not ask for the
original. If the original lies on a host the release has not tested, the job
does not go there and logs only the host.

Only a migration adds a mail server the release trusts, to
`private.mail_receiving_sources`. Add none for the mailbox before Support routes
a message by the recorded mailbox. Until then a message goes where its visible
recipients point, as at the shared address.

An answer counts only when it is complete and about this message. The files
count only when Resend lists as many as the message names. A message with
nothing but files or a subject is complete: it is stored with an empty text and
goes to Support Hub.

If the message names several different messages it answers, all of them are kept
as references, so that an answer to a sealed conversation is not taken for a new
question. Two different ids of its own count as none.

If the organization is suspended meanwhile, the job stores nothing and gives the
message back. The recovery scan hands it over again once the organization is
active, also when a person had asked for the message once more.

| `body_retrieval_error`                | Meaning                                                                                                                |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `inbound_receiving_waiting`           | No key may read now: an administrator paused reading, or Resend refused the key. The message waits for a key that may. |
| `inbound_receiving_key_gone`          | The account the message came in through is no longer connected, and no key of it is left. The message is `failed`.     |
| `inbound_receiving_message_too_large` | Its text or its HTML is over 2 MiB. The message is `failed`.                                                           |
| `inbound_receiving_key_unopened`      | This server cannot open the stored key. Check `RESEND_ENCRYPTION_KEY`.                                                 |
| `inbound_receiving_key_unread`        | The database did not hand out the key.                                                                                 |
| `inbound_receiving_message_missing`   | Resend does not have the message any more. It keeps received mail for 30 days.                                         |
| `inbound_receiving_answer_incomplete` | Resend's answer left something out, or was about another message.                                                      |
| `inbound_receiving_original_unread`   | The original could not be read. At the last try the words are kept without it, and the mailbox stays unknown.          |
| `inbound_receiving_origin_unrecorded` | The database did not take the mailbox.                                                                                 |
| `inbound_body_provider_error`         | Resend was busy or away.                                                                                               |

For the first three that end as `failed` (`inbound_receiving_key_gone`,
`inbound_receiving_message_too_large` and `inbound_receiving_message_missing`)
the Workflows page of Mission Control says the reason in words.

The last seven are tried again, five times in all. After that the message is
`failed`, and staff can ask for it once more.

When Resend refuses the key, the job notes it. No message uses that key again
until an administrator checks the connection. Mail still arrives meanwhile.

### The regular job for received mail

Every half hour the dispatch recovery scan also looks after the mail of
receiving connections (`packages/api/src/workflows/received-mail-recovery.ts`).
The database says what is due, for active organizations only:

- **Messages that waited for a key**, once a key may read them again or none is
  left. The job hands them to the inbound job.
- **Originals that could not be read.** The first new try comes after 15
  minutes, each further one after twice as long. After ten tries, about five
  days, the mailbox stays unknown.
- **Look-ups** of mail that Resend took in and may never have told about. One is
  due after every check that finds the signed address complete, after a pause,
  and a day after the last complete one. The job lists the received mail of the
  account from the newest message back to an hour before the last complete
  look-up began, or 30 days at most, as Resend keeps it no longer. It stores the
  messages Asym does not have and hands them to the inbound job.

A look-up uses only the organization's own receiving key and reads only the
list. The list names no envelope recipient, so a found message goes by the
recipients people see. It goes on hold when they name another organization's
domain and none of its own. An entry of the list that Asym cannot read is left
out and reported, and the rest goes on.

One run takes at most 250 of each kind, works on five of a kind at once and
starts nothing new after 90 seconds. A look-up notes its place after each page
and goes on there in the next run. While `RESEND_RECEIVING_ENABLED` is not
`true`, look-ups wait; the other two go on for mail that is stored already.

The same account sends the organization's mail, and Resend counts its requests
together. So a run asks one account at most every 400 milliseconds, half of what
Resend allows by default. Once Resend is busy or away for an account, the run
asks it nothing more.

The result of the scan carries the run as `receivedMail`: messages handed over
again (`resumed`), messages found (`found`), originals and look-ups settled, and
parts that failed. `complete` is `false` when anything is left. `receivedMail` is
`null` when the database did not say what is due. A failure never stops the rest
of the scan. It is reported as `[received-mail] recovery_failed`. The log says
why, without an address, a key or anything a message says:

| Code                            | Meaning                                                                                   |
| ------------------------------- | ----------------------------------------------------------------------------------------- |
| `received_page_incomplete`      | Resend's list is not what it documents. The look-up stays open.                           |
| `received_entries_unreadable_N` | Resend's list had N entries that Asym cannot read. They are left out; the rest is stored. |
| `receiving_key_unopened`        | This server cannot open the stored key. Check `RESEND_ENCRYPTION_KEY`.                    |
| `key_refusal_unrecorded`        | Resend refused the key, and the database did not take the note.                           |
| `hand_over_failed`              | The message is stored, but its work did not start. A later scan hands it over again.      |
| `unreadable_answer`             | The database answered something this release does not know.                               |
| five letters or digits          | The error code of the database, such as `40001`. A look-up stops there and stays open.    |

When an administrator stops a key, a run that began just before can still read
with it once, up to about two minutes later. It stores nothing of that.

### Release check for inbound mail

Apply migration `20261221030000` before promoting `apps/admin`. The Resend webhook, reconnect route and Inngest recovery worker ship in that single deployment. To roll back, restore the previous `apps/admin` deployment before removing the trigger and link as described in the migration header.

Before promoting the application, run this read-only query as the database owner after migration `20261221020000` commits.

```sql
SELECT pg_catalog.count(*) AS unproved_senders
FROM public.tenant_email_settings AS s
WHERE s.is_connected AND (
  s.inbound_domain_proven IS NULL OR
  pg_catalog.lower(s.inbound_domain_proven) IS DISTINCT FROM private.mail_inbound_domain(s.default_from_email)
);
```

A positive count stops promotion. Have the affected administrators reconnect with a key that can verify their sender domain, then repeat the query and promote when the count is zero.

### Recover held replies

Open **Settings → Email delivery**. A connected sender shows either the proved
domain and verification time or the domain whose replies are held. To prove
the domain, choose **Reconnect** and enter a Resend full-access key for the
account that owns the verified sender domain. The current sender continues
working while the replacement key is checked. A sending-only key can support
outbound delivery but cannot list domains or read received mail.
[Resend API key permissions](https://resend.com/docs/api-reference/api-keys/create-api-key).

When a verified connection is saved, the connect request reads the first page of the account's
received-mail list, up to 25 messages, and considers those received in the last
seven days. The list already contains the addressing metadata Core needs. Core asks
the same database store to decide ownership. It clears the message's resolved
holds, and the dispatch ledger hands each owned message to the workflow once.
A different organization on the same account gets no message through this
connection. For a message first stored by recovery, the workflow reads its
body and attachments using that organization's saved connection.
[Resend's received mail list](https://resend.com/docs/api-reference/emails/list-received-emails).
[Retrieve a received email](https://resend.com/docs/api-reference/emails/retrieve-received-email).

The form shows progress while the check runs. If the check is interrupted or
fails, Email delivery retains a notice. Reconnect with the account's full-access
key to retry. Messages beyond either limit stay outside automatic recovery.
Check the provider dashboard while the message is retained. Resend documents
30 days for Free, Pro and Scale, and configurable retention for Enterprise.
[Resend retention](https://resend.com/security/gdpr).

The owner can run the privacy scrub in bounded batches. After the scrub
commits, count older delivery rows whose metadata may still contain an
address in a separate query. The migration's Release instructions give the
SQL. Cancelling this count preserves completed batches.

New gateway attempts record address format 2 in delivery metadata. A retry
uses that attempt's format and idempotency key. Two earlier builds wrote
unversioned attempts. For those retries Core tries the earlier display-name
format and can try the second format under the same key if Resend answers
HTTP 409 `invalid_idempotent_request`. Resend returns the original message
ID for the matching payload within its 24-hour window. Core's claim window
is 23 hours. [Resend idempotency keys](https://resend.com/docs/dashboard/emails/idempotency-keys).

The migration also corrects older attached `email.failed` events using the
live status rule. After release, the database owner can read the original totals with
`SELECT corrected, left_events FROM private.mail_failure_history_result;`
A five-second lock wait or the correction's thirty-second statement limit rolls
back this migration and stops Migrate before deployment. When writers are quieter,
dispatch **Release** anew from branch `production`, with operation `release`
and the same `apps` value. Never select **Re-run all jobs** or **Re-run failed jobs**
on the stopped run. If the fresh dispatch exceeds the limit, inspect the history
query and its plan before starting another release. [Release recovery](../../ops/release-job.md#if-a-promotion-fails-part-way).
A failure whose delivery record cannot be identified or corrected contributes
to the informational left count. An available later delivery, open or click,
and a terminal bounce or complaint, retain their effect. The older schedule
skips a corrected failure. An explicit staff retry remains available.

### Held events

`private.mail_event_holds` keeps one row per signed event that attached to
nothing: the event's verified `svix-id` (unique, so a replay is held once), the
message id, the event type, the cause (`no_record`, `no_message`,
`inbound_no_organization`, `inbound_many_organizations`,
`inbound_domain_unproved` or `inbound_other_organization`), when the event
happened and when it came. It has no organization, no address, no link and no
payload. Row security is forced with no policy and no API role holds a grant,
so neither staff nor the service key can read it. The webhook logs one warning
for each new hold, with the event type, the message id and the cause only; a
retry of a held event, marked or not, logs none. When a record later carries
the message, the event attaches on its next delivery and its hold is deleted.
The mail schedule's sweep deletes holds received more than 90 days ago, 500 at
a time until none are left or 3 seconds pass.

A held event means mail sent outside the gateway, such as a bounce or a
complaint about mail sent before the gateway (it suppresses nothing), or an
event for another account. An operator reads the holds as the database owner
and looks each one up in the Resend dashboard by its event id, the `svix-id`
of the delivery; Core replays none of them:

```sql
select provider_event_id, message_id, event_type, cause, occurred_at, received_at
from private.mail_event_holds
order by received_at;
```

### Support mail that waits

`support_take_inbound_mail` (`20270357366830`, AL-1806) decides where a received
message goes. It does so in one transaction, before the routing settings are
asked. For a message that came through an organization's own signed receiving
address, only the exact address it reached counts, never its `To` line.

After an organization connects another Resend account, mail of the earlier
account keeps its address when a tested mail server wrote it and it was read
with that account's key within seven days of the change. Once an administrator
stops the old key, that mail no longer counts. Support then keeps it with the
reason `connection_changed` and remembers the address. The proof that an
address works never counts for another account.

| The message                                                                    | What becomes of it                                                                                                              |
| ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| came through the signed address, and that address has one inbox                | it goes into the inbox                                                                                                          |
| came through the signed address, and its address has no inbox or isn't certain | Support keeps it                                                                                                                |
| came the older way and names an address of a setup                             | its thread, an inbox address or a saved route decides if that gives one inbox; else a routing review (`address_in_setup`) opens |
| came the older way and names no address of a setup                             | the routing settings decide, as before                                                                                          |
| is test mail of a setup, whichever way it came                                 | it is closed without a conversation                                                                                             |

Our own reply that comes back, and a second copy of a message the inbox already
has, are closed too. That holds for the first and the third row.

The third row stays the same when the address goes live, because the recipients
of a message prove nothing. `let_in_older_support_mail` (`20270357366831`) is
the way in: a tenant administrator lets in what arrived until then, waits for a
person and names this address. The mail schedule delivers it. Mail that names
several addresses of setups counts at each live one and goes to the first inbox
that lets it in. A routing rule doesn't help here, so the run list shows this
mail as **On hold** and names the administrator's step. Later mail waits again. An inbox that had its address before the setup keeps
getting its mail as before.

While an organization has no signed receiving address, all its mail comes the
older way and Support keeps nothing.

Kept mail makes no conversation, contact or acknowledgement, and no page shows
its sender, subject or text. The run list on the Workflows page shows it as
**On hold**, with the reason. `GET /api/admin/support/held-mail` tells a tenant
administrator how many messages wait, for which address, why and until when. It
has no page yet.

Support accepts mail even when the sender line lacks one clear address. It
shows the line as plain text, matches no person and refuses a reply with
`sender_unreadable`, even if the message has a Reply-To address. This includes
multiple senders, the placeholder `unknown@example.invalid`, control characters
and direction marks. A missing sender appears as **No name given**. A quoted
or encoded display name can still be valid.

Migration `20270357366858` counts a failed delivery only after the worker has
the locks it needs. A timeout, cancellation, deadlock, serialization failure,
lost connection or resource failure goes back to the caller without spending
an attempt. After five failed deliveries the run list shows **On hold** with
the reason `not_delivered` and asks the administrator to contact the sender.
Replaying the message leaves it there. Logs record only the database error code
and any constraint name. If the first routing run for signed mail exhausts
its retries before it can make a custody row, the failure record leaves the
message waiting for the schedule. Lock waits still cost no delivery attempts.

Every 30 minutes the schedule checks up to 200 addresses, 200 messages needing
fresh proof and 200 older reviews per call. Organizations take turns. The
database records separate turns for checking an address and offering a
message. A message that times out gives others a turn on the next run.
The worker follows the address cursor even on an empty page, until every
address has had a turn or the 30 seconds run out. Activating an address or
releasing older mail also
requests a Support run through `support/mail-release.requested`. If that event
gets lost, the regular schedule still runs.

Held mail expires **14 elapsed days (336 hours) after first provider receipt**.
If that time is unknown, the first durable storage time bounds the wait.
Repeated receipt, a retry, reopening, review, activation and a paused
organization cannot extend it. Even mail with a working inbox must reach
Support before the cutoff. The worker checks again under lock. A deferred
constraint aborts a delivery still open at the deadline with `40001`.

At the cutoff the run list shows **Expired** and delivery closes, even if
cleanup is late. The schedule clears the stored text, sender, recipients,
subject and headers in batches of up to 1,000. It skips a locked message or
custody row and tries it again on a later pass. Pausing an organization or
removing its connection does not stop cleanup. Signed messages that never
reached routing also expire unless they are already in Support or in an open
review. A late fetch cannot restore cleared text or reply headers.

Reconnect can recover messages sent to the older address. Those messages
keep the older routing rules, even when they came through the signed account.
Before claiming unassigned mail for cleanup or retry, Support checks the
receiving evidence. Migration `20270357366859` indexes unclaimed connected
messages by organization and first receipt. Restore the earlier mail worker
before rolling back `20270357366858`, which removes `support_mail_page` on
rollback.

Older mail in human routing review has no automatic deadline while under
review. If delivery fails five times after release, the original receipt sets
the deadline for the resulting hold. A message already past that deadline
is due for cleanup immediately.

## Stored PDFs on ordinary gift receipts

A new ordinary receipt email attaches the current ready PDF for the posted gift and its donor. The sender checks the organization, publication permission, byte length and SHA-256 of the stored file. An unavailable file or a withdrawn worker name holds the email before it reaches the provider. A changed amount or designation also holds a new attachment until the corrected receipt version can be identified.

A retry uses the delivery record's original provider key and payload. A receipt opened before PDF attachments were introduced can therefore finish as an attachment-free email. An accepted delivery stays accepted if staff repeat the send or the file store is unavailable. Delivery uncertainty continues to require review.

Staff gift detail shows the latest receipt delivery, including bounces and spam complaints. An unknown outcome awaits evidence of non-delivery. The caller-authenticated `authorize_receipt_resend` command takes the organization, delivery, exact provider identifier, evidence kind (`provider_event` or `provider_case`), and evidence reference. It records that evidence before authorizing one linked copy. Once the outcome is known, an authorized staff member can review that attempt and confirm a linked copy. The copy checks the current donor address, transactional consent, publication evidence and file. A marketing opt-out alone permits a receipt. A hard suppression or missing verified sender prevents the provider call.

Legacy-header corrections retain their HTML/text workflow. Before sending, Core projects worker and fund labels using current publication permissions. Staff can reopen gift detail after a failed replacement, a PDF choice or payment re-completion to send or download the current correction. An unavailable sender leaves the financial correction applied. A posted-gift correction PDF waits for a stored version linked to the adjustment.

The receipt options returned by the gift detail GET describe the gift. Each correction determines whether a delivery choice is due. Payment changes to processing or refunded require no choice before the first receipt has gone. Those payment-state operations are available through the API and batch processing.

## Webhook Events for Delivery Records

Receipts and updated receipts go through the mail gateway
(`packages/api/src/email/gateway.ts`). It commits a delivery record in
`email_send_logs` before it calls Resend, and writes Resend's id for the message
to the record only when the call returns. Each send carries one constant tag,
`asym_record` with the value `1`, and no organization tag.

The transaction that opens a delivery record also writes one row to
`communication_events`, and to `communication_event_relations` the gift, when
the delivery record names one. The receipt version is reachable through the
delivery record until #558 adds the relation. The row names the donor's Party.
For password recovery, monthly gift proof and address-change mail it names the
login's Party, or the login when no Party is linked. For staff alerts it always
names the login. It holds no address. These mails leave no row:

- test sends;
- registration, sign-in, invitation and account-claim mail;
- password recovery, monthly gift proof and address-change mail to a login with
  neither a Party nor a live membership in the organization;
- staff alerts to a login without a live membership in the organization, whatever
  its Party.

CRM staff see the rows of a person's Party on the Activity timeline of the CRM
record, where the Communication filter shows them alone. A row shows the kind of
mail, its result and why Core stopped it. Staff who may not see an anonymous
giver don't get a receipt mail of an anonymous gift, nor any correction notice of
a person with one. Rows that name a login, such as staff alerts, never appear.

The row's `consent_snapshot` says why the mail was allowed or stopped. It is the
delivery record's `consent`, the consent gate's own answer, with
`snapshot_version` and the donor's `preferred_language`, which is `null` unless
it reads as a language tag such as `es` or `es-MX`. The gate reads
hard suppressions only for account mail and staff alerts, so there
`donor_found: false` and the two false flags mean "not read". Text that is not
code-like becomes `null`, or `other` for a suppression type, so that a snapshot
never stops a mail. When a later attempt gets another answer while the record is
still `pending`, the delivery record and the snapshot both take it and keep the
first one under `at_open`; a refusal also turns the history row `suppressed`.
When a record already claimed is taken up again, only the delivery record takes
the new answer, because the first call may have reached Resend. When the claim
ends a mail for another reason first (withheld, or a changed request), the later
answer is not stored. A later change to a donor or a suppression changes no
snapshot.

Later delivery facts move that row's `status`, in the transaction that records
them, and never add a row. A mail with more than one row changes none of them.
The rule is `private.communication_delivery_step`. It follows the reducer table
of the Phase 17 requirements, which has only provider events, and adds `unknown`
and `not_sent` for outcomes Core sets itself:

- What Core learns when it claims, settles or sweeps a mail, or replaces its
  receipt, gives `sent`, `failed`, `unknown`, `not_sent` or `suppressed`. A
  record that is `pending` or `submitting` leaves the row as it is.
- A provider event gives `sent`, `delayed`, `delivered`, `failed`, `bounced` or
  `suppressed`. The last four are final. A late or repeated weaker event changes
  nothing.
- `unknown` gives way to any other fact and replaces only `queued`. `not_sent`
  replaces only `queued` and `unknown`; with any other fact it is a conflict, in
  either order.
- A complaint sets `complained_at`, the provider's time of the complaint that
  Core received first. It sets `delivered` when no final fact is known.
- A fact that contradicts the status, such as `delivered` after `bounced`, does
  not replace it. `delivery_conflict` keeps the first such fact and
  `delivery_conflict_at` the moment Core found it. That is the one repair case
  of the message. Later contradictions stay in `email_events` only. No screen
  shows the case yet; #898 owns that work.
- `email.opened`, `email.clicked` and unknown types stay in `email_events` only.

The delivery record and the row can differ on purpose. After a failure and then
a delivery, the record and the gift's receipt say `sent`, while the row says
`failed` with the conflict `delivered`. Mail without a row keeps its evidence in
`email_events`. Facts recorded before this rule was installed, or while it is
rolled back, are not applied to the row, and a contradiction across that gap
opens no case.

A support message has its own row, written by
`private.record_support_communication` in the transaction that stores the
message. It names the conversation and the message and holds no content. A mail
that came in is `inbound`, a note is `internal`, and a draft has no row.
While `SUPPORT_REPLY_SENDING_ENABLED` is not `true`, a reply that staff record in
the Support Hub is `not_sent`, although the message itself still says `queued`,
because no mail goes out.

A support reply that is mailed has exactly one row, and the delivery record owns
it, because only that row receives the delivery facts. The message trigger
therefore skips a message with `outbound_send_log_id`. Only `support_admit_reply`
(#1743) sets that column. Two rules keep it at one row:

- The command opens the delivery record first and stores the message with its ID
  in the same transaction. Linking the record to a stored message afterwards
  would leave two rows, and the message's own row would stay `not_sent`.
- `private.record_mail_communication` hands the purpose `support_reply` to
  `private.record_support_reply_mail`, which writes the row for the conversation.
  It raises an error when it can't find the reply, so no reply is stored for
  sending without its row.

A new mail purpose must be added to `private.record_mail_communication`; until
then, opening its record fails. Business code cannot import the provider's send
functions: the lint configuration (`oxlint.config.mts`) allows only the gateway
and the two modules that hand it a send.

- An outbound event whose message has a delivery record is governed by that
  record, marked or not: `mail_delivery_apply_event` writes the event and moves
  the record and its gift in one transaction, in the record's organization,
  and the endpoint answers `200` with `resolutionSource: "record"`. An event
  that names another organization is logged, without any address, and not
  followed.
- The verified `svix-id` identifies a delivery of an event. A match on the
  older build's id (a body field or a digest) also requires the same event
  type. Before looking up the message, the database locks the provider event
  id until commit. A redelivery sees the previous hold or attachment and can
  finish a partially recorded event without adding another row.
- The event's row in `email_events` keeps the organization, the event id, the
  message id, the event type and its time, and, for a record that is not a
  sign-in message, a known bounce type (`Permanent`, `Transient`, `Temporary`
  or `Undetermined`) and the bounce's tokens: Resend's bounce types and
  sub-types and the SMTP codes, nothing else of its text. It never keeps the
  recipient's address, the clicked link, the user agent, the network address,
  a campaign or the provider's payload (`raw_event` is `{}`): a row trigger
  empties them on every insert and update, whoever writes, and drops an insert
  that no record in that organization carries. For a sign-in message (a
  purpose that starts with `auth_`) the bounce type and tokens are emptied too.
  `email_events.campaign_id` therefore stays empty; nothing writes it.
- Resend identifies `email.failed` by `data.email_id` and supplies the reason
  in `data.failed.reason`. A non-sign-in failure retains only its validated reason token, so a later report can select the correct reason by provider time. For an older event with no retained token, an exact replay preserves an already recorded reason. The delivery and its current gift receipt become
  `failed`. The error code is `email.failed`. Core keeps a reason only if it
  matches `^[a-z][a-z0-9_]{0,63}$`. [Resend's failure event](https://resend.com/docs/webhooks/emails/failed).
- A delivery, open or click at the same provider time as a failure wins the tie. That proof or a later one restores the failed delivery and its current receipt
  to `sent`. Acceptance (`email.sent`) and delay leave a provider failure in
  force. A bounced or complained delivery stays final. The mail schedule
  skips failures. A staff retry opens one follow-up per failed attempt.
  Scheduled and unrecognized outbound event types are recorded without
  changing the delivery or gift.
- A bounce, complaint or suppression ends the delivery record. The gift keeps the receipt state established before the first terminal event, in provider time order. Evidence for an earlier receipt attempt updates that attempt only.
- A bounce, a complaint or Resend's own suppression suppresses the address
  only when the record has one recipient and every recipient entry in the event
  resolves to the same readable suppression key. The row trigger stores the key returned by
  `public.mail_suppression_key` for every writer. Otherwise nothing is suppressed, and the reason is logged
  without the address. The record's error text and the suppression's reason
  keep the tokens only.
- A marked event whose message no record carries yet is held, warns once and
  answers `503` with `mail_record_not_found`, so that Resend tries it again: the event can
  arrive before the call returns. Once the record carries the message, the
  next delivery attaches and deletes the hold. Resend retries a message
  immediately, then after 5 seconds, 5 minutes, 30 minutes, 2 hours, 5 hours,
  10 hours and 10 hours, each period starting when the attempt before it fails
  ([retries and replays](https://resend.com/docs/webhooks/retries-and-replays)),
  so about 27 hours in all.
- An unmarked event whose message has no record is held and answered `200`
  ([Held events](#held-events)).

A send that ended part way is taken up by the mail schedule
(`packages/api/src/workflows/functions/mail-schedule.ts`, every 30 minutes),
which in P3 takes up receipts only. It rebuilds the request from the gift and
the donor and calls with the record's own key; if the rebuilt request is not
the one the record stored (a changed address, another donor), it calls nothing
and the record reads `unknown`. Before any call it decides the recipient's
consent again (ADR 0220: an earlier allow grants no later permission). A
do-not-contact, or a bounce, complaint or manual suppression, written since the
record was opened makes no call: the record and its gift read `suppressed`, as
a refused first send leaves them, and a record whose earlier call may have
reached Resend reads `unknown` instead. An email opt-out (`do_not_email`) does
the same to a receipt; a list unsubscribe does not stop it. Resend keeps an idempotency key for 24 hours
([idempotency keys](https://resend.com/docs/dashboard/emails/idempotency-keys)),
so a record is called again only within 23 hours of its request. After that it
reads `unknown` and nothing calls for it again: its gift stays `pending`, and a
person decides. A record that ends `unknown` after a call never learns Resend's
id for its message, so the events Resend sends for that message find no record
and are held, with no organization: they cannot show whether that receipt went
out.

## Key Rotation Runbooks

### Rotate `RESEND_API_KEY`

Use this when rotating the server-level key used by webhook verification and
inbound retrieval.

1. Create a new API key in Resend.
2. Update `RESEND_API_KEY` in your deployment environment.
3. Deploy and verify:
   - `POST /api/email/webhooks/resend` accepts signed events.
   - `email.received` events still load body/attachments.
4. After verification, revoke the old key in Resend.

Rollback: restore previous `RESEND_API_KEY` and redeploy.

### Rotate `RESEND_WEBHOOK_SECRET`

Use this when rotating the webhook signing secret in Resend.

1. Run the guarded `Configure Resend Production Webhook` workflow in dry-run mode.
2. Run the same workflow in write mode to create or update the production endpoint,
   mask the returned `whsec_...`, and sync `RESEND_WEBHOOK_SECRET` into Vercel
   Production for `admin`, `donor`, and `missionary`.
3. Deploy quickly so secret values match on both sides.
4. Verify webhook delivery with a test event (expect `200`/`202`, not `401`).

Rollback: revert `RESEND_WEBHOOK_SECRET` and redeploy, then reset the webhook
secret in Resend if needed.

### Rotate `RESEND_ENCRYPTION_KEY` (Critical)

`RESEND_ENCRYPTION_KEY` protects `tenant_email_settings.resend_api_key_encrypted`
and the keys and signing secrets of receiving connections, in
`private.tenant_resend_secret_revisions.sealed`.
Each stored value names the key that wrote it (`v2:<key ID>:...`); a `v1` value,
written before key IDs, was written with the key in use when the feature
shipped. A deployment writes with `RESEND_ENCRYPTION_KEY` and reads with it and
with the optional `RESEND_ENCRYPTION_KEY_PREVIOUS`, so a rollback is a change
of settings. An older build cannot be made to refuse a write: a deployment
built before step 2 writes with `old` for as long as it can take a save. Step 4
makes that less likely and does not rule it out. The design is detection and
recovery: step 5 finds a key saved late under `old`, and it can be recovered
only while `old` is still held.

The stored keys sit in one database that ordinary Preview, `core-development`
and, until WP11, Production all read
([environments](../../ops/environments.md)). Make each step in every scope that
reads it, and start the next step only when every deployment runs the values of
the step before. Call the value in use `old` and the new one `new`.

1. **Stage.** Set `RESEND_ENCRYPTION_KEY_PREVIOUS` to `new`, keep
   `RESEND_ENCRYPTION_KEY` at `old`, and redeploy. Deployments now read `new`
   but still write `old`.
2. **Swap.** Set `RESEND_ENCRYPTION_KEY` to `new` and
   `RESEND_ENCRYPTION_KEY_PREVIOUS` to `old`, and redeploy. Saves now use
   `new`, and a deployment of step 1 or step 2 reads both.
3. **Re-encrypt.** With step 2's values, run
   `bun scripts/email/reencrypt-tenant-email-keys.ts` with the environment of a
   deployment that reads the database. The operator supplies
   `RESEND_ENCRYPTION_KEY` and `RESEND_ENCRYPTION_KEY_PREVIOUS` from where they
   are kept: a pulled environment does not contain them for Production. A run
   with valid arguments and a readable `NEXT_PUBLIC_SUPABASE_URL` first prints
   `Database host: <host>`, the host of that address and nothing else; a run
   stopped for its arguments, or for a missing or unreadable address, prints
   only why it stopped. Run it first as it is: it only
   reads, and prints one line of the counts it would produce,
   `{"mode":"scan","changed":…,"skipped":…,"conflicted":…,"unreadable":…}`.
   It takes the sending keys first and the receiving secrets after them, and
   each count adds up both. Then run it with `--write --project-ref <ref>`,
   where `<ref>` is the
   project reference of the database the scope reads (`local` for a local
   database): it stops before any read unless the host is `<ref>.supabase.co`,
   or a loopback host for `local`. It rewrites each stored key that is not
   under `new`, only where the stored value has not changed since it read it,
   and prints the same line with `"mode":"write"`. It prints no key. Run it
   with `--write --project-ref <ref>` again until it reports `changed`,
   `conflicted` and `unreadable` all 0. A write conflict exits 1. Keep both keys configured and repeat the write
   to rotate the concurrently saved value. An unreadable row also exits 1;
   investigate it before step 4. A sealed message that waits to be sent names the
   stored key it was sealed for, so each organization's waiting messages end as
   `sender_changed` when its key is rewritten: run this step when none wait
   (`SELECT count(*) FROM private.mail_frozen_messages WHERE sealed IS NOT NULL`).
   Receiving connections stay proved. The query below the steps shows where a
   key ID is left.
4. **Remove.** Remove every deployment built before step 2, which writes with
   `old`, in every scope that reads the database, previews included. Promoting
   a newer deployment does not stop an older one: it keeps answering at its
   own address, a browser that loaded it can stay bound to it through
   [Skew Protection](https://vercel.com/docs/skew-protection), and work already
   running in it runs to its duration limit. A removed deployment can no
   longer be reached at its address or selected through Skew Protection
   ([stopping traffic to an old deployment](https://vercel.com/kb/guide/how-to-stop-traffic-to-an-old-deployment-on-vercel)).
   Then wait the project's longest function duration, so that a save already
   running in a removed deployment has time to end. The wait only reduces the
   chance of a late save under `old`: Vercel gives no signal that every
   invocation of a deployment has ended. Then run step 3's scan once more, and
   go on only if it reports `changed`, `conflicted` and `unreadable` all 0;
   otherwise repeat step 3. Then unset `RESEND_ENCRYPTION_KEY_PREVIOUS` and
   redeploy.
5. **Check.** With step 4's values, run the script once more without
   `--write`. `unreadable` must be 0. If it is not, a deployment built before
   step 2 saved a key with `old` after step 3's last clean run: put step 2's
   values back and repeat step 3. Keep `old` where it is kept until this check
   is clean. A key saved late under `old` can be recovered (step 2's values
   back, step 3 again) only while `old` is still held. After `old` is
   destroyed, that organization connects its mail again. If it receives through
   its own account, it also saves its receiving key again and checks the
   connection, which stores the signing secret again.
6. Verify tenants can still hydrate integration state and send test email.

```sql
SELECT 'sending' AS purpose, count(*) AS stored,
       CASE WHEN s.resend_api_key_encrypted LIKE 'v2:%'
            THEN split_part(s.resend_api_key_encrypted, ':', 2) ELSE 'v1' END AS key_id
  FROM public.tenant_email_settings AS s
 WHERE s.resend_api_key_encrypted IS NOT NULL
 GROUP BY 3
UNION ALL
SELECT x.purpose, count(*), x.key_id
  FROM private.tenant_resend_secret_revisions AS x
 WHERE x.sealed IS NOT NULL
 GROUP BY 1, 3;
```

Step 1 is not optional: a deployment that still holds `old` alone cannot read a
key that a deployment already holding `new` has saved, so `new` must be readable
everywhere before anything writes with it.

Rollback is a change of settings and loses no save:

- During or after step 1: unset `RESEND_ENCRYPTION_KEY_PREVIOUS` again. Nothing
  has been written with `new`.
- During or after steps 2 and 3: put step 1's values back. To leave `new`
  entirely, run the script with `--write --project-ref <ref>` and those values
  until it reports `changed`, `conflicted` and `unreadable` all 0, then unset
  `RESEND_ENCRYPTION_KEY_PREVIOUS`.
- During or after step 4: put step 2's values back.

Never go from step 2, 3 or 4 straight to `old` alone: keys saved with `new`
would be unreadable. `tests/unit/packages/api/email/tenant-key-rotation.test.ts`
runs this procedure, with tenant saves before, during and after each step, and
each rollback. `receiving-secret-rotation.test.ts` beside it covers the
receiving secrets and the script itself.

## Webhook Replay Handling

Webhook replay is supported and intended to be idempotent for core ingestion
tables:

- `email_events`: one row per `(tenant_id, resend_event_id)`, written by
  `mail_delivery_apply_event`. The event id is the verified `svix-id`, which
  Resend keeps across the retries of one event, so a retry stays one event and
  two events with equal bodies stay two.
- `email_suppressions`: one row per
  `(tenant_id, email, suppression_type, group_id)`, where two rows with no list
  count as equal; the address in its normal form, written by
  `mail_delivery_apply_event`.
- `private.mail_event_holds`: one row per event id.
- `email_inbound_messages`: one row per `resend_email_id`, stored by
  `mail_inbound_store`; the first organization keeps it.

The id the build before this one used (a body field, else a digest of the
body) is passed beside the `svix-id` only so that a replay of an event it
stored makes no second row.

## Known Current Limits

- An outbound event whose message no delivery record carries is held, never
  written under an organization its payload names.
- Inbound mail whose recipient domains map to no organization that proved its
  domain, or to more than one, is held and answered `200`; this is the planned tenant-safe behavior for
  the first Inngest email workflow slice as well. Do not guess a tenant, create
  a fake tenant, route to Support Hub, or dispatch tenant workflow work until
  exactly one tenant is known.
- Inbound events that are verified, tenant-safe, and durably stored should still
  return `200 OK` if immediate Inngest dispatch fails. The product-owned
  dispatch recovery path retries the workflow handoff instead of making Resend
  replay a webhook that was already accepted.
- Inbound body and attachment retrieval are independent; one can fail while the
  other succeeds. Response flags (`receivedEmailLoaded`, `attachmentsLoaded`)
  indicate what was loaded.
- Live Resend webhook creation and DNS changes are operational tasks. The CLI
  can confirm current state, but creating webhooks and fixing MX records require
  a public endpoint, DNS-provider access, and explicit approval because they
  mutate live provider configuration.

## Observability And Retention

Every send response includes a `correlationId`, `recipientCount`, and
`retryCount`; provider message ids are persisted when available. Webhook
processing logs structured failures for tenant resolution, core persistence, and
unexpected processing errors without logging API keys or webhook secrets, and
one warning for each new held event, with no address and no payload.

Retention policy:

- Keep `email_send_logs` and `email_events` for 400 days by default so donor
  receipt, annual statement, and deliverability investigations can cover the
  prior giving year.
- Held events are deleted 90 days after they came.
- [Mail that Support keeps](#support-mail-that-waits) expires 14 elapsed days
  after first receipt, including while the organization is paused or the inbox
  is ready. The schedule clears its text and addresses on the next available pass.
- Keep `email_inbound_messages.parsed_text` and `parsed_html` for 90 days by
  default, then archive or purge parsed content while preserving event metadata
  needed for audit.
- Suppression records are operational safety records and should be retained
  until explicitly removed by an authorized staff/admin workflow.
- Any UI that later displays inbound HTML must sanitize it before rendering.

## Next Implementation Steps

- Add admin reporting views over `email_events`, `email_suppressions`, and
  `email_inbound_messages` for operational support.
- Add scheduled cleanup/archival jobs that enforce the retention policy above.
- For the first Inngest email workflow slice, move only the `email.received`
  body/attachment retrieval and Support Hub routing path behind durable workflow
  steps. Keep outbound delivery status, suppression, bounce, complaint, and
  send-log handling on the current path until separately approved.
- For verified, exactly tenant-resolved inbound events, the webhook should
  create or update a minimal `email_inbound_messages` placeholder from Resend
  metadata before workflow dispatch. The placeholder must not include body text,
  rendered HTML, attachment bytes, signed attachment URLs, or Support Hub rows;
  Inngest fills those in through durable steps.
- The first Inngest inbound routing flow should require the received email body
  before creating or threading a Support Hub message. Attachment retrieval should
  not block routing once the body is available; attachment status can remain
  pending, retryable, failed, or added later.
- After the body is available, route automatically when the inbound email
  matches a known Support Hub inbox route: configured inbox address, configured
  alias, reply/thread headers matching an existing support conversation, or a
  tenant-approved default catch-all route for that receiving domain. Do not make
  a new sender, unusual subject, or attachment presence trigger manual approval
  by itself.
- Use lightweight inbound routing review only when a tenant-owned email does not
  match a known route or matches multiple safe candidate routes. Authorized
  tenant staff should be able to choose an inbox and save an alias or default
  route so future matching emails route automatically.
- Any authenticated support agent in the owning tenant may save the reviewed
  route. The saved route must remain tenant-scoped, audit logged, and protected
  by product authorization and work-claim checks so retries, replays, or repeat
  clicks cannot create duplicate or cross-tenant routing rules.
- Saving the reviewed route should immediately continue routing the same inbound
  email through the durable Support Hub routing path. Do not require a second
  staff click or wait for a scheduled scan unless immediate dispatch fails and
  normal recovery needs to pick it up.
- Save-and-continue routing should reuse the existing inbound email identity,
  dispatch request, and product work claim where possible so retries, replays,
  or repeat clicks cannot create duplicate Support Hub messages.
- A reviewed route should save the exact recipient address or alias by default.
  Creating or changing a tenant receiving-domain default must be an explicit
  staff choice, not an automatic side effect of reviewing one email.
- If staff chooses a tenant receiving-domain default, require an extra
  confirmation that explains the rule may route future emails for many
  addresses on that receiving domain. Exact recipient and alias saves do not
  need this broader-domain confirmation.
- Route-save audit data should record the selected scope, such as recipient
  address, alias, or tenant-domain default, so later replay and support review
  can tell whether the route was narrow or intentionally broad.
- Route-save audit data should record the domain-default confirmation result
  when the selected scope is tenant-domain default.
- Tenant admins should be able to view, edit, disable, and delete active saved
  inbound routing rules for their own tenant. These changes must remain
  tenant-scoped and audit logged.
- Deleting a saved route removes the active future routing rule; it must not
  erase the audit history for previously saved, changed, or used routes.
- Pending inbound email should use the current active route state when routing
  resumes, while already routed Support Hub messages should keep their
  historical routing audit trail.
- If a route edit, disable, delete, or new save resolves pending inbound email
  that was waiting for routing, the product may immediately resume routing for
  that pending email through the same durable Support Hub routing path. The
  resumed run should re-read current tenant route state inside a workflow step
  instead of trusting stale route details from an old event payload.
- Route changes must not silently move or rewrite already routed Support Hub
  messages. Any future reroute feature for already routed messages should be a
  separate explicit staff action with its own audit trail.
- Any authenticated support agent in the owning tenant may move an already
  routed Support Hub message or conversation to a different tenant inbox through
  an explicit audited action. This action should record the actor, tenant,
  message or conversation identity, original inbox, destination inbox, and
  timestamp.
- Support message moves must be limited to tenant-owned source and destination
  inboxes.
- Moving an already routed Support Hub message must append routing history
  instead of erasing or rewriting the original route decision.
- Moving an already routed Support Hub message or conversation must require a
  short staff-entered reason. Store the reason with the move audit entry so
  tenant staff can understand the correction later.
- The move reason should be free text only. Do not add preset reason choices for
  the first implementation; they create reporting categories the product has not
  agreed to maintain yet.
- The move-reason UI should use existing shared `@asym/ui` form primitives, the
  repo's Maia/Zinc design tokens, and the surrounding Support Hub modal/drawer
  form pattern. Do not hardcode colors, spacing, radius, or route-specific
  custom controls for this field.
- Move-reason validation should be intentionally light: trim whitespace, require
  5-500 characters after trimming, and do not enforce grammar, preset
  categories, special formatting, or a longer minimum that could block a quick
  routing correction.
- Moving an already routed Support Hub message should not send automatic staff
  email. Show the move in Support Hub activity and history instead.
- Do not create a Resend outbound email for routine message-move notifications
  in the first implementation. If in-app destination inbox alerts are added
  later, they should be a separate notification-settings decision.
- The original inbox should retain a quiet "moved to" activity or history entry
  after a message or conversation is moved. This entry should point to the
  destination inbox and move audit trail without keeping a duplicate replyable
  message in the original inbox.
- The original-inbox move marker should use existing Support Hub activity
  styling, shared `@asym/ui` primitives, and Maia/Zinc design tokens. Do not use
  a loud notification treatment, hardcoded colors, or custom route-specific
  badges for this marker.
- The destination inbox should show the moved message normally, with a quiet
  "moved from" activity or history entry that points back to the original inbox
  and move audit trail.
- The destination-inbox move marker should use existing Support Hub activity
  styling, shared `@asym/ui` primitives, and Maia/Zinc design tokens. Do not use
  a prominent banner, hardcoded colors, or custom route-specific controls for
  this marker.
- When a message or conversation is moved, keep the current assignee only if
  that agent still has access to the destination inbox in the owning tenant. If
  the assignee does not have destination inbox access, clear the assignee.
- Message-move audit should record whether the assignee was retained or cleared,
  including the previous assignee identity when one existed.
- If the assignee is cleared during a move, leave the message unassigned in the
  destination inbox queue. Do not automatically run destination-inbox
  round-robin and do not require the moving agent to choose a new assignee as
  part of the move.
- Existing destination-inbox assignment or automation rules may pick up the
  unassigned message later if the tenant has configured them, but that is a
  separate assignment workflow rather than a hidden side effect of moving the
  message.
- Keep labels and priority on the moved Support Hub message or conversation by
  default. The destination inbox staff may change labels or priority later, but
  moving the message should not erase useful context or require extra
  label/priority questions.
- Message-move audit should record that labels and priority were retained by
  default, including the priority value and label IDs present at move time.
- Keep the current Support Hub status on the moved message or conversation by
  default, including `open`, `pending`, `snoozed`, or `resolved`. Moving changes
  the inbox, not the work state.
- Message-move audit should record the retained status value present at move
  time.
- If the message or conversation is `resolved`, show a quiet confirmation before
  moving it. The move remains allowed, and the `resolved` status remains
  retained unless staff changes status through a separate status action.
- The resolved-move confirmation should use the existing Support Hub
  modal/drawer confirmation pattern, shared `@asym/ui` primitives, and Maia/Zinc
  design tokens. Do not use a loud banner, custom color treatment, or separate
  alert workflow.
- If the message or conversation is `snoozed`, keep the snooze timer by default,
  including the stored `snoozedUntil` value. Moving changes the inbox, not when
  the work should reappear.
- The move action must not clear or change snooze timing. Staff should use the
  normal snooze or unsnooze action if they want to change when the message
  reappears.
- Message-move audit should record the retained `snoozedUntil` value when the
  moved message or conversation is snoozed.
- Do not add a separate move-specific snooze note or warning when moving a
  snoozed message. The retained `snoozed` status and normal Support Hub snooze
  indicators are responsible for showing that the message remains snoozed.
- Bulk moving multiple Support Hub messages or conversations is allowed only
  when every item goes through the same safeguards as a single-message move:
  tenant-owned source and destination inbox checks, required reason,
  audit/history entries, assignee retention or clearing, label and priority
  retention, status and snooze retention, resolved confirmation when needed, and
  quiet original/destination move markers.
- Bulk move execution should be idempotent per moved message or conversation,
  not only per bulk request. Retry, replay, or partial failure recovery must not
  duplicate move audit entries or activity markers for items already moved.
- If Inngest is used for bulk move follow-up, fan out durable work per message
  or use per-message work claims so one failed item does not hide successful
  moves or force already-moved items to run again.
- Bulk move must not use reduced checks for speed. It may show a batch-level
  result summary to staff, but each item still needs item-level audit evidence.
- Bulk move uses one shared required free-text reason for the batch. Copy that
  reason into every item-level move audit entry.
- Each item-level audit entry must clearly say the move came from a batch move
  and include a stable `bulkMoveId` or equivalent operation identifier, actor,
  source inbox, destination inbox, moved item id, and retained or cleared move
  metadata needed for replay-safe investigation.
- A batch-level result summary or batch operation audit may supplement the
  item-level audit records, but it must not replace them.
- Bulk move may partially succeed. Successfully moved items should stay moved,
  failed items should stay unchanged in their original inbox, and staff should
  see a clear batch result summary with item-level success and failure states.
- Retrying or recovering a partially failed bulk move must target only failed
  items. It must not rerun successful item moves, duplicate successful move audit
  entries, or roll back successful moves because another item failed.
- Item-level bulk move failures should record safe, staff-readable failure
  reasons such as missing authorization, stale item state, or invalid
  destination. Do not expose provider secrets, workflow internals, stack traces,
  or cross-tenant details in staff-visible failure text.
- The batch result UI should include a `Retry failed` action when retryable
  failed items remain. This action should retry only failed items from the batch
  and must keep successful items untouched.
- `Retry failed` must call a product server endpoint or action that re-checks
  tenant authorization, reloads current item state, and creates or reuses product
  work claims before dispatching workflow retry work. The UI must not call
  Inngest or Resend directly.
- Repeat clicks on `Retry failed` should reuse the active retry attempt or return
  current retry status instead of creating duplicate workflow dispatches or
  duplicate item-level audit entries.
- Retry audit should link the retry attempt to the original `bulkMoveId` or
  equivalent operation identifier and record which failed items were retried.
- The retry action should use existing Support Hub controls, shared `@asym/ui`
  primitives, and Maia/Zinc design tokens. Do not introduce custom colors, loud
  banners, or route-specific controls for the first implementation.
- `Retry failed` should reuse the original bulk move reason. Do not ask staff
  for a second reason when the retry is part of the same batch correction.
- Retry audit should record that the original reason was reused, identify the
  retry attempt, and keep the original item-level move audit entries separate
  from retry-attempt audit records.
- If received-email body retrieval from Resend fails, keep the inbound email
  placeholder pending and retry body retrieval automatically through durable
  workflow steps. Do not route a Support Hub message from subject, sender, or
  placeholder metadata alone.
- If automatic body retrieval retries are exhausted, mark the placeholder as
  body retrieval failed and keep it visible to authorized tenant staff for safe
  retry. The retry must run through product authorization, product work claims,
  and workflow dispatch. Do not create an empty Support Hub message, delete the
  placeholder, or hide the failed inbound email.
- If a body retrieval retry is already active for the same tenant and inbound
  email, repeat staff clicks should reuse the active retry and return the
  current status instead of starting duplicate provider work.
- Support Hub messages should show a clear staff-visible attachment status when
  inbound attachments are pending, retrying, failed, or available. Do not expose
  Resend signed attachment URLs, raw attachment payloads, provider internals, or
  workflow step logs in that status.
- Authorized tenant staff should be able to request attachment retry from the
  Support Hub message for failed, pending, or stale inbound attachments. The
  retry must run through product authorization, product work claims, and
  workflow dispatch; the UI must never call Resend directly or receive API keys,
  signed attachment URLs, raw provider payloads, or attachment bytes as part of
  the retry request.
- If an attachment retry is already active for the same tenant, inbound email,
  and provider attachment identity when available, repeat staff clicks should
  reuse the active retry and return the current status instead of starting
  duplicate provider work.

Replay verification examples:

```sql
-- Expect zero duplicate rows when resend_event_id is present
select tenant_id, resend_event_id, count(*)
from public.email_events
where resend_event_id is not null
group by tenant_id, resend_event_id
having count(*) > 1;
```

```sql
-- Confirm a specific inbound message is still single-row idempotent
select resend_email_id, count(*)
from public.email_inbound_messages
where resend_email_id = '<email_id>'
group by resend_email_id;
```

## Notes

- Keep API keys server-side only.
- Use verified domains in production for deliverability.
- Do not expose tenant API keys in client logs or analytics.
