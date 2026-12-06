import { createHash } from "node:crypto";

import { ApiHttpError } from "../../shared/http-errors";
import { postedExecutionResult } from "../contribution-operations/types";

import type { ProcessContributionBatchInput } from "./types";
interface StaffItemSession {
  rpc(
    name: "apply_posted_gift_item",
    args: Record<string, unknown>,
  ): PromiseLike<{
    data: unknown;
    error: { code: string; hint?: string | null } | null;
  }>;
}

type Item = Parameters<
  ProcessContributionBatchInput["executeContributionAction"]
>[0];

export async function executePostedBatchItem(
  input: Item,
  batchIdentity: string,
  findGift: (donationId: string) => Promise<string | null>,
  staffSession: () => Promise<StaffItemSession>,
): Promise<boolean> {
  const { actionType, payload } = input;
  if (
    ![
      "refund",
      "amount_correction",
      "designation_correction",
      "fund_correction",
    ].includes(actionType)
  )
    return false;
  const giftId = await findGift(input.contributionId);
  if (!giftId) return false;
  if (!batchIdentity || !input.confirmationToken || !input.reason)
    throw new ApiHttpError(400, "Confirm this batch and give a reason.");
  const session = await staffSession();
  const hash = createHash("sha256")
    .update(
      JSON.stringify([
        input.tenantId,
        batchIdentity,
        input.contributionId.toLowerCase(),
      ]),
    )
    .digest("hex");
  const key = [
    hash.slice(0, 8),
    hash.slice(8, 12),
    "8" + hash.slice(13, 16),
    "b" + hash.slice(17, 20),
    hash.slice(20, 32),
  ].join("-");
  const action =
    actionType === "designation_correction" &&
    typeof payload.designation !== "string"
      ? "fund_correction"
      : actionType;
  const line = payload.lineId === undefined ? {} : { lineId: payload.lineId };
  const proposal =
    action === "refund" || action === "amount_correction"
      ? {
          amountCents: payload.amount,
          ...(action === "refund" && payload.lines !== undefined
            ? { lines: payload.lines }
            : {}),
        }
      : action === "designation_correction"
        ? { designation: payload.designation, ...line }
        : { fundId: payload.fundId, ...line };
  const { data, error } = await session.rpc("apply_posted_gift_item", {
    p_gift_id: giftId,
    p_command: key,
    p_action: action,
    p_proposal: proposal,
    p_revision: payload.revision ?? null,
    p_reason: input.reason,
    p_confirmed: true,
  });
  if (error) {
    if (error.code === "42501")
      throw new ApiHttpError(
        error.hint === "SESSION_EXPIRED" ? 401 : 403,
        error.hint === "SESSION_EXPIRED"
          ? "Sign in again."
          : "A current, permitted staff assignment is required.",
      );
    throw new ApiHttpError(
      error.code === "P0002" ? 404 : error.code === "22023" ? 400 : 409,
      "The posted gift could not be changed. Refresh the gift before retrying.",
    );
  }
  if (!postedExecutionResult.safeParse(data).success)
    throw new ApiHttpError(
      502,
      "Could not confirm the posted change. Retry the same batch.",
    );
  return true;
}
