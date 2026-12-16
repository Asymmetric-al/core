import type { WorkflowReader } from "../workflows/ledger-client";

export async function isInboundTenantActive(
  client: WorkflowReader<"tenants">,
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

  return data?.status === "active";
}
