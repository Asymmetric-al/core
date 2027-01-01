import type { AdminSupabaseClient } from "@asym/database/supabase/admin";

import { openStoredSecret } from "./sealing";
import type { ReceivingSecretPlace, StoredSecret } from "./sealing";
import { receivingEnvironment } from "./switch";

export type KeyRefusal = "key_refused" | "key_sends_only";

interface UsedKey {
  tenantId: string;
  keyId: string;
  askedAt: string;
}

export const isKeyRefusal = (outcome: string): outcome is KeyRefusal =>
  outcome === "key_refused" || outcome === "key_sends_only";

export function openSecretHere(
  stored: StoredSecret,
  place: Pick<ReceivingSecretPlace, "tenantId" | "purpose">,
): string | null {
  try {
    return openStoredSecret(stored, {
      ...place,
      environment: receivingEnvironment(),
    });
  } catch {
    return null;
  }
}

export const openReceivingKey = (
  stored: StoredSecret,
  tenantId: string,
): string | null =>
  openSecretHere(stored, { tenantId, purpose: "receiving_key" });

export async function noteKeyRefusal(
  client: AdminSupabaseClient,
  { tenantId, keyId, askedAt }: UsedKey,
  outcome: KeyRefusal,
): Promise<boolean> {
  const { error } = await client.rpc("mail_receiving_key_refused", {
    p_expected_tenant_id: tenantId,
    p_key_id: keyId,
    p_environment: receivingEnvironment(),
    p_outcome: outcome,
    p_asked_at: askedAt,
  });

  return error === null;
}
