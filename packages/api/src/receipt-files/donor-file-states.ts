import { z } from "zod";

import type { DonorPortalReceiptFile } from "../donor-portal/model";
import type { RequestSessionClient } from "../shared/request-session-client";

const IDS_PER_READ = 100;

const projectionRowSchema = z.object({
  posted_gift_id: z.guid(),
  file_state: z.enum([
    "ready",
    "pending",
    "reissuing",
    "unavailable",
    "not_due",
  ]),
  pending_reason: z.string().nullable().optional(),
  facts_id: z.guid().nullable(),
  facts_version: z.number().int().positive().nullable(),
  template_version: z.number().int().positive().nullable(),
  file_status: z.enum(["ready", "pending", "rendering"]).nullable(),
  claimed_at: z.string().nullable(),
  receipt_file_reissue_pending: z.boolean(),
});

type ProjectionRow = z.infer<typeof projectionRowSchema>;

export function donorReceiptFileProjectionsArgs(
  postedGiftIds: readonly string[],
) {
  return { p_posted_gift_ids: [...postedGiftIds] };
}

function inGroups<T>(values: readonly T[]): T[][] {
  const groups: T[][] = [];

  for (let start = 0; start < values.length; start += IDS_PER_READ) {
    groups.push(values.slice(start, start + IDS_PER_READ));
  }

  return groups;
}

function toPortalReceiptFile(row: ProjectionRow): DonorPortalReceiptFile {
  switch (row.file_state) {
    case "ready": {
      return {
        state: "ready",
        url: `/api/donor/receipt-files/${row.posted_gift_id}`,
      };
    }

    case "reissuing": {
      return { state: "reissuing" };
    }

    case "pending": {
      return { state: "pending" };
    }

    case "unavailable": {
      return { state: "unavailable" };
    }

    case "not_due": {
      return { state: "not_due" };
    }
  }
}

export async function loadDonorReceiptFiles(
  sessionClient: Pick<RequestSessionClient, "rpc">,
  input: {
    tenantId?: string;
    donorId?: string;
    postedGiftIds: readonly string[];
    now?: Date;
  },
): Promise<Map<string, DonorPortalReceiptFile>> {
  const files = new Map<string, DonorPortalReceiptFile>();
  const giftIds = [...new Set(input.postedGiftIds)];

  if (giftIds.length === 0) {
    return files;
  }

  for (const group of inGroups(giftIds)) {
    const result = await sessionClient.rpc(
      "donor_own_receipt_file_projections",
      donorReceiptFileProjectionsArgs(group),
    );

    if (result.error) {
      throw new Error(
        result.error.message || "Unable to load the receipt files",
      );
    }

    const rows = z.array(projectionRowSchema).parse(result.data ?? []);

    for (const row of rows) {
      files.set(row.posted_gift_id, toPortalReceiptFile(row));
    }
  }

  return files;
}
