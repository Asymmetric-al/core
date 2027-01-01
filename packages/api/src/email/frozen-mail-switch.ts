import { serverEnv } from "@asym/env";

import type { FrozenMailPurpose } from "./frozen-mail";

const isReplyCheckMailOn = () =>
  String(serverEnv.REPLY_CHECK_SENDING_ENABLED) === "true";

const SWITCHED_ON: Partial<Record<FrozenMailPurpose, () => boolean>> = {
  support_reply: () =>
    String(serverEnv.SUPPORT_REPLY_SENDING_ENABLED) === "true",
  reply_mailbox_check: isReplyCheckMailOn,
  reply_route_check: isReplyCheckMailOn,
};

export function isFrozenMailOn(purpose: FrozenMailPurpose): boolean {
  return SWITCHED_ON[purpose]?.() ?? false;
}
