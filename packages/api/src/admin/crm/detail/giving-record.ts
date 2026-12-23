import {
  effectiveLegacyGift,
  loadAppliedLegacyAdjustments,
} from "../../../shared/effective-legacy-gifts";
import type { EffectiveLegacyGiftLine } from "../../../shared/effective-legacy-gifts";
import { ApiHttpError, toApiHttpError } from "../../../shared/http-errors";
import { loadPostedEffectiveLinesForStaff } from "../../../shared/line-based-gifts";
import type { PostedEffectiveLineForStaff } from "../../../shared/line-based-gifts";
import { readAllPages } from "../../../shared/read-all-pages";

import type { RequestSessionClient } from "../../../shared/request-session-client";

export interface PersonPostedGift {
  id: string;
  donationId: string | null;
  giftDate: string;
  currency: string;
  currentCents: number;
  postedCents: number;
  postedAt: string | null;
  recordedOutsideAsym: boolean;
  lines: PostedEffectiveLineForStaff[];
}

export interface PersonLegacyGift {
  id: string;
  currency: string;
  netCents: number;
  lines: EffectiveLegacyGiftLine[];
}

export interface PersonGivingRecord {
  postedGifts: PersonPostedGift[];
  legacyGifts: PersonLegacyGift[];
}

interface PostedGiftHeaderRow {
  id: string;
  donation_id: string | null;
  amount: number | string;
  fee_cover_amount_cents: number | string | null;
  posted_at: string | null;
}

interface LegacyDonationRow {
  id: string;
  amount: number | string | null;
  currency: string | null;
  refund_amount: number | string | null;
  fund_id: string | null;
  missionary_id: string | null;
  status: string | null;
}

function wholeCents(value: number | string | null | undefined): number {
  const cents = Number(value ?? 0);

  if (!Number.isSafeInteger(cents)) {
    throw new ApiHttpError(
      500,
      "A gift amount is not a whole number of cents.",
    );
  }

  return cents;
}

async function readRows<T>(
  page: (
    from: number,
    to: number,
  ) => PromiseLike<{
    data: T[] | null;
    error: { code?: string; message: string } | null;
  }>,
  fallbackMessage: string,
): Promise<T[]> {
  return await readAllPages<T>(async (from, to) => {
    const { data, error } = await page(from, to);

    if (error) {
      throw toApiHttpError(error, fallbackMessage);
    }

    return { data: data ?? [], error: null };
  });
}

async function loadPostedGiftHeaders(
  client: RequestSessionClient,
  tenantId: string,
  donorId: string,
): Promise<PostedGiftHeaderRow[]> {
  return await readRows<PostedGiftHeaderRow>(
    (from, to) =>
      client
        .from("posted_gifts")
        .select("id, donation_id, amount, fee_cover_amount_cents, posted_at")
        .eq("tenant_id", tenantId)
        .eq("donor_id", donorId)
        .order("id")
        .range(from, to),
    "Failed to load the person's posted gifts.",
  );
}

async function loadSettledLegacyGifts(
  client: RequestSessionClient,
  tenantId: string,
  donorId: string,
): Promise<PersonLegacyGift[]> {
  const rows = await readRows<LegacyDonationRow>(
    (from, to) =>
      client
        .from("donations")
        .select(
          "id, amount, currency, refund_amount, fund_id, missionary_id, status",
        )
        .eq("tenant_id", tenantId)
        .eq("donor_id", donorId)
        .neq("intake_format", "line_based")
        .order("id")
        .range(from, to),
    "Failed to load the person's legacy gifts.",
  );

  if (rows.length === 0) {
    return [];
  }

  const adjustments = await loadAppliedLegacyAdjustments(
    client,
    rows.map((row) => row.id),
    tenantId,
    (error) => {
      throw toApiHttpError(error, "Failed to load contribution corrections.");
    },
  );

  return rows.flatMap((row) => {
    const gift = effectiveLegacyGift(row, adjustments.get(row.id) ?? []);

    return gift.settled && gift.netAmountCents > 0
      ? [
          {
            id: row.id,
            currency: (row.currency ?? "usd").toLowerCase(),
            netCents: gift.netAmountCents,
            lines: gift.lines,
          },
        ]
      : [];
  });
}

export async function loadPersonGivingRecord(
  client: RequestSessionClient,
  tenantId: string,
  donorId: string,
): Promise<PersonGivingRecord> {
  const [lines, headers, legacyGifts] = await Promise.all([
    loadPostedEffectiveLinesForStaff(client, { donorId }),
    loadPostedGiftHeaders(client, tenantId, donorId),
    loadSettledLegacyGifts(client, tenantId, donorId),
  ]);

  const headersById = new Map(headers.map((header) => [header.id, header]));

  const missingHeaderIds = [
    ...new Set(
      lines
        .map((line) => line.posted_gift_id)
        .filter((id) => !headersById.has(id)),
    ),
  ];

  if (missingHeaderIds.length > 0) {
    const { data: retryHeaders, error: retryError } = await client
      .from("posted_gifts")
      .select("id, donation_id, amount, fee_cover_amount_cents, posted_at")
      .eq("tenant_id", tenantId)
      .eq("donor_id", donorId)
      .in("id", missingHeaderIds);

    if (retryError) {
      throw toApiHttpError(
        retryError,
        "Failed to load the person's posted gifts.",
      );
    }

    for (const header of retryHeaders ?? []) {
      headersById.set(header.id, header);
    }
  }

  const giftsById = new Map<string, PersonPostedGift>();

  for (const line of lines) {
    let gift = giftsById.get(line.posted_gift_id);

    if (!gift) {
      const header = headersById.get(line.posted_gift_id);

      if (!header) {
        throw new ApiHttpError(
          500,
          "A posted gift line came back without its gift.",
        );
      }

      gift = {
        id: line.posted_gift_id,
        donationId: header.donation_id,
        giftDate: line.gift_date,
        currency: line.currency,
        currentCents: 0,
        postedCents:
          wholeCents(header.amount) - wholeCents(header.fee_cover_amount_cents),
        postedAt: header.posted_at,
        recordedOutsideAsym: line.recorded_outside_asym,
        lines: [],
      };
      giftsById.set(gift.id, gift);
    }

    gift.currentCents += Math.max(0, line.effective_amount_cents);
    gift.lines.push(line);
  }

  return {
    postedGifts: [...giftsById.values()],
    legacyGifts,
  };
}
