/**
 * Effective contribution values (ADR-CD-004).
 *
 * Corrections and refunds never rewrite original donation truth. They are
 * persisted as immutable adjustment records linked to `donation.id`, and the
 * current effective view of a gift derives from the original donation plus
 * every applied adjustment in chronological order.
 */

import type { DesignationAllocationInput } from "./designation-set";
import type { LineBasedGiftLine } from "../../shared/line-based-gifts";

export interface ContributionAdjustmentEffectiveValues {
  amountCents?: number;
  fundId?: string | null;
  missionaryId?: string | null;
  paymentStatus?: string;
  /** Replacement designation lines for allocation corrections. */
  designationLines?: Array<{
    id: string;
    amountCents: number;
    fundId: string | null;
    missionaryId: string | null;
    memo: string | null;
  }>;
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

/** Maps a `contribution_adjustments` database row to an adjustment record. */
export function mapContributionAdjustmentRow(
  row: Record<string, unknown>,
): ContributionAdjustmentRecord {
  return {
    id: typeof row.id === "string" ? row.id : "",
    adjustmentType:
      typeof row.adjustment_type === "string" ? row.adjustment_type : "unknown",
    // Fail closed: only an explicit "applied" status affects effective values. The DB
    // CHECK constrains status to ('applied','reversed'); treating any unexpected value as
    // not-applied means an unapproved/unknown row can never change displayed financial truth.
    status: row.status === "applied" ? "applied" : "reversed",
    effectiveValues:
      typeof row.effective_values === "object" && row.effective_values !== null
        ? (row.effective_values as ContributionAdjustmentEffectiveValues)
        : {},
    reason: typeof row.reason === "string" ? row.reason : "",
    actorProfileId:
      typeof row.actor_profile_id === "string" ? row.actor_profile_id : null,
    sourceSurface:
      typeof row.source_surface === "string" ? row.source_surface : "api",
    createdAt:
      typeof row.created_at === "string"
        ? row.created_at
        : new Date(0).toISOString(),
  };
}

export function deriveEffectiveContribution(input: {
  original: OriginalContributionValues;
  adjustments: ContributionAdjustmentRecord[];
  postedLines?: LineBasedGiftLine[];
  originalAllocations?: DesignationAllocationInput[];
}): EffectiveContributionResult {
  const applied = input.adjustments
    .filter((adjustment) => adjustment.status === "applied")
    .sort(
      (left, right) =>
        new Date(left.createdAt).getTime() -
        new Date(right.createdAt).getTime(),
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
    if (!lines.length)
      throw new Error("The posted gift has no projection lines.");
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
        id: previous?.id ?? line.donation_id + ":" + line.line_number,
        amountCents: line.amount,
        fundId: line.fund_id,
        missionaryId: line.missionary_id,
        memo: previous?.memo ?? null,
      };
    });
  }

  const changedFields: string[] = (
    Object.keys(input.original) as Array<keyof OriginalContributionValues>
  ).filter((field) => effective[field] !== comparison[field]);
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
