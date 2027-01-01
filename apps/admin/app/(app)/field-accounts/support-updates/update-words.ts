import type { SupportUpdates } from "@asym/api/field-accounts/support-updates/answer";

export const KINDS = [
  { kind: "gift", title: "A gift arrives" },
  { kind: "giftReversal", title: "A gift is reversed" },
] as const satisfies readonly { kind: keyof SupportUpdates; title: string }[];

export const CHANNELS = [
  { channel: "inApp", label: "In the app", words: "in the app" },
  { channel: "email", label: "By email", words: "by email" },
] as const satisfies readonly {
  channel: keyof SupportUpdates["gift"];
  label: string;
  words: string;
}[];

export const isAnyOn = (...all: readonly SupportUpdates[]) =>
  KINDS.some(({ kind }) =>
    CHANNELS.some(({ channel }) =>
      all.every((updates) => updates[kind][channel]),
    ),
  );

export const sentWords = (words: string, isSent: boolean) =>
  isSent ? words : `${words} (not sent yet)`;
