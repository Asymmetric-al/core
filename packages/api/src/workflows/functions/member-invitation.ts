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

const invitationServices = {
  readInvitationDispatch,
  recordInvitationFailure,
  invitationSubmissionStatus,
  readInvitationSender,
  invitationInviterProfile,
  mintDispatchedInvitation,
  mailInvitationLink,
};

async function reconcileInvitation(
  ref: InvitationDispatchRef,
  services: typeof invitationServices,
) {
  const status = await services.invitationSubmissionStatus(ref);

  if (status && status !== "reissue_required") {
    return status;
  }

  await services.recordInvitationFailure(ref, "invitation_reissue_required");

  return "reissue_required";
}

export async function processMemberInvitation(
  data: Json | undefined,
  eventId: string | undefined,
  services = invitationServices,
) {
  const ref = dispatchRef(data, eventId);
  const work = await services.readInvitationDispatch(ref);

  if (!work) {
    return "inactive";
  }

  const previous = await services.invitationSubmissionStatus(ref);

  if (previous === "reissue_required") {
    await services.recordInvitationFailure(ref, "invitation_reissue_required");

    return previous;
  }

  if (previous) {
    return previous;
  }

  if (work.stopped) {
    return "reissue_required";
  }

  const sender = await services.readInvitationSender(ref.tenantId);

  if (sender === "unavailable") {
    throw new Error("Invitation sender settings are unavailable");
  }

  if (!sender) {
    await services.recordInvitationFailure(ref, "invitation_sender_unready");

    return "reissue_required";
  }

  const issuer = work.inviterUserId;
  const inviterId = await services.invitationInviterProfile(issuer);
  const minted = await services.mintDispatchedInvitation(ref, work.attempt);

  if (!minted) {
    return "inactive";
  }

  if (minted.outcome === "stopped") {
    return "reissue_required";
  }

  if (minted.outcome === "host_remapped") {
    await services.recordInvitationFailure(ref, "invitation_reissue_required");

    return "reissue_required";
  }

  if (
    minted.outcome === "mint_refused" ||
    minted.outcome === "already_minted" ||
    minted.inviter_user_id !== issuer
  ) {
    return await reconcileInvitation(ref, services);
  }

  const outcome = await services.mailInvitationLink({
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

  return outcome === "sent" ? "sent" : await reconcileInvitation(ref, services);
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
