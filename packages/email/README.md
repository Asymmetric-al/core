# Email Service (`packages/email`)

Resend email integration for multi-tenant email sending.

## Usage

```typescript
import { sendEmail, validateResendApiKey } from "@asym/email";

// Validate key
const { valid, warnings } = await validateResendApiKey("re_xxx");

// Send email
const result = await sendEmail("re_xxx", {
  to: { email: "user@example.com" },
  from: { email: "hello@yourapp.com", name: "App" },
  subject: "Hello",
  html: "<p>Hello!</p>",
  idempotencyKey: "welcome-email/user-123",
});
```

## Files

| File                  | Purpose                                                                 |
| --------------------- | ----------------------------------------------------------------------- |
| `index.ts`            | Public exports                                                          |
| `mailbox.ts`          | The identity of one email address (server only, `@asym/email/mailbox`)  |
| `constants.ts`        | Error codes, retry settings, limits and help links                      |
| `resend.ts`           | Barrel for `@asym/email/resend`                                         |
| `resend/`             | Client, key validation, sending, inbound email and webhook verification |
| `types.ts`            | Send, validation, webhook and inbound mail types                        |
| `message-document.ts` | Parts, limits and checks of a written message                           |
| `message-render.ts`   | HTML and plain text of a written message                                |

## Written messages

A message a person writes is one checked document: subject, preview line,
language, direction and a finite set of parts (`message-document.ts`). HTML
and plain text both come from it (`message-render.ts`); neither is taken from
a browser or made from the other.

```typescript
import {
  messageDocumentSchema,
  messageProblems,
} from "@asym/email/message-document";
import { renderMessage } from "@asym/email/message-render";

const checked = messageDocumentSchema.safeParse(input);

if (!checked.success) {
  return messageProblems(checked.error);
}

const { subject, html, text, evidence } = renderMessage({
  document: checked.data,
  frame: { organizationName: "Grace Fellowship" },
});
```

Three kinds of characters that a reader cannot see are refused: control
characters, characters that override the reading direction, and Unicode tag
characters outside the flags of England, Scotland and Wales, the only standard
flags spelled with them. The left-to-right and right-to-left marks stay allowed,
because Hebrew and Arabic text needs them. In the organization's own frame values
the refused characters become spaces instead. More than 30 accents on one letter
are refused, counted before and after NFC: NFC takes seconds on endless accents
and can turn one accent into two.

The same input always gives the same bytes. `evidence` names the renderer and
frame versions and the SHA-256 of the document, the HTML and the text. A
change to the output needs a new `MESSAGE_RENDERER` or `MESSAGE_FRAME` value.
`message-render.ts` runs on the server only.

## Prerequisites

1. Resend account with API key (needs sending access)
2. Verified sender (single sender or domain auth)

`sendEmail` rejects a send without an `idempotencyKey` (at most 256
characters); use a stable `<event-type>/<entity-id>` key. Single sends are
capped at 50 recipients (`RESEND_LIMITS.maxRecipientsPerEmail`);
bulk/campaign work should use explicit batching before calling Resend.

## Docs

See [docs/guides/features/resend-integration.md](/docs/guides/features/resend-integration.md) for full documentation.
