import {
  readSystemTenantSender,
  readTenantName,
} from "../email/sender-secrets";

export async function organizationNameFor(
  senderName: string | null | undefined,
  tenantId: string,
): Promise<string | null> {
  return senderName?.trim() || (await readTenantName(tenantId));
}

export async function readOrganizationName(
  tenantId: string,
): Promise<string | null> {
  try {
    const row = await readSystemTenantSender(tenantId);

    return await organizationNameFor(row?.default_from_name, tenantId);
  } catch {
    return null;
  }
}
