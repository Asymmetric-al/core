import { isGuestGivingOpen } from "./giving-open";
import { serviceGivingRpc, sessionGiver } from "./intake-route";
import { createRestartTermsHandler } from "./restart-handler";

export const POST = createRestartTermsHandler({
  enabled: () => isGuestGivingOpen(),
  rpc: serviceGivingRpc,
  resolveActor: sessionGiver,
});
