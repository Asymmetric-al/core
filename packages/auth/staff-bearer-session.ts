import { getSupabasePublicConfig } from "@asym/database/supabase/config";
import { createClient } from "@supabase/supabase-js";

import { readStaffSession } from "./staff-session";
import type { Database } from "@asym/database/types";
import type { StaffSessionState } from "./staff-session";

function bearerClient(token: string) {
  const { url, key } = getSupabasePublicConfig();

  return url && key
    ? createClient<Database>(url, key, { accessToken: async () => token })
    : null;
}

export async function hasNeverBeenStaff(token: string): Promise<boolean> {
  try {
    const answer = await bearerClient(token)?.rpc("current_user_never_staff");

    return answer?.data === true;
  } catch {
    return false;
  }
}

export async function readBearerStaffSession(
  token: string,
  tenantId: string | null,
  touch = false,
): Promise<StaffSessionState> {
  const client = bearerClient(token);

  return client
    ? await readStaffSession(client, tenantId, touch)
    : { state: "unavailable" };
}
