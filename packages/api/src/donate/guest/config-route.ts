import { givingConfigDeps } from "./config-deps";
import { createGivingConfigHandler } from "./config-handler";

export const POST = createGivingConfigHandler(givingConfigDeps);
