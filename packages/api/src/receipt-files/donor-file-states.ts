import { asString, isRecord } from "../shared/json-coerce";
import { readAllPages } from "../shared/read-all-pages";

import type { DonorPortalReceiptFile } from "../donor-portal/model";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

const IDS_PER_READ = 100;

type ReadResult = {
  data: unknown;
  error: { message?: string } | null;
};

type CurrentFacts = { id: string; version: number; donorId: string | null };

type LatestFile = { template: number; status: unknown; reason: unknown };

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
  const rows: Record<string, unknown>[] = [];
  for (const group of inGroups(ids)) {
    const page = await readAllPages<unknown>(async (from, to) => {
      const result = await read(group, from, to);
      if (result.error) throw new Error(result.error.message || message);
      return {
        data: Array.isArray(result.data) ? result.data : [],
        error: null,
      };
    });
    rows.push(...page.filter(isRecord));
  }
  return rows;
}

function beingMade(file: LatestFile | undefined) {
  if (!file) return true;
  if (file.status === "rendering") return true;
  return file.status === "pending" && file.reason === "awaiting_render";
}

export async function loadDonorReceiptFiles(
  supabaseAdmin: AdminSupabaseClient,
  input: {
    tenantId: string;
    donorId: string;
    postedGiftIds: readonly string[];
    renderingOn: boolean;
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
  for (const row of factsRows) {
    const giftId = asString(row.posted_gift_id);
    const id = asString(row.id);
    const version = Number(row.facts_version);
    if (!giftId || !id || !Number.isFinite(version)) continue;
    const seen = current.get(giftId);
    if (!seen || version > seen.version) {
      current.set(giftId, { id, version, donorId: asString(row.donor_id) });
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
        .select("facts_id, template_version, status, pending_reason")
        .eq("tenant_id", input.tenantId)
        .in("facts_id", ids)
        .order("id")
        .range(from, to) as unknown as PromiseLike<ReadResult>,
    "Unable to load the receipt files",
  );
  const latest = new Map<string, LatestFile>();
  for (const row of fileRows) {
    const factsId = asString(row.facts_id);
    const template = Number(row.template_version);
    if (!factsId || !Number.isFinite(template)) continue;
    const seen = latest.get(factsId);
    if (!seen || template > seen.template) {
      latest.set(factsId, {
        template,
        status: row.status,
        reason: row.pending_reason,
      });
    }
  }

  for (const [factsId, giftId] of giftByFactsId) {
    const file = latest.get(factsId);
    if (file?.status === "ready") {
      files.set(giftId, {
        state: "ready",
        url: `/api/donor/receipt-files/${giftId}`,
      });
    } else if (input.renderingOn && beingMade(file)) {
      files.set(giftId, { state: "pending" });
    }
  }
  return files;
}
