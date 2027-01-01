import { endUnsentProtectedLink } from "../identity/protected-links";

import type { MailRecordStatus } from "../email/gateway";

export interface IssuedLink {
  selector: string;
  verifierDigest: Buffer;
}

const NOT_SENT: Readonly<Record<MailRecordStatus, boolean>> = {
  pending: false,
  submitting: false,
  sent: false,
  failed: true,
  unknown: false,
  suppressed: true,
  not_sent: true,
  bounced: false,
  complained: false,
};

export const mailNotSent = (outcome: { status: MailRecordStatus }): boolean =>
  NOT_SENT[outcome.status];

export type LinkOutcome =
  | "sent"
  | "no-address"
  | "no-sender"
  | "no-login"
  | "limited"
  | "suppressed"
  | "not-admitted"
  | "leased"
  | "not-issued"
  | "lease-lost"
  | "send-failed"
  | "unavailable";

const REPORTED_AS: Readonly<Record<LinkOutcome, string | null>> = {
  sent: null,
  "no-address": null,
  "no-sender": null,
  "no-login": null,
  limited: null,
  suppressed: null,
  "not-admitted": null,
  leased: null,
  "not-issued": null,
  "lease-lost": null,
  "send-failed": "send_failed",
  unavailable: "unavailable",
};

export function reportLinkOutcome(label: string, outcome: LinkOutcome): void {
  const reported = REPORTED_AS[outcome];

  if (reported !== null) {
    console.error(`[auth] ${label}_link_${reported}`);
  }
}

export async function endUnsentLink(
  link: IssuedLink,
  kind: string,
): Promise<void> {
  let ended = false;

  try {
    ended = await endUnsentProtectedLink(link.selector, link.verifierDigest);
  } catch {
    ended = false;
  }

  if (!ended) {
    console.error(`[auth] ${kind}_link_not_ended`);
  }
}
