import type { SupportConversation } from "../types";

export const REQUEST_CHANNEL_LABELS = {
  phone: "Phone",
  in_person: "In person",
} as const;

export type RequestChannel = keyof typeof REQUEST_CHANNEL_LABELS;

export function requestChannel({
  channel,
}: Pick<SupportConversation, "channel">): RequestChannel | null {
  return channel === "email" ? null : channel;
}

export function contactLabel({
  externalContactName,
  externalContactEmail,
}: Pick<
  SupportConversation,
  "externalContactName" | "externalContactEmail"
>): string {
  return externalContactName ?? externalContactEmail ?? "No name given";
}

export function contactLine(row: SupportConversation): string | null {
  const channel = requestChannel(row);

  if (channel) {
    return [REQUEST_CHANNEL_LABELS[channel], row.requestCallback]
      .filter(Boolean)
      .join(" · ");
  }

  return row.externalContactName ? row.externalContactEmail : null;
}

export function lastActivityAt({
  lastMessageAt,
  createdAt,
}: Pick<SupportConversation, "lastMessageAt" | "createdAt">): string {
  return lastMessageAt ?? createdAt;
}
