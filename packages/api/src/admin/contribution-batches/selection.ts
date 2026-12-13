import { ApiHttpError } from "../../shared/http-errors";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export const SELECTION_NOT_FOUND =
  "Some selected contributions could not be found. Refresh the gifts and select again.";

const SELECTION_LOOKUP_CHUNK = 150;

const lower = (id: unknown) => String(id).toLowerCase();

async function readInChunks<Row>(
  ids: string[],
  read: (chunk: string[]) => PromiseLike<{
    data: Row[] | null;
    error: { message: string } | null;
  }>,
) {
  const rows: Row[] = [];

  for (let start = 0; start < ids.length; start += SELECTION_LOOKUP_CHUNK) {
    const { data, error } = await read(
      ids.slice(start, start + SELECTION_LOOKUP_CHUNK),
    );

    if (error) {
      throw new Error(error.message);
    }

    rows.push(...(data ?? []));
  }

  return rows;
}

export async function assertSelectionInTenant(input: {
  supabaseAdmin: AdminSupabaseClient;
  tenantId: string;
  records: { id: string; stagedGiftId?: string | null }[];
}) {
  const { supabaseAdmin, tenantId, records } = input;
  const donationIds = [...new Set(records.map((record) => lower(record.id)))];

  const donations = await readInChunks(donationIds, (chunk) =>
    supabaseAdmin
      .from("donations")
      .select("id")
      .eq("tenant_id", tenantId)
      .in("id", chunk),
  );

  const foundDonations = new Set(donations.map((row) => lower(row.id)));

  if (donationIds.some((id) => !foundDonations.has(id))) {
    throw new ApiHttpError(400, SELECTION_NOT_FOUND);
  }

  const pairs = records.flatMap((record) =>
    record.stagedGiftId
      ? [
          {
            stagedGiftId: lower(record.stagedGiftId),
            donationId: lower(record.id),
          },
        ]
      : [],
  );

  if (!pairs.length) {
    return;
  }

  const stagedGiftIds = [...new Set(pairs.map((pair) => pair.stagedGiftId))];

  const stagedGifts = await readInChunks(stagedGiftIds, (chunk) =>
    supabaseAdmin
      .from("staged_gifts")
      .select("id, donation_id")
      .eq("tenant_id", tenantId)
      .in("id", chunk),
  );

  const donationOf = new Map(
    stagedGifts.map((row) => [
      lower(row.id),
      row.donation_id === null ? null : lower(row.donation_id),
    ]),
  );

  if (
    pairs.some((pair) => donationOf.get(pair.stagedGiftId) !== pair.donationId)
  ) {
    throw new ApiHttpError(400, SELECTION_NOT_FOUND);
  }
}
