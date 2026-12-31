import { serverEnv } from "@asym/env";

import type { FrozenMailPurpose } from "./frozen-mail";

const SWITCHED_ON: Partial<Record<FrozenMailPurpose, () => boolean>> = {
  support_reply: () =>
    String(serverEnv.SUPPORT_REPLY_SENDING_ENABLED) === "true",
};

export function isFrozenMailOn(purpose: FrozenMailPurpose): boolean {
  return SWITCHED_ON[purpose]?.() ?? false;
}
