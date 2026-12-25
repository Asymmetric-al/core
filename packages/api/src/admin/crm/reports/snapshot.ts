import { z } from "zod";

import { ApiHttpError } from "../../../shared/http-errors";

import type { AdminCrmReportParams } from "./query";
import type { RequestSessionClient } from "../../../shared/request-session-client";
import type { CrmReportSlice } from "@asym/database/types";

export const CRM_REPORT_DONATION_LIMIT = 50_000;

export const CRM_REPORT_TOO_LARGE_MESSAGE =
  "This period holds too much giving to add up at once. Choose a shorter period.";

const TOO_MANY_GIFTS_MESSAGE =
  "There are too many gifts to add up right now. Try again in a few minutes.";

const STATEMENT_TIMEOUT = "57014";

const amountSchema = z.object({
  currency: z.string().nullable(),
  amount_cents: z.int(),
});

const rowSchema = z.object({
  id: z.string(),
  label: z.string(),
  status: z.string().nullable(),
  amounts: z
    .array(
      amountSchema.extend({
        gift_count: z.int(),
        donor_count: z.int(),
        last_gift_date: z.iso.date(),
      }),
    )
    .min(1),
  gift_count: z.int(),
  donor_count: z.int(),
  last_gift_date: z.iso.date(),
  anonymous: z.boolean(),
  fund_kind: z.literal("organization").nullable(),
  restriction_class: z.string().nullable(),
});

const snapshotSchema = z.object({
  completeness: z.object({
    gift_limit: z.int(),
    included_gift_count: z.int(),
    within_limit: z.boolean(),
    unresolved_reference_count: z.int(),
  }),
  totals: z.object({
    gift_count: z.int(),
    donor_count: z.int(),
    row_count: z.int(),
    amounts: z.array(amountSchema),
  }),
  rows: z.array(rowSchema),
  members: z
    .object({
      donation_ids: z.array(z.string()),
      gifts_without_donation: z.int(),
      posted_gift_ids: z.array(z.string()).default([]),
    })
    .nullable(),
});

export type StaffReportSnapshot = z.infer<typeof snapshotSchema>;

export type StaffReportSnapshotRow = StaffReportSnapshot["rows"][number];

function dayAfter(date: string): string | null {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + 1);

  return day.getUTCFullYear() > 9999 ? null : day.toISOString().slice(0, 10);
}

export async function readStaffReportSnapshot(input: {
  sessionClient: RequestSessionClient;
  slice: CrmReportSlice;
  filters: AdminCrmReportParams["filters"];
  purpose: "view" | "export" | "members";
  fundId?: string | null;
  giftLimit?: number;
}): Promise<StaffReportSnapshot> {
  const { dateFrom, dateTo, fundKind, search } = input.filters;

  const { data, error } = await input.sessionClient.rpc(
    "staff_giving_report_snapshot",
    {
      p_slice: input.slice,
      p_from: dateFrom?.slice(0, 10) ?? null,
      p_to_exclusive: dateTo ? dayAfter(dateTo.slice(0, 10)) : null,
      p_filters: {
        purpose: input.purpose,
        search,
        fundKind: fundKind ?? null,
        fundId: input.fundId ?? null,
      },
      p_gift_limit: input.giftLimit ?? CRM_REPORT_DONATION_LIMIT,
    },
  );

  if (error?.code === STATEMENT_TIMEOUT) {
    throw new ApiHttpError(
      422,
      input.purpose === "members"
        ? TOO_MANY_GIFTS_MESSAGE
        : CRM_REPORT_TOO_LARGE_MESSAGE,
      undefined,
      undefined,
      { cause: error },
    );
  }

  if (error) {
    throw new Error("Failed to load the giving report.", { cause: error });
  }

  const snapshot = snapshotSchema.safeParse(data);

  if (!snapshot.success) {
    throw new Error("The giving report has an unexpected shape.", {
      cause: snapshot.error,
    });
  }

  return snapshot.data;
}
