import { getSupabasePublicConfig } from "@asym/database/supabase/config";
import { createClient } from "@supabase/supabase-js";

import { readStaffSession } from "./staff-session";
import type { Database } from "@asym/database/types";
import type { StaffSessionState } from "./staff-session";

export async function readBearerStaffSession(
  token: string,
  tenantId: string | null,
  touch = false,
): Promise<StaffSessionState> {
  const { url, key } = getSupabasePublicConfig();

  if (!url || !key) {
    return { state: "unavailable" };
  }

  const client = createClient<Database>(url, key, {
    accessToken: async () => token,
  });

  return await readStaffSession(client, tenantId, touch);
}
