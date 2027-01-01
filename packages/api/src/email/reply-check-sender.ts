import type { MessageDocument } from "@asym/email/message-document";

import type { FrozenMailSender } from "./frozen-mail";

export type ReadySender = FrozenMailSender & {
  default_from_email: string;
  default_from_name: string;
};

export const readySender = (
  sender: FrozenMailSender | null,
): ReadySender | null =>
  sender?.is_connected &&
  sender.default_from_email &&
  sender.default_from_name &&
  sender.resend_api_key_encrypted
    ? {
        ...sender,
        default_from_email: sender.default_from_email,
        default_from_name: sender.default_from_name,
      }
    : null;

export const paragraphOf = (
  ...parts: { text: string; href?: string }[]
): MessageDocument["body"]["content"][number] => ({
  type: "paragraph",
  content: parts.map(({ text, href }) => ({
    type: "text",
    text,
    marks: href ? [{ type: "link", attrs: { href } }] : [],
  })),
});
