import { z } from "zod";

import type { DonorPortalReceiptFile } from "../donor-portal/model";
import type { RequestSessionClient } from "../shared/request-session-client";

const IDS_PER_READ = 100;
const CLAIM_LEASE_MS = 10 * 60_000;

type ReadResult = {
  data: unknown;
  error: { message?: string } | null;
};

type ReceiptFileStateClient = {
  rpc(
    fn: "donor_own_receipt_file_states",
    args: { p_posted_gift_ids: string[] },
  ): PromiseLike<ReadResult>;
};

const stateRowSchema = z.object({
  posted_gift_id: z.guid(),
  facts_id: z.guid(),
  facts_version: z.number().int().positive(),
  template_version: z.number().int().positive(),
  status: z.enum(["ready", "pending", "rendering"]),
  claimed_at: z.string().nullable(),
  receipt_file_reissue_pending: z.boolean(),
});

type StateRow = z.infer<typeof stateRowSchema>;

function inGroups<T>(values: readonly T[]): T[][] {
  const groups: T[][] = [];

  for (let start = 0; start < values.length; start += IDS_PER_READ) {
    groups.push(values.slice(start, start + IDS_PER_READ));
  }

  return groups;
}

function claimIsLive(file: StateRow | undefined, now: number) {
  if (file?.status !== "rendering") {
    return false;
  }

  if (typeof file.claimed_at !== "string") {
    return false;
  }

  const claimedAt = Date.parse(file.claimed_at);

  return Number.isFinite(claimedAt) && claimedAt >= now - CLAIM_LEASE_MS;
}

function isNewerState(candidate: StateRow, current: StateRow) {
  if (candidate.facts_version !== current.facts_version) {
    return candidate.facts_version > current.facts_version;
  }

  return candidate.template_version > current.template_version;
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

  const rpcClient = sessionClient as unknown as ReceiptFileStateClient;
  const latestByGift = new Map<string, StateRow>();

  for (const group of inGroups(giftIds)) {
    const result = await rpcClient.rpc("donor_own_receipt_file_states", {
      p_posted_gift_ids: group,
    });

    if (result.error) {
      throw new Error(
        result.error.message || "Unable to load the receipt files",
      );
    }

    const rows = z.array(stateRowSchema).parse(result.data ?? []);

    for (const row of rows) {
      const seen = latestByGift.get(row.posted_gift_id);

      if (!seen || isNewerState(row, seen)) {
        latestByGift.set(row.posted_gift_id, row);
      }
    }
  }

  const now = (input.now ?? new Date()).getTime();

  for (const [giftId, file] of latestByGift) {
    if (file.receipt_file_reissue_pending) {
      files.set(giftId, { state: "reissuing" });
    } else if (file.status === "ready") {
      files.set(giftId, {
        state: "ready",
        url: `/api/donor/receipt-files/${giftId}`,
      });
    } else if (claimIsLive(file, now)) {
      files.set(giftId, { state: "pending" });
    }
  }

  return files;
}
