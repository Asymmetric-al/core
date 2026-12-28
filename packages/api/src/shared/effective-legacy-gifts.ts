import {
  adjustmentsCorrectCurrency,
  effectiveGiftCurrency,
} from "./gift-currency";
import { isText } from "./json-coerce";
import { readAllPages } from "./read-all-pages";
import {
  deriveEffectiveContribution,
  mapContributionAdjustmentRow,
} from "../admin/contribution-shared/effective-values";
import type { ContributionAdjustmentRecord } from "../admin/contribution-shared/effective-values";
import { normalizeSharedPaymentStatus } from "../admin/contribution-shared/row-contract";
import { toContributionCents } from "../admin/contribution-shared/row-inputs";

import type { RequestSessionClient } from "./request-session-client";
import type { Database } from "@asym/database/types";

export function splitCents(total: number, weights: number[]): number[] {
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0);

  if (weightSum <= 0) {
    return weights.map((_, index) => (index === 0 ? total : 0));
  }

  const parts = weights.map((weight) => ({
    weight,
    amount: Math.floor((total * weight) / weightSum),
  }));

  let remainder = total - parts.reduce((sum, part) => sum + part.amount, 0);
  const byWeight = [...parts].sort((left, right) => right.weight - left.weight);

  while (remainder > 0) {
    for (const part of byWeight) {
      part.amount += 1;
      remainder -= 1;

      if (remainder <= 0) {
        break;
      }
    }
  }

  return parts.map((part) => part.amount);
}

export interface LegacyGiftMoney {
  amount: number | string | null | undefined;
  currency?: string | null;
  refund_amount?: number | string | null;
  fund_id?: string | null;
  missionary_id?: string | null;
  status?: string | null;
}

export interface EffectiveLegacyGiftLine {
  amountCents: number;
  fundId: string | null;
  missionaryId: string | null;
}

export interface EffectiveLegacyGift {
  paymentStatus: string;
  settled: boolean;
  netAmountCents: number;
  lines: EffectiveLegacyGiftLine[];
}

export function effectiveLegacyGift(
  gift: LegacyGiftMoney,
  adjustments: ContributionAdjustmentRecord[],
): EffectiveLegacyGift {
  const { effective, effectiveDesignationLines } = deriveEffectiveContribution({
    adjustments,
    original: {
      amountCents: toContributionCents(gift.amount),
      fundId: gift.fund_id ?? null,
      missionaryId: gift.missionary_id ?? null,
      paymentStatus: gift.status ?? "pending",
    },
  });

  const netAmountCents = Math.max(
    0,
    effective.amountCents -
      Math.max(0, toContributionCents(gift.refund_amount)),
  );

  const designations =
    effectiveDesignationLines && effectiveDesignationLines.length > 0
      ? effectiveDesignationLines
      : [
          {
            amountCents: effective.amountCents,
            fundId: effective.fundId,
            missionaryId: effective.missionaryId,
          },
        ];

  const shares = splitCents(
    netAmountCents,
    designations.map((line) => Math.max(0, line.amountCents)),
  );

  return {
    paymentStatus: effective.paymentStatus,
    settled:
      normalizeSharedPaymentStatus(effective.paymentStatus) === "completed",
    netAmountCents,
    lines: designations.map((line, index) => ({
      amountCents: shares[index] ?? 0,
      fundId: line.fundId ?? null,
      missionaryId: line.missionaryId ?? null,
    })),
  };
}

export function legacyWorkerShareCents(
  gift: EffectiveLegacyGift,
  workerId: string,
): number {
  let share = 0;

  for (const line of gift.lines) {
    if (line.missionaryId === workerId) {
      share += line.amountCents;
    }
  }

  return share;
}

export function toWorkerLegacyGift<T extends LegacyGiftMoney>(
  gift: T,
  adjustments: ContributionAdjustmentRecord[],
  workerId: string,
):
  | (T & {
      amount: number;
      currency: string | null;
      refund_amount: number;
      status: string;
    })
  | null {
  const effective = effectiveLegacyGift(gift, adjustments);
  const share = legacyWorkerShareCents(effective, workerId);

  const currency = adjustmentsCorrectCurrency(adjustments)
    ? effectiveGiftCurrency(gift.currency, adjustments)
    : (gift.currency ?? null);

  if (!effective.settled) {
    return {
      ...gift,
      amount: share,
      currency,
      refund_amount: 0,
      status: effective.paymentStatus,
    };
  }

  if (effective.netAmountCents > 0 && share === 0) {
    return null;
  }

  return {
    ...gift,
    amount: share,
    currency,
    refund_amount: 0,
    status: share > 0 ? "completed" : "refunded",
  };
}

export function ownLegacyGiftNet<T extends LegacyGiftMoney>(
  gift: T,
): T & { amount: number; refund_amount: number; status: string } {
  const net = Math.max(
    0,
    toContributionCents(gift.amount) -
      Math.max(0, toContributionCents(gift.refund_amount)),
  );

  const settled =
    normalizeSharedPaymentStatus(gift.status ?? "pending") === "completed";

  const settledStatus = net > 0 ? "completed" : "refunded";

  return {
    ...gift,
    amount: net,
    refund_amount: 0,
    status: settled ? settledStatus : (gift.status ?? "pending"),
  };
}

export function holdsLegacyGift(
  gift: LegacyGiftMoney,
  adjustments: ContributionAdjustmentRecord[],
  workerId: string,
): boolean {
  return effectiveLegacyGift(gift, adjustments).lines.some(
    (line) => line.missionaryId === workerId,
  );
}

const ADJUSTMENT_CHUNK_SIZE = 150;

const ADJUSTMENT_COLUMNS =
  "id, donation_id, status, effective_values, created_at";

type AdjustmentRow = Pick<
  Database["public"]["Tables"]["contribution_adjustments"]["Row"],
  "id" | "donation_id" | "status" | "effective_values" | "created_at"
>;

function groupAdjustments(rows: AdjustmentRow[]) {
  const byDonationId = new Map<string, ContributionAdjustmentRecord[]>();

  for (const row of rows) {
    if (!isText(row.donation_id)) {
      continue;
    }

    const list = byDonationId.get(row.donation_id) ?? [];
    list.push(mapContributionAdjustmentRow(row));
    byDonationId.set(row.donation_id, list);
  }

  return byDonationId;
}

function chunks(ids: readonly string[]) {
  const unique = [...new Set(ids.filter(Boolean))];
  const result: string[][] = [];

  for (let start = 0; start < unique.length; start += ADJUSTMENT_CHUNK_SIZE) {
    result.push(unique.slice(start, start + ADJUSTMENT_CHUNK_SIZE));
  }

  return result;
}

async function readAdjustmentPages(
  page: (
    from: number,
    to: number,
  ) => PromiseLike<{
    data: AdjustmentRow[] | null;
    error: { code?: string; message: string } | null;
  }>,
  onError: (error: { code?: string; message: string }) => never,
) {
  return await readAllPages<AdjustmentRow>(async (from, to) => {
    const { data, error } = await page(from, to);

    if (error) {
      onError(error);
    }

    return {
      data: Array.isArray(data) ? data : [],
      error: null,
    };
  });
}

export async function loadAppliedLegacyAdjustments(
  reader: Pick<RequestSessionClient, "from">,
  donationIds: readonly string[],
  tenantId: string | undefined,
  onError: (error: { code?: string; message: string }) => never,
): Promise<Map<string, ContributionAdjustmentRecord[]>> {
  const rows: AdjustmentRow[] = [];

  for (const ids of chunks(donationIds)) {
    rows.push(
      ...(await readAdjustmentPages((from, to) => {
        let query = reader
          .from("contribution_adjustments")
          .select(ADJUSTMENT_COLUMNS)
          .eq("status", "applied")
          .in("donation_id", ids);

        if (tenantId) {
          query = query.eq("tenant_id", tenantId);
        }

        return query
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, to);
      }, onError)),
    );
  }

  return groupAdjustments(rows);
}
