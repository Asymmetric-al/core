import { requireWorkflowAdminClient } from "../../../packages/api/src/workflows/admin-client";
import { runDispatchRecoveryScan } from "../../../packages/api/src/workflows/recovery";
import { memberInvitationEvent } from "../../../packages/api/src/workflows/events";
import { processMemberInvitation } from "../../../packages/api/src/workflows/functions/member-invitation";

const local = (raw: string | undefined): boolean =>
  Boolean(raw) &&
  ["127.0.0.1", "localhost", "[::1]"].includes(new URL(raw ?? "").hostname);

if (
  !local(process.env.NEXT_PUBLIC_SUPABASE_URL) ||
  !local(process.env.RESEND_BASE_URL)
) {
  throw new Error("Invitation test requires loopback auth and mail.");
}

const [id, raw] = process.argv.slice(2);

if (id === "recover") {
  if (!local(process.env.INNGEST_BASE_URL)) {
    throw new Error("Recovery requires the loopback event recorder");
  }

  await runDispatchRecoveryScan({
    client: requireWorkflowAdminClient("invitation_test"),
  });
} else {
  if (!raw) {
    throw new Error("Invitation event JSON argument is required");
  }

  const envelope = memberInvitationEvent.parse(JSON.parse(raw));

  if (id !== `${envelope.workflowName}:${envelope.dispatchRequestId}`) {
    throw new Error("Invalid test event identity");
  }

  process.stdout.write(await processMemberInvitation(envelope, id));
}
