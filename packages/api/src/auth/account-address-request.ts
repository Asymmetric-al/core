import { randomUUID } from "node:crypto";

import {
  isOrganizationNameRequest,
  organizationNameRefusalResponse,
} from "@asym/auth/organization-name";
import {
  isSharedDonorAddress,
  readAccountTenantState,
} from "@asym/auth/request-headers";
import {
  appBasePath,
  isServeUnderPathsEnabled,
} from "@asym/database/app-base-path";
import { after } from "next/server";

import { accountAddressMail } from "./auth-mail";
import { surfaceOfRequest } from "./doorway-page";
import {
  addressMailLeaseKey,
  issuanceLeaseKey,
  issuanceLimitKeys,
} from "./issuance-keys";
import { linkOrigin, readMailAsk, underSendLease } from "./link-request";
import type { LinkMail, MailAskAnswers } from "./link-request";
import { readNamedSender } from "./organization-name";
import { noStoreJson } from "./sign-in-answers";
import { authMailConsent, deliverAuthMail } from "../identity/auth-mail-store";
import {
  readDonorAccountAddresses,
  takeLinkIssuance,
} from "../identity/protected-links";
import type { DonorAccountPlace } from "../identity/protected-links";

const PURPOSE = "auth_account_address";
const LABEL = "account_address";

export const ACCOUNT_ADDRESS_ANSWERS = {
  sent: {
    ok: true,
    message:
      "If that address has a donor account, we’ve sent it an email with the address of the account. If you give to more than one organization, each of them sends its own.",
  },
  invalid: {
    ok: false,
    code: "ACCOUNT_ADDRESS_INVALID",
    error: "Enter your email address.",
  },
  unavailable: {
    ok: false,
    code: "ACCOUNT_ADDRESS_UNAVAILABLE",
    error: "We can’t send this email right now. Try again in a few minutes.",
  },
} as const satisfies MailAskAnswers;

type AddressOutcome =
  | "sent"
  | "suppressed"
  | "send-failed"
  | "no-sender"
  | "no-name"
  | "leased"
  | "lease-lost"
  | "mailbox-lost";

type AddressMail = Pick<LinkMail, "authMailConsent" | "deliverAuthMail">;

async function mailPlace(
  place: DonorAccountPlace,
  dispatch: AddressMail,
  holdMailbox: () => Promise<boolean>,
): Promise<AddressOutcome> {
  const { tenantId, membershipId, userId, email, host } = place;
  const sender = await readNamedSender(tenantId);

  if (!sender) {
    return "no-sender";
  }

  if (!sender.organization) {
    return "no-name";
  }

  const { organization } = sender;

  const consent = await dispatch.authMailConsent({
    tenantId,
    purpose: PURPOSE,
    email,
  });

  if (!consent.allowed) {
    return "suppressed";
  }

  const basePath = isServeUnderPathsEnabled() ? appBasePath() : "";

  return await underSendLease(
    issuanceLeaseKey("donor_account", tenantId, email),
    LABEL,
    async (holdForSend): Promise<AddressOutcome> => {
      if (!(await holdForSend())) {
        return "lease-lost";
      }

      if (!(await holdMailbox())) {
        return "mailbox-lost";
      }

      const mailed = await dispatch.deliverAuthMail(
        {
          tenantId,
          purpose: PURPOSE,
          requestId: randomUUID(),
          recipient: { kind: "login", id: userId, email },
        },
        accountAddressMail(
          organization,
          `${linkOrigin(host)}${basePath}/login`,
        ),
        { membershipId },
      );

      return mailed.status === "sent" || mailed.status === "suppressed"
        ? mailed.status
        : "send-failed";
    },
  );
}

async function mailPlaces(
  email: string,
  dispatch: AddressMail,
  holdMailbox: () => Promise<boolean>,
): Promise<"done" | "mailbox-lost"> {
  for (const place of await readDonorAccountAddresses(email)) {
    if (!(await holdMailbox())) {
      return "mailbox-lost";
    }

    try {
      const outcome = await mailPlace(place, dispatch, holdMailbox);

      if (outcome === "mailbox-lost") {
        return outcome;
      }

      if (outcome === "send-failed" || outcome === "no-name") {
        console.error(`[auth] ${LABEL}_${outcome.replace("-", "_")}`);
      }
    } catch {
      console.error(`[auth] ${LABEL}_unavailable`);
    }
  }

  return "done";
}

async function mailEachPlace(
  ask: { email: string; address: string },
  dispatch: AddressMail,
): Promise<void> {
  try {
    if (
      !(await takeLinkIssuance(
        ...issuanceLimitKeys(null, ask.email, ask.address),
      ))
    ) {
      return;
    }

    const outcome = await underSendLease(
      addressMailLeaseKey(ask.email),
      LABEL,
      (holdMailbox) => mailPlaces(ask.email, dispatch, holdMailbox),
    );

    if (outcome === "mailbox-lost") {
      console.error(`[auth] ${LABEL}_lease_lost`);
    }
  } catch {
    console.error(`[auth] ${LABEL}_unavailable`);
  }
}

const liveMail: AddressMail = { authMailConsent, deliverAuthMail };

export function accountAddressRoute(dispatch: AddressMail = liveMail) {
  return async function POST(request: Request): Promise<Response> {
    if (isOrganizationNameRequest(request)) {
      return organizationNameRefusalResponse();
    }

    if (
      surfaceOfRequest(request) !== "donor_account" ||
      !isSharedDonorAddress(readAccountTenantState(request.headers))
    ) {
      return new Response(null, { status: 404 });
    }

    const ask = await readMailAsk(request, ACCOUNT_ADDRESS_ANSWERS);

    if (ask instanceof Response) {
      return ask;
    }

    after(() => mailEachPlace(ask, dispatch));

    return noStoreJson(ACCOUNT_ADDRESS_ANSWERS.sent);
  };
}

export const POST = accountAddressRoute();
