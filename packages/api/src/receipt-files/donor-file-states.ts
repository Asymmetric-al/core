import { z } from "zod";

import { readAllPages } from "../shared/read-all-pages";

import type { DonorPortalReceiptFile } from "../donor-portal/model";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const IDS_PER_READ = 100;
const CLAIM_LEASE_MS = 10 * 60_000;

type ReadResult = {
  data: unknown;
  error: { message?: string } | null;
};

type CurrentFacts = { id: string; version: number; donorId: string | null };

const factsSchema = z.object({
  id: z.guid(),
  posted_gift_id: z.guid(),
  facts_version: z.number().int().positive(),
  donor_id: z.guid().nullable(),
});
const fileSchema = z.object({
  facts_id: z.guid(),
  template_version: z.number().int().positive(),
  status: z.enum(["ready", "pending", "rendering"]),
  claimed_at: z.string().nullable(),
  receipt_file_reissue_pending: z.boolean(),
});
type LatestFile = z.infer<typeof fileSchema>;

function inGroups<T>(values: readonly T[]): T[][] {
  const groups: T[][] = [];
  for (let start = 0; start < values.length; start += IDS_PER_READ) {
    groups.push(values.slice(start, start + IDS_PER_READ));
  }
  return groups;
}

type GroupRead = (
  ids: string[],
  from: number,
  to: number,
) => PromiseLike<ReadResult>;

async function readByGroups(
  ids: readonly string[],
  read: GroupRead,
  message: string,
) {
  const rows: unknown[] = [];
  for (const group of inGroups(ids)) {
    const page = await readAllPages<unknown>(async (from, to) => {
      const result = await read(group, from, to);
      if (result.error) throw new Error(result.error.message || message);
      return {
        data: z.array(z.unknown()).parse(result.data),
        error: null,
      };
    });
    rows.push(...page);
  }
  return rows;
}

function claimIsLive(file: LatestFile | undefined, now: number) {
  if (file?.status !== "rendering") return false;
  if (typeof file.claimed_at !== "string") return false;
  const claimedAt = Date.parse(file.claimed_at);
  return Number.isFinite(claimedAt) && claimedAt >= now - CLAIM_LEASE_MS;
}

export async function loadDonorReceiptFiles(
  supabaseAdmin: AdminSupabaseClient,
  input: {
    tenantId: string;
    donorId: string;
    postedGiftIds: readonly string[];
    now?: Date;
  },
): Promise<Map<string, DonorPortalReceiptFile>> {
  const files = new Map<string, DonorPortalReceiptFile>();
  const giftIds = [...new Set(input.postedGiftIds)];
  if (giftIds.length === 0) return files;

  const factsRows = await readByGroups(
    giftIds,
    (ids, from, to) =>
      supabaseAdmin
        .from("gift_receipt_facts")
        .select("id, posted_gift_id, facts_version, donor_id")
        .eq("tenant_id", input.tenantId)
        .in("posted_gift_id", ids)
        .order("id")
        .range(from, to) as unknown as PromiseLike<ReadResult>,
    "Unable to load the receipt facts",
  );
  const current = new Map<string, CurrentFacts>();
  for (const value of factsRows) {
    const row = factsSchema.parse(value);
    const seen = current.get(row.posted_gift_id);
    if (!seen || row.facts_version > seen.version) {
      current.set(row.posted_gift_id, {
        id: row.id,
        version: row.facts_version,
        donorId: row.donor_id,
      });
    }
  }

  const giftByFactsId = new Map<string, string>();
  for (const [giftId, facts] of current) {
    if (facts.donorId === input.donorId) giftByFactsId.set(facts.id, giftId);
  }
  if (giftByFactsId.size === 0) return files;

  const fileRows = await readByGroups(
    [...giftByFactsId.keys()],
    (ids, from, to) =>
      supabaseAdmin
        .from("gift_receipt_files")
        .select(
          "facts_id, template_version, status, claimed_at, receipt_file_reissue_pending",
        )
        .eq("tenant_id", input.tenantId)
        .in("facts_id", ids)
        .order("id")
        .range(from, to) as unknown as PromiseLike<ReadResult>,
    "Unable to load the receipt files",
  );
  const latest = new Map<string, LatestFile>();
  for (const value of fileRows) {
    const row = fileSchema.parse(value);
    const seen = latest.get(row.facts_id);
    if (!seen || row.template_version > seen.template_version)
      latest.set(row.facts_id, row);
  }

  const now = (input.now ?? new Date()).getTime();
  for (const [factsId, giftId] of giftByFactsId) {
    const file = latest.get(factsId);
    if (file?.receipt_file_reissue_pending) {
      files.set(giftId, { state: "reissuing" });
    } else if (file?.status === "ready") {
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
