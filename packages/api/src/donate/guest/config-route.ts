import { createAnonymousClient } from "@asym/database/supabase/server";
import { clientEnv } from "@asym/env";

import {
  createGivingConfigHandler,
  type GivingConfigRpc,
} from "./config-handler";
import { isGuestGivingOpen } from "./giving-open";
import { serviceGivingRpc, sessionGiver } from "./intake-route";

export const POST = createGivingConfigHandler({
  enabled: () => isGuestGivingOpen(),
  publishableKey: () => clientEnv.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY,
  rpc: () => {
    const client = createAnonymousClient();
    if (!client) return null;
    const rpc: GivingConfigRpc = async (fn, args) => {
      if (fn === "checkout_giving_config") {
        const { data, error } = await client.rpc(fn, args);
        return { data, error };
      }
      const service = serviceGivingRpc();
      if (!service) return { data: null, error: { message: "no_client" } };
      return service(fn, args);
    };
    return rpc;
  },
  resolveActor: sessionGiver,
});
