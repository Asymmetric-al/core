import { ApiHttpError } from "../../shared/http-errors";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export const SELECTION_NOT_FOUND =
  "Some selected contributions could not be found. Refresh the gifts and select again.";

const SELECTION_LOOKUP_CHUNK = 150;

async function idsInTenant(
  supabaseAdmin: AdminSupabaseClient,
  table: "donations" | "staged_gifts",
  tenantId: string,
  ids: string[],
) {
  const found = new Set<string>();
  for (let start = 0; start < ids.length; start += SELECTION_LOOKUP_CHUNK) {
    const { data, error } = await supabaseAdmin
      .from(table)
      .select("id")
      .eq("tenant_id", tenantId)
      .in("id", ids.slice(start, start + SELECTION_LOOKUP_CHUNK));
    if (error) throw new Error(error.message);
    for (const row of data ?? []) found.add(String(row.id).toLowerCase());
  }
  return found;
}

export async function assertSelectionInTenant(input: {
  supabaseAdmin: AdminSupabaseClient;
  tenantId: string;
  records: { id: string; stagedGiftId?: string | null }[];
}) {
  const lookups = [
    { table: "donations", ids: input.records.map((record) => record.id) },
    {
      table: "staged_gifts",
      ids: input.records.flatMap((record) =>
        record.stagedGiftId ? [record.stagedGiftId] : [],
      ),
    },
  ] as const;
  for (const { table, ids } of lookups) {
    const wanted = [...new Set(ids.map((id) => id.toLowerCase()))];
    if (!wanted.length) continue;
    const found = await idsInTenant(
      input.supabaseAdmin,
      table,
      input.tenantId,
      wanted,
    );
    if (wanted.some((id) => !found.has(id)))
      throw new ApiHttpError(400, SELECTION_NOT_FOUND);
  }
}
