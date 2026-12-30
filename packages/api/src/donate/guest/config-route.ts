import { givingConfigDeps } from "./config-deps";
import { createGivingConfigHandler } from "./config-handler";
import type { GivingConfigRpc } from "./config-handler";
import { serviceGivingRpc, sessionGiver } from "./intake-route";
import { createPaymentStateHandler } from "./payment-handler";

const payment = createPaymentStateHandler({
  enabled: givingConfigDeps.enabled,
  rpc: serviceGivingRpc,
  resolveActor: sessionGiver,
});

const config = createGivingConfigHandler({
  ...givingConfigDeps,
  rpc: () => {
    const anonymous = givingConfigDeps.rpc();

    if (!anonymous) {
      return null;
    }

    const rpc: GivingConfigRpc = async (fn, args, signal) => {
      if (fn === "checkout_giving_config") {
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

export async function POST(request: Request) {
  return new URL(request.url).searchParams.get("read") === "payment"
    ? await payment(request)
    : await config(request);
}
