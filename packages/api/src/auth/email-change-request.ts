import { randomUUID } from "node:crypto";

import { getAuthContext } from "@asym/auth/context";
import type { AuthContext } from "@asym/auth/context";
import { loginMailbox, providerAddressOf } from "@asym/auth/login-mailbox";
import type { MailAddress } from "@asym/auth/login-mailbox";
import {
  isOrganizationNameRequest,
  organizationNameRefusalResponse,
} from "@asym/auth/organization-name";
import {
  accountTenantIdOf,
  readAccountTenantState,
} from "@asym/auth/request-headers";
import {
  appBasePath,
  isServeUnderPathsEnabled,
} from "@asym/database/app-base-path";
import { createClient } from "@asym/database/supabase/server";
import { after } from "next/server";
import { z } from "zod";

import { addressChangeCurrentMail, addressChangeNewMail } from "./auth-mail";
import type { AuthMail } from "./auth-mail";
import { surfaceOfRequest } from "./doorway-page";
import { issuanceLeaseKey, issuanceLimitKeys } from "./issuance-keys";
import { linkOrigin } from "./link-request";
import {
  CORE_LINK_GENERATION,
  newLinkSecrets,
  sealWithVerifier,
  verifierDigest,
} from "./link-seal";
import { readNamedSender } from "./organization-name";
import type { NamedSender } from "./organization-name";
import { checkCurrentPassword } from "./password";
import {
  noStoreJson,
  providerUnavailable,
  readEmail,
  readPassword,
  signInClientAddress,
} from "./sign-in-answers";
import { endUnsentLink, mailNotSent, reportLinkOutcome } from "./unsent-link";
import type { LinkOutcome } from "./unsent-link";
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
  issueAddressChange,
  readLoginLinkEpoch,
  releaseLinkIssuanceLease,
  takeLinkIssuance,
  takeLinkIssuanceLease,
} from "../identity/protected-links";
import type {
  AddressChangeKind,
  ProtectedSurface,
} from "../identity/protected-links";
import { ApiHttpError, ensureJsonBody } from "../shared/http-errors";

export const ADDRESS_CHANGE_LINK_SECONDS = 60 * 60;
export const ADDRESS_CHANGE_CREDENTIAL = "asym-address-change:v1";
const SEND_LEASE_SECONDS = 300;

export const EMAIL_CHANGE_SENT = {
  ok: true,
  message:
    "Request received. Check both inboxes and confirm both links to change your sign-in email.",
} as const;

const ANSWERS = {
  invalid: {
    status: 400,
    code: "EMAIL_CHANGE_INVALID",
    error: "Enter the new address and your current password.",
  },
  signedOut: {
    status: 401,
    code: "EMAIL_CHANGE_SIGNED_OUT",
    error: "Sign in again, then change your sign-in email.",
  },
  unavailable: {
    status: 503,
    code: "EMAIL_CHANGE_UNAVAILABLE",
    error: "We can’t send the links right now. Try again in a few minutes.",
  },
  senderUnready: {
    status: 503,
    code: "EMAIL_CHANGE_MAIL_UNAVAILABLE",
    error:
      "This organization can’t send email right now, so we couldn’t send the links. Ask the organization for help.",
  },
  checkRefused: {
    status: 403,
    code: "EMAIL_CHANGE_CHECK_REFUSED",
    error: "We couldn’t check your current password, so we sent no links.",
  },
} as const;

type Answer = { status: number; code: string; error: string };

const PASSWORD_ANSWERS = new Map<string, Answer>([
  ["PASSWORD_UNAVAILABLE", ANSWERS.unavailable],
  ["PASSWORD_CHECK_REFUSED", ANSWERS.checkRefused],
]);

const refuse = ({ status, code, error }: Answer) =>
  noStoreJson({ ok: false, code, error }, status);

const SURFACE_ROLE: Record<ProtectedSurface, string> = {
  staff: "staff",
  missionary: "missionary",
  donor_account: "donor",
};

const notAdmitted = (surface: ProtectedSurface) =>
  noStoreJson(
    { error: `Forbidden: requires a ${SURFACE_ROLE[surface]} membership` },
    403,
  );

export const emailChangeBody = z.object({
  currentPassword: z.string(),
  newEmail: z.string(),
});

interface AddressChangeMail {
  issueAddressChange?: typeof issueAddressChange;
  refuseAuthMail: (
    request: AuthMailRequest,
    anchor: AuthMailAnchor,
  ) => Promise<Pick<MailOutcome, "status" | "recordId"> | null>;
  deliverAuthMail: (
    request: AuthMailRequest,
    mail: AuthMail,
    anchor: AuthMailAnchor,
  ) => Promise<Pick<MailOutcome, "status">>;
}

interface ChangeIdentity {
  getAuthContext: (request: Request) => Promise<{
    assignment?: Pick<
      NonNullable<AuthContext["assignment"]>,
      "userId" | "membershipRole" | "assignmentId" | "tenantId"
    > | null;
  }>;
  checkCurrentPassword: typeof checkCurrentPassword;
}

interface AddressChangeIssue {
  mail: AddressChangeMail;
  tenantId: string;
  membershipId: string;
  surface: ProtectedSurface;
  basePath: string;
  userId: string;
  currentEmail: MailAddress;
  newEmail: MailAddress;
  address: string;
  addressTenantId: string | null;
  organization: string;
  expectedEpoch: number;
}

function sealedLink(issue: AddressChangeIssue, kind: AddressChangeKind) {
  const { selector, verifier } = newLinkSecrets();

  return {
    verifier,
    link: {
      selector,
      verifierDigest: verifierDigest(selector, verifier),
      sealed: sealWithVerifier(ADDRESS_CHANGE_CREDENTIAL, verifier, {
        tenantId: issue.tenantId,
        nameGeneration: CORE_LINK_GENERATION,
        surface: issue.surface,
        kind,
        selector,
      }),
    },
  };
}

async function issueAndSend(issue: AddressChangeIssue): Promise<LinkOutcome> {
  if (
    !(await takeLinkIssuance(
      ...issuanceLimitKeys(
        issue.addressTenantId,
        issue.currentEmail,
        issue.address,
      ),
    ))
  ) {
    return "limited";
  }

  const requestId = randomUUID();
  const membership = { membershipId: issue.membershipId };

  const toCurrent: AuthMailRequest = {
    tenantId: issue.tenantId,
    purpose: "auth_address_change_current",
    requestId,
    recipient: { kind: "login", id: issue.userId, email: issue.currentEmail },
  };

  const toNew: AuthMailRequest = {
    tenantId: issue.tenantId,
    purpose: "auth_address_change_new",
    requestId,
    recipient: { kind: "typed", id: issue.userId, email: issue.newEmail },
  };

  if (await issue.mail.refuseAuthMail(toCurrent, membership)) {
    return "suppressed";
  }

  const deliverNew = !(await issue.mail.refuseAuthMail(toNew, membership));

  const leaseKey = issuanceLeaseKey(
    issue.surface,
    issue.tenantId,
    issue.currentEmail,
  );

  const lease = await takeLinkIssuanceLease(leaseKey);

  if (!lease) {
    return "leased";
  }

  try {
    const current = sealedLink(issue, "address_change_current");
    const fresh = sealedLink(issue, "address_change_new");

    const issueLink = issue.mail.issueAddressChange ?? issueAddressChange;

    const issued = await issueLink({
      membershipId: issue.membershipId,
      surface: issue.surface,
      userId: issue.userId,
      currentEmail: issue.currentEmail,
      newEmail: issue.newEmail,
      current: current.link,
      fresh: fresh.link,
      lifetimeSeconds: ADDRESS_CHANGE_LINK_SECONDS,
      deliverNew,
      expectedEpoch: issue.expectedEpoch,
    });

    if (!issued) {
      return "not-issued";
    }

    const mailsNew = deliverNew && issued.deliverNew;
    let askedCurrent = false;
    let askedNew = false;

    try {
      if (
        !(await extendLinkIssuanceLease(leaseKey, lease, SEND_LEASE_SECONDS))
      ) {
        return "lease-lost";
      }

      const urlOf = (side: typeof current) =>
        `${linkOrigin(issued.host)}${issue.basePath}/auth/link/${side.link.selector}#v1.${side.verifier}`;

      askedCurrent = true;

      const toCurrentMail = await issue.mail.deliverAuthMail(
        toCurrent,
        addressChangeCurrentMail(issue.organization, urlOf(current)),
        { selector: current.link.selector },
      );

      const currentUnsent = mailNotSent(toCurrentMail);

      if (currentUnsent) {
        await endUnsentLink(current.link, "address_change");
      }

      const statuses = [toCurrentMail.status];

      if (mailsNew && !currentUnsent) {
        askedNew = true;

        const toNewMail = await issue.mail.deliverAuthMail(
          toNew,
          addressChangeNewMail(issue.organization, urlOf(fresh)),
          { selector: fresh.link.selector },
        );

        if (mailNotSent(toNewMail)) {
          await endUnsentLink(fresh.link, "address_change");
        }

        statuses.push(toNewMail.status);
      }

      if (statuses.every((status) => status === "sent")) {
        return "sent";
      }

      return statuses.every(
        (status) => status === "sent" || status === "suppressed",
      )
        ? "suppressed"
        : "send-failed";
    } finally {
      if (!askedCurrent) {
        await endUnsentLink(current.link, "address_change");
      }

      if (mailsNew && !askedNew) {
        await endUnsentLink(fresh.link, "address_change");
      }
    }
  } finally {
    try {
      await releaseLinkIssuanceLease(leaseKey, lease);
    } catch {
      console.error("[auth] address_change_lease_not_released");
    }
  }
}

async function issueQuietly(issue: AddressChangeIssue): Promise<void> {
  try {
    reportLinkOutcome("address_change", await issueAndSend(issue));
  } catch {
    console.error("[auth] address_change_link_unavailable");
  }
}

async function readChange(
  request: Request,
): Promise<{ current: string; newEmail: string } | Answer> {
  let body: unknown;

  try {
    body = await ensureJsonBody(request);
  } catch (error) {
    return error instanceof ApiHttpError
      ? { ...ANSWERS.invalid, error: error.message }
      : ANSWERS.invalid;
  }

  const parsed = emailChangeBody.safeParse(body);

  if (!parsed.success) {
    return ANSWERS.invalid;
  }

  const current = readPassword(parsed.data.currentPassword);
  const typed = readEmail(parsed.data.newEmail);
  const newEmail = typed === null ? null : typedMailbox(typed);

  if (!current || !newEmail) {
    return ANSWERS.invalid;
  }

  return { current, newEmail };
}

const changeIdentity: ChangeIdentity = { getAuthContext, checkCurrentPassword };

export async function requestEmailChange(
  request: Request,
  mail: AddressChangeMail,
  identity: ChangeIdentity = changeIdentity,
): Promise<Response> {
  if (isOrganizationNameRequest(request)) {
    return organizationNameRefusalResponse();
  }

  const surface = surfaceOfRequest(request);

  if (!surface) {
    return new Response(null, { status: 404 });
  }

  const change = await readChange(request);

  if ("status" in change) {
    return refuse(change);
  }

  let person: { id: string; email?: string } | null;
  let mailbox: string | null;

  try {
    const supabase = await createClient(null);
    const { data, error } = await supabase.auth.getUser();

    if (error && providerUnavailable(error)) {
      return refuse(ANSWERS.unavailable);
    }

    person = data.user;
    mailbox = person ? await loginMailbox(supabase, person) : null;
  } catch {
    return refuse(ANSWERS.unavailable);
  }

  const loginAddress = person ? providerAddressOf(person) : null;

  if (!person || !mailbox || !loginAddress) {
    return refuse(ANSWERS.signedOut);
  }

  const currentEmail = mailbox.toLowerCase();

  let assignment: { assignmentId: string; tenantId: string } | null;

  try {
    const context = await identity.getAuthContext(request);
    const held = context.assignment;
    assignment =
      held &&
      held.userId === person.id &&
      held.membershipRole === SURFACE_ROLE[surface]
        ? { assignmentId: held.assignmentId, tenantId: held.tenantId }
        : null;
  } catch {
    return refuse(ANSWERS.unavailable);
  }

  if (!assignment) {
    return notAdmitted(surface);
  }

  const base = isServeUnderPathsEnabled() ? appBasePath() : "";
  let admitted: boolean;

  try {
    admitted = await admitLinkRecipient(
      { membership: assignment.assignmentId },
      surface,
      "address_change_current",
      currentEmail,
    );
  } catch {
    return refuse(ANSWERS.unavailable);
  }

  if (!admitted) {
    return notAdmitted(surface);
  }

  const address = signInClientAddress(request);

  if (!address) {
    return refuse(ANSWERS.unavailable);
  }

  let sender: NamedSender | null;

  try {
    sender = await readNamedSender(assignment.tenantId);
  } catch {
    return refuse(ANSWERS.unavailable);
  }

  if (!sender) {
    return refuse(ANSWERS.senderUnready);
  }

  if (!sender.organization) {
    return refuse(ANSWERS.unavailable);
  }

  let expectedEpoch: number;

  try {
    expectedEpoch = await readLoginLinkEpoch(person.id);
  } catch {
    return refuse(ANSWERS.unavailable);
  }

  const refusal = await identity.checkCurrentPassword(request, {
    subject: person.id,
    mailbox,
    current: change.current,
    loginAddress,
  });

  if (refusal) {
    return refuse(PASSWORD_ANSWERS.get(refusal.code) ?? refusal);
  }

  if (change.newEmail === currentEmail) {
    return noStoreJson(EMAIL_CHANGE_SENT);
  }

  const issue: AddressChangeIssue = {
    mail,
    tenantId: assignment.tenantId,
    membershipId: assignment.assignmentId,
    surface,
    basePath: base,
    userId: person.id,
    currentEmail,
    newEmail: change.newEmail,
    address,
    addressTenantId: accountTenantIdOf(readAccountTenantState(request.headers)),
    organization: sender.organization,
    expectedEpoch,
  };

  after(() => issueQuietly(issue));

  return noStoreJson(EMAIL_CHANGE_SENT);
}

export async function POST(request: Request): Promise<Response> {
  return await requestEmailChange(request, { refuseAuthMail, deliverAuthMail });
}
