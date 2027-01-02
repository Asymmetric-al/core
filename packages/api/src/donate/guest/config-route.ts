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

    const rpc: GivingConfigRpc = async (...call) => {
      if (call[0] === "checkout_giving_config") {
        return await anonymous(...call);
      }

      const service = serviceGivingRpc();

      if (!service) {
        return { data: null, error: { message: "no_client" } };
      }

      switch (call[0]) {
        case "checkout_shown_terms": {
          return await service(call[0], call[1]);
        }

        case "checkout_card_fee": {
          return await service(call[0], call[1]);
        }

        case "signed_in_gift_for_fund": {
          return await service(call[0], call[1]);
        }

        case "signed_in_gift_for_worker": {
          return await service(call[0], call[1]);
        }

        case "signed_in_giver_starts_unnamed": {
          return await service(call[0], call[1]);
        }

        default: {
          const exhaustive: never = call;
          throw new Error(`unknown_giving_config_rpc: ${String(exhaustive)}`);
        }
      }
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
