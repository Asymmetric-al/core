import type { JsonObject } from "@asym/database/types";

import { freezeCheckLetter } from "./reply-check-letter";
import type { CheckLetter } from "./reply-check-letter";
import { shownMailboxCode } from "./reply-mailbox-code";

export const freezeMailboxCode = ({
  code,
  ...check
}: Pick<CheckLetter, "checkId" | "mailbox" | "sender" | "tenantId"> & {
  code: string;
}): JsonObject =>
  freezeCheckLetter({
    ...check,
    purpose: "reply_mailbox_check",
    subject: "Confirm that you can read this mailbox",
    paragraphs: [
      `Someone at ${check.sender.default_from_name} asked us to check that they can read this mailbox.`,
      `Your code: ${shownMailboxCode(code)}`,
      "Type it on the page that asked for it. It works for 15 minutes.",
      "Don’t forward this email. If you didn’t ask for a code, ignore this email and tell nobody the code.",
      "Nobody reads answers to this email.",
    ],
    lifetimeMs: 15 * 60_000,
  });
