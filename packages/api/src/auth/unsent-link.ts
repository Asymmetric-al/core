import { endUnsentProtectedLink } from "../identity/protected-links";

import type { MailRecordStatus } from "../email/gateway";

export interface IssuedLink {
  selector: string;
  verifierDigest: Buffer;
}

const NOT_SENT: ReadonlySet<MailRecordStatus> = new Set([
  "suppressed",
  "not_sent",
  "failed",
]);

export const mailNotSent = (outcome: { status: MailRecordStatus }): boolean =>
  NOT_SENT.has(outcome.status);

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
