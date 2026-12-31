import { randomUUID } from "node:crypto";

import { isOrganizationNameRequest } from "@asym/auth/organization-name";
import {
  APP_BASE_PATHS,
  isServeUnderPathsEnabled,
} from "@asym/database/app-base-path";

import { generateProviderToken } from "./auth-links";
import { invitationMail } from "./auth-mail";
import type {
  InvitationMailReason,
  InvitationRefusalCode,
} from "./invitation-delivery";
import { linkOrigin } from "./link-request";
import {
  CORE_LINK_GENERATION,
  newLinkSecrets,
  sealWithVerifier,
  verifierDigest,
} from "./link-seal";
import { readSenderWithReadName } from "./organization-name";
import type { NamedSender } from "./organization-name";
import { endUnsentLink, mailNotSent } from "./unsent-link";
import { typedMailbox } from "../email/address";
import type { MailOutcome } from "../email/gateway";
import { deliverAuthMail, refuseAuthMail } from "../identity/auth-mail-store";
import type {
  AuthMailRequest,
  AuthMailAnchor,
} from "../identity/auth-mail-store";
import {
  admitLinkRecipient,
  extendLinkIssuanceLease,
  issueInvitationLink,
  releaseLinkIssuanceLease,
  takeLinkIssuanceLease,
} from "../identity/protected-links";

export const INVITATION_LINK_MAX_SECONDS = 7 * 24 * 60 * 60;
const SEND_LEASE_SECONDS = 300;

export interface InvitationDelivery {
  tenantId: string;
  inviterId: string;
  email: string;
  role: "staff" | "missionary";
  invitation: { selector: string; verifier: string; expiresAt: string };
  visitor: string | null;
  sender: NamedSender;
  dispatch?: { id: string; host: string };
}

export type InvitationMailOutcome = "sent" | InvitationMailReason;

export const INVITATION_SENDER_REFUSALS = {
  unready: {
    error:
      "This organization can’t send email yet, so the invitation wasn’t created. Connect the organization’s email first.",
    code: "INVITATION_MAIL_UNAVAILABLE",
  },
  unavailable: {
    error: "We can’t send invitations right now. Try again in a few minutes.",
    code: "INVITATION_UNAVAILABLE",
  },
  organizationName: {
    error:
      "Invitations are sent from Core, not from an organization’s website.",
    code: "INVITATION_NOT_HERE",
  },
} as const satisfies Record<
  string,
  { error: string; code: InvitationRefusalCode }
>;

type InvitationRefusalBody = { error: string; code: InvitationRefusalCode };

type InvitationRefusal = {
  refusal: { status: number; body: InvitationRefusalBody };
};

const refuseInvitation = (
  status: number,
  body: InvitationRefusalBody,
): InvitationRefusal => ({ refusal: { status, body: { ...body } } });

export async function readInvitationSender(
  tenantId: string,
): Promise<NamedSender | null | "unavailable"> {
  try {
    return await readSenderWithReadName(tenantId);
  } catch {
    return "unavailable";
  }
}

export async function readyToInvite(
  request: Request,
  tenantId: string,
  _role: "staff" | "missionary",
): Promise<{ sender: NamedSender } | InvitationRefusal> {
  if (isOrganizationNameRequest(request)) {
    return refuseInvitation(404, INVITATION_SENDER_REFUSALS.organizationName);
  }

  const sender = await readInvitationSender(tenantId);

  if (sender === "unavailable") {
    return refuseInvitation(503, INVITATION_SENDER_REFUSALS.unavailable);
  }

  if (!sender) {
    return refuseInvitation(503, INVITATION_SENDER_REFUSALS.unready);
  }

  return { sender };
}

export const deliveryOf = (
  outcome: InvitationMailOutcome,
):
  | { delivery: "mailed" }
  | { delivery: "not-mailed"; reason: InvitationMailReason } =>
  outcome === "sent"
    ? { delivery: "mailed" }
    : { delivery: "not-mailed", reason: outcome };

function refusedFor(outcome: {
  status: string;
  consent: { reason?: string | null };
}): InvitationMailReason {
  if (outcome.status !== "suppressed") {
    return "unavailable";
  }

  return outcome.consent.reason === "do_not_contact"
    ? "do_not_contact"
    : "suppressed";
}

function lifetimeOf(expiresAt: string): number {
  const left = Math.floor((Date.parse(expiresAt) - Date.now()) / 1000);

  return Number.isFinite(left)
    ? Math.min(INVITATION_LINK_MAX_SECONDS, left)
    : 0;
}

type InvitationResult = Pick<MailOutcome, "status"> & {
  consent: Pick<MailOutcome["consent"], "reason">;
};

interface InvitationDispatch {
  issueInvitationLink?: typeof issueInvitationLink;
  refuseAuthMail: (
    request: AuthMailRequest,
    anchor: AuthMailAnchor,
  ) => Promise<InvitationResult | null>;
  deliverAuthMail: (
    request: AuthMailRequest,
    mail: Parameters<typeof deliverAuthMail>[1],
    anchor: AuthMailAnchor,
  ) => Promise<InvitationResult>;
  admitLinkRecipient: typeof admitLinkRecipient;
}

export async function dispatchInvitationLink(
  delivery: InvitationDelivery,
  dispatch: InvitationDispatch,
): Promise<InvitationMailOutcome> {
  const surface = delivery.role === "staff" ? "staff" : "missionary";
  const lifetimeSeconds = lifetimeOf(delivery.invitation.expiresAt);

  if (lifetimeSeconds < 60) {
    return "unavailable";
  }

  const mailbox = typedMailbox(delivery.email);

  if (!mailbox) {
    return "unavailable";
  }

  const anchor = { selector: delivery.invitation.selector };

  const request: AuthMailRequest = {
    tenantId: delivery.tenantId,
    purpose: "auth_invitation",
    requestId: delivery.dispatch?.id ?? randomUUID(),
    recipient: { kind: "typed", id: delivery.inviterId, email: mailbox },
  };

  try {
    const refused = await dispatch.refuseAuthMail(request, anchor);

    if (refused) {
      return refusedFor(refused);
    }

    if (
      !(await dispatch.admitLinkRecipient(
        { invitation: delivery.invitation.selector },
        surface,
        "invitation",
        delivery.email,
      ))
    ) {
      return "unavailable";
    }

    const lease = await takeLinkIssuanceLease(delivery.email);

    if (!lease) {
      return "unavailable";
    }

    try {
      const login = await generateProviderToken(
        "signup",
        delivery.email,
        delivery.visitor,
      );

      if (login === "unavailable") {
        return "unavailable";
      }

      const { selector, verifier } = newLinkSecrets();

      const link = {
        selector,
        verifierDigest: verifierDigest(selector, verifier),
      };

      const issueLink = dispatch.issueInvitationLink ?? issueInvitationLink;

      const issued = await issueLink({
        surface,
        recipientUserId: login?.userId ?? null,
        recipientEmail: delivery.email,
        invitationSelector: delivery.invitation.selector,
        selector,
        verifierDigest: link.verifierDigest,
        sealedCredential: sealWithVerifier(
          JSON.stringify({
            selector: delivery.invitation.selector,
            verifier: delivery.invitation.verifier,
            email: delivery.email,
          }),
          verifier,
          {
            tenantId: delivery.tenantId,
            nameGeneration: CORE_LINK_GENERATION,
            surface,
            kind: "invitation",
            selector,
          },
        ),
        lifetimeSeconds,
      });

      if (!issued) {
        return "unavailable";
      }

      if (delivery.dispatch && issued.host !== delivery.dispatch.host) {
        await endUnsentLink(link, "invitation");

        return "unavailable";
      }

      let base = "";

      if (isServeUnderPathsEnabled()) {
        base =
          surface === "staff"
            ? APP_BASE_PATHS.admin
            : APP_BASE_PATHS.missionary;
      }

      const url = `${linkOrigin(issued.host)}${base}/${delivery.dispatch ? "invite" : "auth/link"}/${selector}#v1.${verifier}`;
      let asked = false;

      try {
        if (
          !(await extendLinkIssuanceLease(
            delivery.email,
            lease,
            SEND_LEASE_SECONDS,
          ))
        ) {
          return "unavailable";
        }

        asked = true;

        const mailed = await dispatch.deliverAuthMail(
          request,
          invitationMail(delivery.sender.organization, url, delivery.role),
          anchor,
        );

        if (mailed.status === "sent") {
          return "sent";
        }

        if (mailNotSent(mailed)) {
          await endUnsentLink(link, "invitation");
        }

        return refusedFor(mailed);
      } finally {
        if (!asked) {
          await endUnsentLink(link, "invitation");
        }
      }
    } finally {
      try {
        await releaseLinkIssuanceLease(delivery.email, lease);
      } catch {
        console.error("[auth] invitation_lease_not_released");
      }
    }
  } catch {
    console.error("[auth] invitation_link_unavailable");

    return "unavailable";
  }
}

export async function mailInvitationLink(
  delivery: InvitationDelivery,
): Promise<InvitationMailOutcome> {
  return await dispatchInvitationLink(delivery, {
    refuseAuthMail,
    deliverAuthMail,
    admitLinkRecipient,
  });
}
