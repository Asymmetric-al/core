/**
 * Effective contribution values (ADR-CD-004).
 *
 * Corrections and refunds never rewrite original donation truth. They are
 * persisted as immutable adjustment records linked to `donation.id`, and the
 * current effective view of a gift derives from the original donation plus
 * every applied adjustment in chronological order.
 */

import { z } from "zod";

import { ApiHttpError } from "../../shared/api-http-error";
import { isObjectValue, isText } from "../../shared/json-coerce";

import type { DesignationAllocationInput } from "./designation-set";
import type { LineBasedGiftLine } from "../../shared/line-based-gifts";

export interface ContributionAdjustmentEffectiveValues {
  amountCents?: number;
  fundId?: string | null;
  missionaryId?: string | null;
  paymentStatus?: string;
  /** Replacement designation lines for allocation corrections. */
  designationLines?: {
    id: string;
    amountCents: number;
    fundId: string | null;
    missionaryId: string | null;
    memo: string | null;
  }[];
}

export interface ContributionAdjustmentRecord {
  id: string;
  adjustmentType: string;
  status: "applied" | "reversed";
  effectiveValues: ContributionAdjustmentEffectiveValues;
  reason: string;
  actorProfileId: string | null;
  sourceSurface: string;
  createdAt: string;
}

export interface OriginalContributionValues {
  amountCents: number;
  fundId: string | null;
  missionaryId: string | null;
  paymentStatus: string;
}

export interface EffectiveContributionResult {
  effective: OriginalContributionValues;
  /**
   * Replacement designation lines from the latest applied allocation
   * adjustment, if any. `null` means the staged allocation lines stand.
   */
  effectiveDesignationLines: NonNullable<
    ContributionAdjustmentEffectiveValues["designationLines"]
  > | null;
  changedFields: string[];
  materiallyDiffers: boolean;
}

export function effectiveDesignationAllocations(
  lines: NonNullable<EffectiveContributionResult["effectiveDesignationLines"]>,
  postedLines?: readonly LineBasedGiftLine[],
): DesignationAllocationInput[] {
  return lines.map((line, index) => ({
    id: line.id,
    amount: line.amountCents,
    fund_id: line.fundId,
    missionary_id: line.missionaryId,
    memo: line.memo,
    is_fee_cover: postedLines?.[index]?.is_fee_cover ?? null,
  }));
}

export interface ContributionAdjustmentRowInput {
  id?: unknown;
  donation_id?: unknown;
  adjustment_type?: unknown;
  status?: unknown;
  effective_values?: unknown;
  reason?: unknown;
  actor_profile_id?: unknown;
  source_surface?: unknown;
  created_at?: unknown;
}

const adjustmentDesignationLineSchema = z.looseObject({
  id: z.string(),
  amountCents: z.number(),
  fundId: z.string().nullable().default(null),
  missionaryId: z.string().nullable().default(null),
  memo: z.string().nullable().default(null),
});

const adjustmentEffectiveValuesSchema = z.looseObject({
  amountCents: z.number().optional(),
  fundId: z.string().nullable().optional(),
  missionaryId: z.string().nullable().optional(),
  paymentStatus: z.string().optional(),
  designationLines: z.array(adjustmentDesignationLineSchema).optional(),
});

/** Maps a `contribution_adjustments` database row to an adjustment record. */
export function mapContributionAdjustmentRow(
  row: ContributionAdjustmentRowInput,
): ContributionAdjustmentRecord {
  const values = adjustmentEffectiveValuesSchema.safeParse(
    row.effective_values,
  );

  if (
    !values.success &&
    row.status === "applied" &&
    isObjectValue(row.effective_values)
  ) {
    throw new ApiHttpError(500, "Invalid contribution adjustment.");
  }

  return {
    id: isText(row.id) ? row.id : "",
    adjustmentType: isText(row.adjustment_type)
      ? row.adjustment_type
      : "unknown",
    status: row.status === "applied" ? "applied" : "reversed",
    effectiveValues: values.success ? values.data : {},
    reason: isText(row.reason) ? row.reason : "",
    actorProfileId: isText(row.actor_profile_id) ? row.actor_profile_id : null,
    sourceSurface: isText(row.source_surface) ? row.source_surface : "api",
    createdAt: isText(row.created_at)
      ? row.created_at
      : new Date(0).toISOString(),
  };
}

function creationTime(createdAt: string) {
  const fraction = /\.\d+/.exec(createdAt)?.[0] ?? "";
  const wholeSecond = Date.parse(createdAt.replace(fraction, ""));

  if (Number.isNaN(wholeSecond)) {
    return { wholeSecond: -Infinity, fraction: 0 };
  }

  return { wholeSecond, fraction: Number(fraction) };
}

function compareAdjustmentIds(leftId: string, rightId: string): number {
  if (leftId < rightId) {
    return -1;
  }

  if (leftId > rightId) {
    return 1;
  }

  return 0;
}

export function orderContributionAdjustments(
  adjustments: ContributionAdjustmentRecord[],
): ContributionAdjustmentRecord[] {
  return adjustments
    .map((adjustment) => ({
      adjustment,
      time: creationTime(adjustment.createdAt),
    }))
    .sort(
      (left, right) =>
        left.time.wholeSecond - right.time.wholeSecond ||
        left.time.fraction - right.time.fraction ||
        compareAdjustmentIds(left.adjustment.id, right.adjustment.id),
    )
    .map(({ adjustment }) => adjustment);
}

export function contributionAdjustmentRecordedBy(
  adjustment: Pick<ContributionAdjustmentRecord, "createdAt">,
  instant: Date,
): boolean {
  const { wholeSecond, fraction } = creationTime(adjustment.createdAt);
  const second = Math.floor(instant.getTime() / 1000) * 1000;

  return (
    wholeSecond !== -Infinity &&
    (wholeSecond < second ||
      (wholeSecond === second &&
        fraction <= (instant.getTime() - second) / 1000))
  );
}

export function deriveEffectiveContribution(input: {
  original: OriginalContributionValues;
  adjustments: ContributionAdjustmentRecord[];
  postedLines?: LineBasedGiftLine[];
  originalAllocations?: DesignationAllocationInput[];
}): EffectiveContributionResult {
  const applied = orderContributionAdjustments(
    input.adjustments.filter((adjustment) => adjustment.status === "applied"),
  );

  const effective: OriginalContributionValues = { ...input.original };

  let effectiveDesignationLines: EffectiveContributionResult["effectiveDesignationLines"] =
    null;

  for (const adjustment of applied) {
    const values = adjustment.effectiveValues;

    if (values.amountCents !== undefined) {
      effective.amountCents = values.amountCents;
    }

    if (values.fundId !== undefined) {
      effective.fundId = values.fundId;
    }

    if (values.missionaryId !== undefined) {
      effective.missionaryId = values.missionaryId;
    }

    if (values.paymentStatus !== undefined) {
      effective.paymentStatus = values.paymentStatus;
    }

    if (values.designationLines !== undefined) {
      effectiveDesignationLines = values.designationLines;
    }
  }

  let designationsChanged = effectiveDesignationLines !== null;
  const comparison = { ...input.original };

  if (input.postedLines) {
    const lines = input.postedLines;

    if (!lines.length) {
      throw new Error("The posted gift has no projection lines.");
    }

    effective.amountCents = lines.reduce(
      (total, line) => total + line.amount,
      0,
    );
    const designated = lines.filter((line) => !line.is_fee_cover);
    const single = designated.length === 1 ? designated[0] : undefined;
    effective.fundId = single?.fund_id ?? null;
    effective.missionaryId = single?.missionary_id ?? null;
    const staged = input.originalAllocations ?? [];

    const originals = new Map(
      staged.map((line, index) => [line.line_number ?? index + 1, line]),
    );

    const originalWorker = (
      original: DesignationAllocationInput | undefined,
      posted: LineBasedGiftLine | undefined,
    ) =>
      original?.missionary_id ??
      (original?.fund_id && original.fund_id === posted?.fund_id
        ? posted.missionary_id
        : null);

    if (originals.size) {
      const originalTarget =
        designated.length === 1 && single
          ? originals.get(single.line_number)
          : undefined;

      comparison.fundId = originalTarget?.fund_id ?? null;
      comparison.missionaryId = originalWorker(originalTarget, single);
    }

    designationsChanged =
      originals.size > 0 &&
      (originals.size !== lines.length ||
        lines.some((line) => {
          const previous = originals.get(line.line_number);

          return (
            !previous ||
            previous.amount !== line.amount ||
            previous.fund_id !== line.fund_id ||
            originalWorker(previous, line) !== line.missionary_id
          );
        }));
    effectiveDesignationLines = lines.map((line) => {
      const previous = originals.get(line.line_number);

      return {
        id: previous?.id ?? `${line.donation_id}:${line.line_number}`,
        amountCents: line.amount,
        fundId: line.fund_id,
        missionaryId: line.missionary_id,
        memo: previous?.memo ?? null,
      };
    });
  }

  const originalFields: readonly (keyof OriginalContributionValues)[] = [
    "amountCents",
    "fundId",
    "missionaryId",
    "paymentStatus",
  ];

  const changedFields: string[] = originalFields.filter(
    (field) => effective[field] !== comparison[field],
  );

  if (designationsChanged) {
    changedFields.push("designationLines");
  }

  return {
    effective,
    effectiveDesignationLines,
    changedFields,
    materiallyDiffers: changedFields.length > 0,
  };
}
