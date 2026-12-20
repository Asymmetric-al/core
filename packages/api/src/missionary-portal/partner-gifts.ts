import { knownCurrency } from "./currency";
import { loadPortalFieldPolicy, projectPortalRow } from "../projection/portal";
import { ownLegacyGiftNet } from "../shared/effective-legacy-gifts";
import { toApiHttpError } from "../shared/http-errors";
import { loadPostedEffectiveLinesForMissionary } from "../shared/line-based-gifts";
import { readAllPages } from "../shared/read-all-pages";

import type { MissionaryDonorActivity } from "./donors";
import type { PortalAssignment } from "../projection/portal";
import type { RequestSessionClient } from "../shared/request-session-client";

type Gift = {
  id: string;
  donor_id: string | null;
  gift_date: string;
  currency: string | null;
  amount: number;
};

export async function loadPartnerGifts(
  client: RequestSessionClient,
  assignment: PortalAssignment,
  namedIds: string[],
) {
  const histories = new Map<string, MissionaryDonorActivity[]>();

  if (namedIds.length === 0) {
    return histories;
  }

  const [postedLines, legacy, postedPolicies, legacyPolicies] =
    await Promise.all([
      loadPostedEffectiveLinesForMissionary(client),
      readAllPages(async (from, to) => {
        const { data, error } = await client
          .rpc("missionary_own_legacy_gifts")
          .select(
            "id, donor_id, amount, refund_amount, currency, status, gift_date",
          )
          .eq("tenant_id", assignment.tenantId)
          .in("donor_id", namedIds)
          .order("id")
          .range(from, to);

        if (error) {
          throw toApiHttpError(error, "Unable to load partner gifts");
        }

        return { data, error: null };
      }),
      loadPortalFieldPolicy(client, "missionary", "posted_gifts"),
      loadPortalFieldPolicy(client, "missionary", "donations"),
    ]);

  const named = new Set(namedIds);

  function add(gift: Gift, recordType: "posted_gifts" | "donations") {
    if (!gift.donor_id || !named.has(gift.donor_id) || gift.amount <= 0) {
      return;
    }

    const projected = projectPortalRow({
      surface: "missionary",
      recordType,
      purpose: "missionary.partners.list",
      policies: recordType === "posted_gifts" ? postedPolicies : legacyPolicies,
      assignment,
      readableFields: ["amount", "currency", "gift_date"],
      row: gift,
    });

    if (!projected.gift_date) {
      return;
    }

    const currency = knownCurrency(projected.currency);
    const history = histories.get(gift.donor_id) ?? [];
    history.push({
      id: `${gift.id}-${recordType}`,
      type: "gift",
      title: "Gift",
      status: "Received",
      date: projected.gift_date,
      amount:
        currency && Number.isSafeInteger(projected.amount)
          ? projected.amount
          : null,
      currency,
    });
    histories.set(gift.donor_id, history);
  }

  const posted = new Map<string, Gift>();

  for (const line of postedLines) {
    const donorId = line.is_anonymous ? null : line.donor_id;
    const gift = posted.get(line.posted_gift_id);
    const amount = Math.max(0, line.effective_amount_cents);

    if (gift) {
      gift.amount += amount;

      if (gift.donor_id !== donorId) {
        gift.donor_id = null;
      }
    } else {
      posted.set(line.posted_gift_id, {
        id: line.posted_gift_id,
        donor_id: donorId,
        gift_date: line.gift_date,
        currency: line.currency,
        amount,
      });
    }
  }

  for (const gift of posted.values()) {
    add(gift, "posted_gifts");
  }

  for (const row of legacy) {
    const gift = ownLegacyGiftNet(row);

    if (gift.status === "completed") {
      add(gift, "donations");
    }
  }

  for (const history of histories.values()) {
    history.sort(
      (left, right) =>
        (right.date ?? "").localeCompare(left.date ?? "") ||
        right.id.localeCompare(left.id),
    );
  }

  return histories;
}
