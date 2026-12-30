import "server-only";

import { createClient as createSessionlessClient } from "@supabase/supabase-js";
import type { SupabaseClientOptions } from "@supabase/supabase-js";
import { getSupabasePublicConfig } from "./config";
import type { Database } from "../types/supabase.generated";

export function createAnonymousClient(
  transport: { fetch?: typeof fetch } = {},
) {
  const { url, key } = getSupabasePublicConfig();

  if (!url || !key) {
    return null;
  }

  const options: SupabaseClientOptions<"public"> = {
    auth: { autoRefreshToken: false, persistSession: false },
  };

  if (transport.fetch !== undefined) {
    options.global = { fetch: transport.fetch };
  }

  return createSessionlessClient<Database>(url, key, options);
}
