import type { ReplyMailPorts } from "./reply-mail";
import { getSupportHubRequestSessionClient } from "./request-context";
import type { SupportHubContext } from "./route-helpers";
import { isFrozenMailOn } from "../../email/frozen-mail-switch";
import { withoutAddress } from "../../email/gateway";
import {
  deliverFrozenMailNow,
  readSystemTenantSender,
} from "../../email/sender-secrets";

export function replyMailPorts({
  tenantId,
}: SupportHubContext): ReplyMailPorts {
  const session = getSupportHubRequestSessionClient();

  if (!session) {
    throw new Error("SUPPORT_HUB_SESSION_REQUIRED");
  }

  return {
    tenantId,
    session,
    isEnabled: () => isFrozenMailOn("support_reply"),
    readSender: readSystemTenantSender,
    async deliver(record) {
      try {
        await deliverFrozenMailNow({ ...record, purpose: "support_reply" });
      } catch (error) {
        console.warn("The mail schedule will send this Support reply", {
          recordId: record.recordId,
          tenantId: record.tenantId,
          error: withoutAddress(
            error instanceof Error ? error.message : String(error),
          ),
        });
      }
    },
  };
}
