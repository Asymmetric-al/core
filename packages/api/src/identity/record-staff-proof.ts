import { getAdminClient } from "@asym/database/supabase/admin";
import { z } from "zod";

export async function recordStaffProof(
  userId: string,
  sessionId: string,
  tenantId: string,
): Promise<boolean> {
  const { client } = getAdminClient();

  if (!client) {
    throw new Error("Staff proof storage unavailable");
  }

  const result = await client.rpc("record_staff_proof", {
    p_user_id: userId,
    p_session_id: sessionId,
    p_tenant_id: tenantId,
    p_method: "password",
  });

  if (result.error) {
    throw new Error("Staff proof storage unavailable");
  }

  return z.literal(true).safeParse(result.data).success;
}
