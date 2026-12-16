import type { Json } from "@asym/database/types";
import { NonRetriableError } from "inngest";
import { z } from "zod";

import {
  mailInvitationLink,
  readInvitationSender,
} from "../../auth/invitation-link";
import {
  readInvitationDispatch,
  recordInvitationFailure,
  invitationInviterProfile,
  invitationSubmissionStatus,
  mintDispatchedInvitation,
} from "../../identity/auth-mail-store";
import { MEMBER_INVITATION_EVENT, memberInvitationEvent } from "../events";
import { inngest } from "../inngest/client";

interface InvitationDispatchRef {
  id: string;
  tenantId: string;
  invitationId: string;
}

function dispatchRef(
  data: Json | undefined,
  eventId: string | undefined,
): InvitationDispatchRef {
  const envelope = memberInvitationEvent.safeParse(data);

  if (
    !envelope.success ||
    eventId !== `${MEMBER_INVITATION_EVENT}:${envelope.data.dispatchRequestId}`
  ) {
    throw new NonRetriableError("Invalid member invitation event");
  }

  return {
    id: envelope.data.dispatchRequestId,
    tenantId: envelope.data.tenantId,
    invitationId: envelope.data.subject.id,
  };
}

async function reconcileInvitation(ref: InvitationDispatchRef) {
  const status = await invitationSubmissionStatus(ref);

  if (status && status !== "reissue_required") {
    return status;
  }

  await recordInvitationFailure(ref, "invitation_reissue_required");

  return "reissue_required";
}

export async function processMemberInvitation(
  data: Json | undefined,
  eventId: string | undefined,
) {
  const ref = dispatchRef(data, eventId);
  const work = await readInvitationDispatch(ref);

  if (!work) {
    return "inactive";
  }

  const previous = await invitationSubmissionStatus(ref);

  if (previous === "reissue_required") {
    await recordInvitationFailure(ref, "invitation_reissue_required");

    return previous;
  }

  if (previous) {
    return previous;
  }

  if (work.stopped) {
    return "reissue_required";
  }

  const sender = await readInvitationSender(ref.tenantId);

  if (sender === "unavailable") {
    throw new Error("Invitation sender settings are unavailable");
  }

  if (!sender) {
    await recordInvitationFailure(ref, "invitation_sender_unready");

    return "reissue_required";
  }

  const issuer = work.inviterUserId;
  const inviterId = await invitationInviterProfile(issuer);
  const minted = await mintDispatchedInvitation(ref, work.attempt);

  if (!minted) {
    return "inactive";
  }

  if (minted.outcome === "stopped") {
    return "reissue_required";
  }

  if (minted.outcome === "host_remapped") {
    await recordInvitationFailure(ref, "invitation_reissue_required");

    return "reissue_required";
  }

  if (
    minted.outcome === "already_minted" ||
    minted.inviter_user_id !== issuer
  ) {
    return await reconcileInvitation(ref);
  }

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

  return outcome === "sent" ? "sent" : await reconcileInvitation(ref);
}

export const memberInvitationDispatch = inngest.createFunction(
  {
    id: "member-invitation-dispatch",
    triggers: [{ event: MEMBER_INVITATION_EVENT }],
    retries: 4,
    onFailure: async ({ event }) => {
      const original = event.data.event;

      if (original.name === MEMBER_INVITATION_EVENT) {
        const parsedData = z.json().safeParse(original.data);

        await recordInvitationFailure(
          dispatchRef(
            parsedData.success ? parsedData.data : undefined,
            original.id,
          ),
          "invitation_reissue_required",
        );
      }
    },
    concurrency: [{ key: "event.data.dispatchRequestId", limit: 1 }],
  },
  async ({ event }) => await processMemberInvitation(event.data, event.id),
);
