import { createAnonymousClient } from "@asym/database/supabase/server";
import { rpcArgs, toJson } from "@asym/database/types";
import { clientEnv } from "@asym/env";
import { z } from "zod";

import { isGuestGivingOpen } from "./giving-open";

import type { GivingConfigDeps, GivingConfigRpc } from "./config-handler";

const checkoutGivingConfigArgsSchema = z.object({
  p_host: z.string(),
  p_targets: z.unknown(),
  p_surface: z.string(),
  p_source_site: z.string().nullable(),
});

export const givingConfigDeps: GivingConfigDeps = {
  enabled: () => isGuestGivingOpen(),
  publishableKey: () => clientEnv.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY,
  rpc: () => {
    const client = createAnonymousClient();

    if (!client) {
      return null;
    }

    const rpc: GivingConfigRpc = async (fn, args, signal) => {
      if (
        fn !== "checkout_giving_config" &&
        fn !== "checkout_giving_config_with_terms"
      ) {
        return { data: null, error: { message: "anonymous_config_only" } };
      }

      const parsed = checkoutGivingConfigArgsSchema.safeParse(args);

      if (!parsed.success) {
        return { data: null, error: { message: "invalid_config_args" } };
      }

      const request = client.rpc(
        fn,
        rpcArgs(fn, {
          p_host: parsed.data.p_host,
          p_targets: toJson(parsed.data.p_targets),
          p_surface: parsed.data.p_surface,
          p_source_site: parsed.data.p_source_site,
        }),
      );

      const { data, error } = await (signal
        ? request.abortSignal(signal)
        : request);

      return { data, error };
    };

    return rpc;
  },
};
