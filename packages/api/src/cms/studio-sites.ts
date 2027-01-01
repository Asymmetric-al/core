import type { Database } from "@asym/database/types";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

const websites = z.object({
  data: z.array(z.object({ id: z.guid(), host: z.string().min(1).nullable() })),
  error: z.null(),
});

export async function readActiveStudioWebsites(
  client: SupabaseClient<Database>,
  tenantId: string,
) {
  const answer = websites.safeParse(
    await client.rpc("web_studio_active_sites", { p_tenant_id: tenantId }),
  );

  return answer.success ? answer.data.data : null;
}
