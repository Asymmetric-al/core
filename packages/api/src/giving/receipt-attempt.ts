import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export async function readReceiptAttempt(
  client: AdminSupabaseClient,
  tenantId: string,
  stagedGiftId: string,
  options: {
    id?: string;
    key?: string;
    source?: { purpose: string; kind: string; id: string };
  } = {},
) {
  const scoped = () => {
    let query = client
      .from("email_send_logs")
      .select(
        "id,status,purpose,source_id,recipient_id,idempotency_key,metadata",
      )
      .eq("tenant_id", tenantId)
      .eq("staged_gift_id", stagedGiftId)
      .in("purpose", ["receipt", "updated_receipt"]);
    if (options.source)
      query = query
        .eq("purpose", options.source.purpose)
        .eq("source_kind", options.source.kind)
        .eq("source_id", options.source.id);
    return query;
  };
  const read = async (query: ReturnType<typeof scoped>) => {
    const { data, error } = await query
      .order("requested_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error("Could not read the receipt delivery history.");
    return data;
  };
  if (options.id) return read(scoped().eq("id", options.id));
  if (options.key) return read(scoped().eq("idempotency_key", options.key));
  let row = await read(scoped());
  const visited = new Set<string>();
  while (row) {
    if (visited.has(row.id))
      throw new Error("Receipt delivery history contains a cycle.");
    visited.add(row.id);
    const child = await read(scoped().eq("resend_of", row.id));
    if (!child) break;
    row = child;
  }
  return row;
}
