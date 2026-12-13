import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

export async function isInboundTenantActive(
  client: AdminSupabaseClient,
  tenantId: string,
): Promise<boolean> {
  const { data, error } = await client
    .from("tenants")
    .select("status")
    .eq("id", tenantId)
    .maybeSingle();

  if (error) {
    throw new Error(`inbound_tenant_status_failed: ${error.message}`);
  }

  return (data as { status?: string } | null)?.status === "active";
}
