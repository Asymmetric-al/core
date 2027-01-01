import type { JsonObject } from "@asym/database/types";

import { freezeCheckLetter } from "./reply-check-letter";
import type { CheckLetter } from "./reply-check-letter";

export const freezeRouteTest = ({
  publicAddress,
  ...check
}: Pick<CheckLetter, "checkId" | "mailbox" | "sender" | "tenantId"> & {
  publicAddress: string;
}): JsonObject =>
  freezeCheckLetter({
    ...check,
    purpose: "reply_route_check",
    replyTo: publicAddress,
    subject: "Reply to this message to test your Support email",
    paragraphs: [
      `Someone at ${check.sender.default_from_name} is testing the address ${publicAddress}.`,
      "Reply to this message. One word is enough. Don’t change who your reply goes to.",
      "The test is open for 24 hours. Your reply only completes the test, and nobody reads it.",
      "If you didn’t ask for this test, ignore this email.",
    ],
    lifetimeMs: 60 * 60_000,
  });
