import { readNameGeneration } from "@asym/auth/request-headers";
import { APP_BASE_PATHS } from "@asym/database/app-base-path";

import { generateProviderToken } from "./auth-links";
import {
  invitationMail,
  readAuthSender,
  sendAuthMail,
  type AuthSender,
} from "./auth-mail";
import { linkOrigin } from "./link-request";
import { newLinkSecrets, sealWithVerifier, verifierDigest } from "./link-seal";
import { hasHardSuppression } from "../identity/auth-mail-store";
import {
  admitLinkRecipient,
  extendLinkIssuanceLease,
  nameHomeGeneration,
  issueInvitationLink,
  releaseLinkIssuanceLease,
  takeLinkIssuanceLease,
} from "../identity/protected-links";

export const INVITATION_LINK_MAX_SECONDS = 7 * 24 * 60 * 60;
const SEND_LEASE_SECONDS = 300;

export interface InvitationDelivery {
  tenantId: string;
  email: string;
  role: "staff" | "missionary";
  invitation: { selector: string; verifier: string; expiresAt: string };
  visitor: string | null;
  sender: AuthSender;
  homeGeneration: number;
}

export type InvitationMailOutcome = "sent" | "not-sent" | "unavailable";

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
  staffHome: {
    error:
      "Your organization’s home address isn’t ready for staff yet, so staff can’t be invited. Finish setting up the address first.",
    code: "INVITATION_HOME_NOT_READY",
  },
  missionaryHome: {
    error:
      "Your organization’s home address isn’t active for missionaries yet, so missionaries can’t be invited. Finish setting up the address first.",
    code: "INVITATION_HOME_NOT_READY",
  },
} as const;

type InvitationRefusal = {
  refusal: { status: number; body: { error: string; code: string } };
};

const refuseInvitation = (
  status: number,
  body: { error: string; code: string },
): InvitationRefusal => ({ refusal: { status, body: { ...body } } });

export async function readyToInvite(
  request: Request,
  tenantId: string,
  role: "staff" | "missionary",
): Promise<{ sender: AuthSender; homeGeneration: number } | InvitationRefusal> {
  const sender = await readInvitationSender(tenantId);
  if (sender === "unavailable")
    return refuseInvitation(503, INVITATION_SENDER_REFUSALS.unavailable);
  if (!sender) return refuseInvitation(503, INVITATION_SENDER_REFUSALS.unready);
  const generation = readNameGeneration(request.headers);
  if (generation.kind !== "valid")
    return refuseInvitation(503, INVITATION_SENDER_REFUSALS.unavailable);
  let homeGeneration: number | null;
  try {
    homeGeneration = await nameHomeGeneration(generation.generation, role);
  } catch {
    return refuseInvitation(503, INVITATION_SENDER_REFUSALS.unavailable);
  }
  if (!homeGeneration)
    return refuseInvitation(
      409,
      role === "staff"
        ? INVITATION_SENDER_REFUSALS.staffHome
        : INVITATION_SENDER_REFUSALS.missionaryHome,
    );
  return { sender, homeGeneration };
}

export async function readInvitationSender(
  tenantId: string,
): Promise<AuthSender | null | "unavailable"> {
  try {
    return await readAuthSender(tenantId);
  } catch {
    return "unavailable";
  }
}

export const deliveryOf = (outcome: InvitationMailOutcome) =>
  outcome === "sent" ? "mailed" : "not-mailed";

function lifetimeOf(expiresAt: string): number {
  const left = Math.floor((Date.parse(expiresAt) - Date.now()) / 1000);
  return Number.isFinite(left)
    ? Math.min(INVITATION_LINK_MAX_SECONDS, left)
    : 0;
}

export async function mailInvitationLink(
  delivery: InvitationDelivery,
): Promise<InvitationMailOutcome> {
  const surface = delivery.role === "staff" ? "staff" : "missionary";
  const lifetimeSeconds = lifetimeOf(delivery.invitation.expiresAt);
  if (lifetimeSeconds < 60) return "not-sent";
  const generation = delivery.homeGeneration;
  try {
    if (await hasHardSuppression(delivery.tenantId, delivery.email))
      return "not-sent";
    if (
      !(await admitLinkRecipient(
        generation,
        surface,
        "invitation",
        delivery.email,
      ))
    )
      return "not-sent";
    const lease = await takeLinkIssuanceLease(delivery.email);
    if (!lease) return "not-sent";
    try {
      const login = await generateProviderToken(
        "signup",
        delivery.email,
        delivery.visitor,
      );
      if (login === "unavailable") return "unavailable";
      const { selector, verifier } = newLinkSecrets();
      const issued = await issueInvitationLink({
        nameGeneration: generation,
        surface,
        recipientUserId: login?.userId ?? null,
        recipientEmail: delivery.email,
        invitationSelector: delivery.invitation.selector,
        selector,
        verifierDigest: verifierDigest(selector, verifier),
        sealedCredential: sealWithVerifier(
          JSON.stringify({
            selector: delivery.invitation.selector,
            verifier: delivery.invitation.verifier,
            email: delivery.email,
          }),
          verifier,
          {
            tenantId: delivery.tenantId,
            nameGeneration: generation,
            surface,
            kind: "invitation",
            selector,
          },
        ),
        lifetimeSeconds,
      });
      if (!issued) return "not-sent";
      const base =
        surface === "staff" ? APP_BASE_PATHS.admin : APP_BASE_PATHS.missionary;
      const url = `${linkOrigin(issued.host)}${base}/auth/link/${selector}#v1.${verifier}`;
      if (
        !(await extendLinkIssuanceLease(
          delivery.email,
          lease,
          SEND_LEASE_SECONDS,
        ))
      )
        return "not-sent";
      const sent = await sendAuthMail(
        delivery.sender,
        delivery.email,
        invitationMail(delivery.sender.fromName, url, delivery.role),
        `auth-link:${selector}`,
      );
      return sent ? "sent" : "unavailable";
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
