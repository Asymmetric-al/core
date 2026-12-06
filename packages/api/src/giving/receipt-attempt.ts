import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export async function readReceiptAttempt(
  client: AdminSupabaseClient,
  tenantId: string,
  stagedGiftId: string,
  key?: string,
) {
  const scoped = () =>
    client
      .from("email_send_logs")
      .select("id,status,idempotency_key,metadata")
      .eq("tenant_id", tenantId)
      .eq("purpose", "receipt")
      .eq("staged_gift_id", stagedGiftId)
      .eq("source_kind", "staged_gift")
      .eq("source_id", stagedGiftId);
  const read = async (query: ReturnType<typeof scoped>) => {
    const { data, error } = await query
      .order("requested_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw new Error("Could not read the receipt delivery history.");
    return data;
  };
  if (key) return read(scoped().eq("idempotency_key", key));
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
