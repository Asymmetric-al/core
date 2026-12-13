import { createAnonymousClient } from "@asym/database/supabase/server";
import { clientEnv } from "@asym/env";

import { isGuestGivingOpen } from "./giving-open";

import type { GivingConfigDeps, GivingConfigRpc } from "./config-handler";

export const givingConfigDeps: GivingConfigDeps = {
  enabled: () => isGuestGivingOpen(),
  publishableKey: () => clientEnv.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY,
  rpc: () => {
    const client = createAnonymousClient();

    if (!client) {
      return null;
    }

    const rpc: GivingConfigRpc = async (fn, args, signal) => {
      if (fn !== "checkout_giving_config") {
        return { data: null, error: { message: "anonymous_config_only" } };
      }

      const request = client.rpc(fn, args);

      const { data, error } = await (signal
        ? request.abortSignal(signal)
        : request);

      return { data, error };
    };

    return rpc;
  },
};
