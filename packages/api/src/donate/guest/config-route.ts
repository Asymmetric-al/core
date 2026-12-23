import { givingConfigDeps } from "./config-deps";
import { createGivingConfigHandler } from "./config-handler";
import type { GivingConfigRpc } from "./config-handler";
import { serviceGivingRpc, sessionGiver } from "./intake-route";

export const POST = createGivingConfigHandler({
  ...givingConfigDeps,
  rpc: () => {
    const anonymous = givingConfigDeps.rpc();

    if (!anonymous) {
      return null;
    }

    const rpc: GivingConfigRpc = async (fn, args, signal) => {
      if (
        fn === "checkout_giving_config" ||
        fn === "checkout_giving_config_with_terms"
      ) {
        return await anonymous(fn, args, signal);
      }

      const service = serviceGivingRpc();

      if (!service) {
        return { data: null, error: { message: "no_client" } };
      }

      return await service(fn, args);
    };

    return rpc;
  },
  resolveActor: sessionGiver,
});
