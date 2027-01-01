import { dispatchWorkflowEvent } from "../../workflows/dispatch";
import { SUPPORT_MAIL_EVENT } from "../../workflows/events";
import type { SupportAddressSetup } from "./address-setup-answers";

export async function requestSupportMailRelease(
  tenantId: string,
  { id, revision }: SupportAddressSetup,
) {
  const { dispatched } = await dispatchWorkflowEvent({
    name: SUPPORT_MAIL_EVENT,
    envelope: {
      tenantId,
      workflowName: SUPPORT_MAIL_EVENT,
      schemaVersion: 1,
      subject: { type: "support_address_setup", id },
    },
    dedupeId: `${SUPPORT_MAIL_EVENT}:${id}:${revision}`,
  });

  if (!dispatched) {
    console.error("[support-hub] mail_release_not_requested");
  }
}
