import type { JsonObject } from "@asym/database/types";
import { prepareEmail } from "@asym/email";
import { MESSAGE_RENDERER, renderMessage } from "@asym/email/message-render";

import { freezeMail } from "./frozen-mail";
import { paragraphOf } from "./reply-check-sender";
import type { ReadySender } from "./reply-check-sender";

export type ReplyCheckPurpose = "reply_mailbox_check" | "reply_route_check";

export interface CheckLetter {
  tenantId: string;
  purpose: ReplyCheckPurpose;
  checkId: string;
  mailbox: string;
  replyTo?: string;
  sender: ReadySender;
  subject: string;
  paragraphs: readonly string[];
  lifetimeMs: number;
}

export function freezeCheckLetter({
  tenantId,
  purpose,
  checkId,
  mailbox,
  replyTo,
  sender,
  subject,
  paragraphs,
  lifetimeMs,
}: CheckLetter): JsonObject {
  const letter = renderMessage({
    document: {
      schema: "message_document@1",
      locale: "en",
      direction: "ltr",
      subject,
      preheader: "",
      body: {
        type: "doc",
        content: paragraphs.map((text) => paragraphOf({ text })),
      },
    },
    frame: { organizationName: sender.default_from_name },
  });

  return freezeMail({
    tenantId,
    purpose,
    sourceId: checkId,
    recipientId: checkId,
    recipientRef: `${purpose}_${checkId}`,
    profileRef: purpose,
    submissionKey: `${purpose.replaceAll("_", "-")}/${checkId}`,
    sender,
    email: prepareEmail({
      from: {
        email: sender.default_from_email,
        name: sender.default_from_name,
      },
      to: { email: mailbox },
      replyTo: replyTo === undefined ? undefined : { email: replyTo },
      subject: letter.subject,
      html: letter.html,
      text: letter.text,
      tags: [],
    }),
    artifactVersion: `${purpose}@1`,
    rendererVersion: MESSAGE_RENDERER,
    expiresAt: new Date(Date.now() + lifetimeMs),
  }).frozen;
}
