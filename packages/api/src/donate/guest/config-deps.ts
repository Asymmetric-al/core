import { createAnonymousClient } from "@asym/database/supabase/server";
import { clientEnv } from "@asym/env";

import { isGuestGivingOpen } from "./giving-open";

import type { GivingConfigDeps, GivingConfigRpc } from "./config-handler";

export const givingConfigDeps: GivingConfigDeps = {
  enabled: () => isGuestGivingOpen(),
  publishableKey: () => clientEnv.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY,
  rpc: () => {
    const client = createAnonymousClient();
    if (!client) return null;
    const rpc: GivingConfigRpc = async (fn, args) => {
      const { data, error } = await client.rpc(fn, args);
      return { data, error };
    };
    return rpc;
  },
};
