import { rpcArgs } from "@asym/database/types";
import type { Database } from "@asym/database/types";
import { z } from "zod";

import {
  StaffAdoption,
  StaffAllocation,
  StaffCommitment,
} from "../../donate/recurring-contract";
import type {
  RecurringDispatchPort,
  StaffCommitmentRow,
} from "../../donate/recurring-contract";
import { staffRefusalError } from "../../identity/staff-refusal";
import { ApiHttpError } from "../../shared/api-http-error";
import { logApiError, toApiHttpError } from "../../shared/http-errors";

export const STAFF_COMMITMENT_LIMIT = 50;

export const COMMITMENT_STATUSES = [
  "pending",
  "active",
  "past_due",
  "stop_pending",
  "cancelled",
  "not_started",
] as const;

type DatabaseError = { code?: string; message: string; hint?: string };

type StaffCommand =
  | "staff_recurring_commitments"
  | "staff_recurring_withheld"
  | "cancel_recurring_staff"
  | "adopt_recurring_invoice_case";

export interface RecurringSession {
  rpc: <Name extends StaffCommand>(
    fn: Name,
    args: Database["public"]["Functions"][Name]["Args"],
  ) => PromiseLike<{ data: unknown; error: DatabaseError | null }>;
}

const REFUSALS = new Map([
  [
    "40001",
    {
      status: 409,
      message: "This monthly gift changed. Reload it and try again.",
    },
  ],
  [
    "55000",
    {
      status: 409,
      message:
        "Core no longer controls this monthly gift. Cancel it in the payment provider's dashboard.",
    },
  ],
  ["P0002", { status: 404, message: "Monthly gift not found." }],
  ["22023", { status: 400, message: "Invalid request." }],
]);

export function recurringRefusal(
  error: DatabaseError,
  fallback: string,
): ApiHttpError {
  const staff = staffRefusalError(error);

  if (staff) {
    return staff;
  }

  const refusal = error.code ? REFUSALS.get(error.code) : undefined;

  if (refusal) {
    return new ApiHttpError(refusal.status, refusal.message);
  }

  return toApiHttpError(error, fallback);
}

type StaffFilter = {
  donorId?: string | null;
  status?: string | null;
  after?: string | null;
  limit?: number;
};

export function staffCommitmentsArgs(tenantId: string, filter: StaffFilter) {
  return rpcArgs("staff_recurring_commitments", {
    p_tenant: tenantId,
    p_donor: filter.donorId ?? null,
    p_status: filter.after
      ? `${filter.status ?? ""}@${filter.after}`
      : (filter.status ?? null),
    p_limit: filter.limit ?? STAFF_COMMITMENT_LIMIT,
  });
}

export function staffCancelArgs(
  tenantId: string,
  groupId: string,
  input: { reason: string; revision: number; key: string },
) {
  return {
    p_tenant: tenantId,
    p_group: groupId,
    p_reason: input.reason,
    p_rev: input.revision,
    p_key: input.key,
  };
}

export async function staffCommitmentWithheld(
  session: RecurringSession,
  tenantId: string,
  donorId: string,
): Promise<boolean> {
  const { data, error } = await session.rpc("staff_recurring_withheld", {
    p_tenant: tenantId,
    p_donor: donorId,
  });

  if (error) {
    throw recurringRefusal(error, "Failed to load monthly gifts.");
  }

  const parsed = z.boolean().safeParse(data);

  if (!parsed.success) {
    throw new ApiHttpError(500, "Failed to load monthly gifts.");
  }

  return parsed.data;
}

export async function listStaffCommitments(
  session: RecurringSession,
  tenantId: string,
  filter: StaffFilter,
): Promise<StaffCommitmentRow[]> {
  const { data, error } = await session.rpc(
    "staff_recurring_commitments",
    staffCommitmentsArgs(tenantId, filter),
  );

  if (error) {
    throw recurringRefusal(error, "Failed to load monthly gifts.");
  }

  const parsed = z.array(StaffCommitment).safeParse(data);

  if (!parsed.success) {
    throw new ApiHttpError(500, "Failed to load monthly gifts.");
  }

  return parsed.data;
}

const cancelAnswer = z.object({
  outcome: z.enum(["stop_requested", "already_stopping", "already_ended"]),
  group_id: z.uuid(),
  status: z.enum(COMMITMENT_STATUSES),
  revision: z.int().nonnegative(),
  op_id: z.uuid().nullable(),
});

export type StaffCancelAnswer = z.infer<typeof cancelAnswer>;

export async function cancelCommitmentAsStaff(
  session: RecurringSession,
  tenantId: string,
  groupId: string,
  input: { reason: string; revision: number; key: string },
  dispatch?: RecurringDispatchPort,
): Promise<StaffCancelAnswer> {
  const { data, error } = await session.rpc(
    "cancel_recurring_staff",
    staffCancelArgs(tenantId, groupId, input),
  );

  if (error) {
    throw recurringRefusal(error, "Failed to cancel the monthly gift.");
  }

  const parsed = cancelAnswer.safeParse(data);

  if (!parsed.success) {
    throw new ApiHttpError(500, "Failed to cancel the monthly gift.");
  }

  if (dispatch && parsed.data.op_id) {
    try {
      await dispatch.sendOperation(parsed.data.op_id);
    } catch (sendError) {
      logApiError("recurring.staff_cancel.dispatch", sendError);
    }
  }

  return parsed.data;
}

export const adoptLine = StaffAllocation;

export type AdoptCaseAnswer = z.infer<typeof StaffAdoption>;

export async function adoptInvoiceCase(
  session: RecurringSession,
  tenantId: string,
  caseId: string,
  input: { lines: z.infer<typeof adoptLine>[]; reason: string },
): Promise<AdoptCaseAnswer> {
  const { data, error } = await session.rpc("adopt_recurring_invoice_case", {
    p_tenant: tenantId,
    p_case: caseId,
    p_lines: input.lines,
    p_reason: input.reason,
  });

  if (error?.code === "55000") {
    throw new ApiHttpError(
      409,
      "This payment is no longer available for adoption.",
    );
  }

  if (error) {
    throw recurringRefusal(error, "Failed to adopt the invoice.");
  }

  const parsed = StaffAdoption.safeParse(data);

  if (!parsed.success || parsed.data.case_id !== caseId.toLowerCase()) {
    throw new ApiHttpError(500, "Failed to adopt the invoice.");
  }

  return parsed.data;
}
