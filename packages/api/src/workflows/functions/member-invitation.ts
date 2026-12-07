import { NonRetriableError } from "inngest";

import {
  mailInvitationLink,
  readInvitationSender,
} from "../../auth/invitation-link";
import {
  invitationInviterProfile,
  invitationSubmissionStatus,
  mintDispatchedInvitation,
} from "../../identity/auth-mail-store";
import { MEMBER_INVITATION_EVENT, memberInvitationEvent } from "../events";
import { inngest } from "../inngest/client";

export async function processMemberInvitation(
  data: unknown,
  eventId: string | undefined,
) {
  const envelope = memberInvitationEvent.safeParse(data);
  if (
    !envelope.success ||
    eventId !== MEMBER_INVITATION_EVENT + ":" + envelope.data.dispatchRequestId
  )
    throw new NonRetriableError("Invalid member invitation event");
  const ref = {
    id: envelope.data.dispatchRequestId,
    tenantId: envelope.data.tenantId,
    invitationId: envelope.data.subject.id,
  };
  const minted = await mintDispatchedInvitation(ref);
  if (!minted) return "inactive";
  if (minted.outcome === "already_minted")
    return invitationSubmissionStatus(ref);
  const sender = await readInvitationSender(ref.tenantId);
  if (!sender || sender === "unavailable" || !sender.fromName?.trim())
    return "reissue_required";
  const inviterId = await invitationInviterProfile(minted.inviter_user_id);
  const outcome = await mailInvitationLink({
    tenantId: ref.tenantId,
    inviterId,
    email: minted.email,
    role: minted.surface,
    visitor: null,
    sender,
    invitation: {
      selector: minted.selector,
      verifier: minted.verifier,
      expiresAt: minted.expires_at,
    },
    dispatch: { id: ref.id, host: minted.host },
  });
  return outcome === "sent" ? "sent" : invitationSubmissionStatus(ref);
}
export const memberInvitationDispatch = inngest.createFunction(
  {
    id: "member-invitation-dispatch",
    triggers: [{ event: MEMBER_INVITATION_EVENT }],
    retries: 4,
    concurrency: [{ key: "event.data.dispatchRequestId", limit: 1 }],
  },
  async ({ event }) => processMemberInvitation(event.data, event.id),
);
