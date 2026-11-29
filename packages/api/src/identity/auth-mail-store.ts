import { getAdminClient } from "@asym/database/supabase/admin";

const HARD_SUPPRESSIONS = ["bounce", "spam", "manual"] as const;

export class AuthMailStoreUnavailableError extends Error {
  constructor() {
    super("Auth mail's suppression list is unavailable.");
    this.name = "AuthMailStoreUnavailableError";
  }
}

const likePattern = (address: string) =>
  address
    .replace(/[\\%_]/g, (character) => `\\${character}`)
    .replace(/\*/g, "_");

const sameAddress = (stored: unknown, address: string) =>
  typeof stored === "string" &&
  stored.localeCompare(address, "en", { sensitivity: "accent" }) === 0;

export async function hasHardSuppression(
  tenantId: string,
  email: string,
): Promise<boolean> {
  const { client } = getAdminClient();
  if (!client) throw new AuthMailStoreUnavailableError();
  const address = email.trim();
  try {
    const { data, error } = await client
      .from("email_suppressions")
      .select("email, suppression_type")
      .eq("tenant_id", tenantId)
      .ilike("email", likePattern(address))
      .in("suppression_type", [...HARD_SUPPRESSIONS])
      .limit(50);
    if (error) throw new AuthMailStoreUnavailableError();
    return (
      Array.isArray(data) &&
      data.some((row: { email?: unknown }) => sameAddress(row.email, address))
    );
  } catch {
    throw new AuthMailStoreUnavailableError();
  }
}
