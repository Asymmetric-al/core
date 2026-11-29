import { getAdminClient } from "@asym/database/supabase/admin";

const HARD_SUPPRESSIONS = ["bounce", "spam", "manual"] as const;

export class AuthMailStoreUnavailableError extends Error {
  constructor() {
    super("Auth mail's suppression list is unavailable.");
    this.name = "AuthMailStoreUnavailableError";
  }
}

const escapeLike = (value: string) =>
  value.replace(/[\\%_]/g, (character) => `\\${character}`);

export async function hasHardSuppression(
  tenantId: string,
  email: string,
): Promise<boolean> {
  const { client } = getAdminClient();
  if (!client) throw new AuthMailStoreUnavailableError();
  try {
    const { data, error } = await client
      .from("email_suppressions")
      .select("suppression_type")
      .eq("tenant_id", tenantId)
      .ilike("email", escapeLike(email.trim().toLowerCase()))
      .in("suppression_type", [...HARD_SUPPRESSIONS])
      .limit(1);
    if (error) throw new AuthMailStoreUnavailableError();
    return Array.isArray(data) && data.length > 0;
  } catch {
    throw new AuthMailStoreUnavailableError();
  }
}
