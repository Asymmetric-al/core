import { ApiHttpError } from "../../shared/api-http-error";

import type { RequestSessionClient } from "../../shared/request-session-client";
import type { SharedContributionDispute } from "@asym/database/types";

const DISPUTE_ID_CHUNK = 150;

export interface SharedGiftDisputeSource {
  donation_id: string;
  status: string;
  amount_cents: number;
  gift_cents: number;
  reserved_cents: number;
  currency: string;
}

export function summarizeSharedGiftDisputes(
  rows: readonly SharedGiftDisputeSource[],
): Map<string, SharedContributionDispute> {
  const disputes = new Map<string, SharedContributionDispute>();

  for (const row of rows) {
    const state = row.status === "open" ? "open" : "lost";
    const current = disputes.get(row.donation_id);

    if (current?.state === "open" && state === "lost") {
      continue;
    }

    const before = current?.state === state ? current : null;
    const ofGift = state === "open" ? row.reserved_cents : row.gift_cents;
    const amountCents = (before?.amountCents ?? 0) + ofGift;

    const disputedCents =
      (before?.disputedCents ?? before?.amountCents ?? 0) + row.amount_cents;

    const summary: SharedContributionDispute = {
      state,
      amountCents,
      currencyCode: row.currency.toUpperCase(),
    };

    if (disputedCents > amountCents) {
      summary.disputedCents = disputedCents;
    }

    disputes.set(row.donation_id, summary);
  }

  return disputes;
}

export async function loadSharedGiftDisputes(
  client: Pick<RequestSessionClient, "from">,
  tenantId: string,
  donationIds: Iterable<string>,
): Promise<Map<string, SharedContributionDispute>> {
  const ids = [...new Set(donationIds)];
  const chunks: string[][] = [];

  for (let start = 0; start < ids.length; start += DISPUTE_ID_CHUNK) {
    chunks.push(ids.slice(start, start + DISPUTE_ID_CHUNK));
  }

  const pages = await Promise.all(
    chunks.map(async (chunk) => {
      const { data, error } = await client
        .from("gift_disputes")
        .select(
          "donation_id, status, amount_cents, gift_cents, reserved_cents, currency",
        )
        .eq("tenant_id", tenantId)
        .in("donation_id", chunk)
        .in("status", ["open", "lost"]);

      if (error) {
        throw new ApiHttpError(500, "Could not read the gifts' disputes.");
      }

      return data;
    }),
  );

  return summarizeSharedGiftDisputes(pages.flat());
}
