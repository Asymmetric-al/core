import { createHash, randomBytes, randomUUID } from "node:crypto";

import {
  accountTenantIdOf,
  readAccountTenantState,
} from "@asym/auth/request-headers";
import {
  appBasePath,
  isServeUnderPathsEnabled,
} from "@asym/database/app-base-path";
import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import { after, NextResponse } from "next/server";
import { z } from "zod";

import { monthlyGiftProofMail } from "../auth/auth-mail";
import type { AuthMail } from "../auth/auth-mail";
import { issuanceLeaseKey, issuanceLimitKeys } from "../auth/issuance-keys";
import { linkOrigin } from "../auth/link-request";
import {
  CORE_LINK_GENERATION,
  newLinkSecrets,
  sealWithVerifier,
  verifierDigest,
} from "../auth/link-seal";
import { readNamedSender } from "../auth/organization-name";
import type { NamedSender } from "../auth/organization-name";
import { signInClientAddress } from "../auth/sign-in-answers";
import { endUnsentLink, mailNotSent } from "../auth/unsent-link";
import type { IssuedLink } from "../auth/unsent-link";
import type { MailOutcome } from "../email/gateway";
import { authMailConsent, deliverAuthMail } from "../identity/auth-mail-store";
import type {
  AuthMailAnchor,
  AuthMailRequest,
} from "../identity/auth-mail-store";
import {
  extendLinkIssuanceLease,
  issueRecurringProofLink,
  releaseLinkIssuanceLease,
  takeLinkIssuance,
  takeLinkIssuanceLease,
} from "../identity/protected-links";
import { ApiHttpError, ensureJsonBody } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";

export const MONTHLY_GIFT_PROOF_KIND = "monthly_gift_proof";

const PURPOSE = "auth_monthly_gift_proof";
const SEND_LEASE_SECONDS = 300;

export const PROOF_REQUESTED = {
  message:
    "If this gift can be confirmed, a link is on its way to the email address it was given with.",
} as const;

const requestedSchema = z.object({ requested: z.boolean() });

export interface ProofDependencies {
  readSender: (tenantId: string) => Promise<NamedSender | null>;
  takeIssuance: (key: string, address: string) => Promise<boolean>;
  consent: (input: {
    tenantId: string;
    purpose: typeof PURPOSE;
    email: string;
  }) => Promise<{ allowed: boolean }>;
  takeLease: (key: string) => Promise<string | null>;
  extendLease: (
    key: string,
    lease: string,
    seconds: number,
  ) => Promise<boolean>;
  releaseLease: (key: string, lease: string) => Promise<void>;
  issue: typeof issueRecurringProofLink;
  deliver: (
    request: AuthMailRequest,
    mail: AuthMail,
    anchor: AuthMailAnchor,
    onProviderCall: () => void,
  ) => Promise<Pick<MailOutcome, "status" | "called">>;
  endUnsent: (link: IssuedLink, kind: string) => Promise<void>;
}

export interface ProofAsk {
  tenantId: string;
  groupId: string;
  userId: string;
  email: string;
  address: string;
  addressTenantId: string | null;
  basePath: string;
  start: () => Promise<boolean>;
}

export type ProofOutcome =
  | "sent"
  | "no-sender"
  | "limited"
  | "suppressed"
  | "leased"
  | "refused"
  | "not-issued"
  | "mismatch"
  | "lease-lost"
  | "send-failed";

const normalized = (email: string) => email.trim().toLowerCase();

async function issueAndSend(
  ask: ProofAsk,
  organization: string,
  deps: ProofDependencies,
  holdForSend: () => Promise<boolean>,
): Promise<ProofOutcome> {
  if (!(await ask.start())) {
    return "refused";
  }

  const token = randomBytes(32).toString("base64url");
  const { selector, verifier } = newLinkSecrets();
  const link = { selector, verifierDigest: verifierDigest(selector, verifier) };
  let providerCalled = false;

  try {
    const issued = await deps.issue({
      tenantId: ask.tenantId,
      userId: ask.userId,
      groupId: ask.groupId,
      selector,
      verifierDigest: link.verifierDigest,
      sealedCredential: sealWithVerifier(token, verifier, {
        tenantId: ask.tenantId,
        nameGeneration: CORE_LINK_GENERATION,
        surface: "donor_account",
        kind: MONTHLY_GIFT_PROOF_KIND,
        selector,
      }),
      tokenSha256: createHash("sha256").update(token, "utf-8").digest(),
    });

    if (!issued) {
      return "not-issued";
    }

    if (normalized(issued.email) !== normalized(ask.email)) {
      await deps.endUnsent(link, MONTHLY_GIFT_PROOF_KIND);

      return "mismatch";
    }

    if (!(await holdForSend())) {
      await deps.endUnsent(link, MONTHLY_GIFT_PROOF_KIND);

      return "lease-lost";
    }

    const url = `${linkOrigin(issued.host)}${ask.basePath}/auth/link/${selector}#v1.${verifier}`;

    const mailed = await deps.deliver(
      {
        tenantId: ask.tenantId,
        purpose: PURPOSE,
        requestId: randomUUID(),
        recipient: { kind: "login", id: ask.userId, email: issued.email },
      },
      monthlyGiftProofMail(organization, url),
      { selector },
      () => {
        providerCalled = true;
      },
    );

    if (mailed.status === "sent") {
      return "sent";
    }

    if (mailNotSent(mailed) || (mailed.called && !providerCalled)) {
      await deps.endUnsent(link, MONTHLY_GIFT_PROOF_KIND);
    }

    return mailed.status === "suppressed" ? "suppressed" : "send-failed";
  } catch (error) {
    if (!providerCalled) {
      await deps.endUnsent(link, MONTHLY_GIFT_PROOF_KIND);
    }

    throw error;
  }
}

export async function sendMonthlyGiftProof(
  ask: ProofAsk,
  deps: ProofDependencies,
): Promise<ProofOutcome> {
  const sender = await deps.readSender(ask.tenantId);

  if (!sender?.organization) {
    return "no-sender";
  }

  const { organization } = sender;

  if (
    !(await deps.takeIssuance(
      ...issuanceLimitKeys(ask.addressTenantId, ask.email, ask.address),
    ))
  ) {
    return "limited";
  }

  const consent = await deps.consent({
    tenantId: ask.tenantId,
    purpose: PURPOSE,
    email: ask.email,
  });

  if (!consent.allowed) {
    return "suppressed";
  }

  const leaseKey = issuanceLeaseKey("donor_account", ask.tenantId, ask.email);
  const lease = await deps.takeLease(leaseKey);

  if (!lease) {
    return "leased";
  }

  try {
    return await issueAndSend(ask, organization, deps, () =>
      deps.extendLease(leaseKey, lease, SEND_LEASE_SECONDS),
    );
  } finally {
    try {
      await deps.releaseLease(leaseKey, lease);
    } catch {
      console.error(`[auth] ${MONTHLY_GIFT_PROOF_KIND}_lease_not_released`);
    }
  }
}

const liveDependencies: ProofDependencies = {
  readSender: readNamedSender,
  takeIssuance: takeLinkIssuance,
  consent: authMailConsent,
  takeLease: takeLinkIssuanceLease,
  extendLease: extendLinkIssuanceLease,
  releaseLease: releaseLinkIssuanceLease,
  issue: issueRecurringProofLink,
  deliver: deliverAuthMail,
  endUnsent: endUnsentLink,
};

async function sendQuietly(ask: ProofAsk, deps: ProofDependencies) {
  try {
    const outcome = await sendMonthlyGiftProof(ask, deps);

    if (outcome === "send-failed" || outcome === "mismatch") {
      console.error(
        `[auth] ${MONTHLY_GIFT_PROOF_KIND}_link_${outcome.replace("-", "_")}`,
      );
    }
  } catch {
    console.error(`[auth] ${MONTHLY_GIFT_PROOF_KIND}_link_unavailable`);
  }
}

export function monthlyGiftProofRoute(
  deps: ProofDependencies = liveDependencies,
) {
  return withOperation(
    async ({ request, auth, sessionClient }, context) => {
      const groupId = z.guid().parse((await context?.params)?.groupId);
      await ensureJsonBody(request);
      const email = auth.email?.trim();
      const address = signInClientAddress(request);

      if (!email || !address) {
        throw new ApiHttpError(503, "Confirmation unavailable.");
      }

      const ask: ProofAsk = {
        tenantId: auth.tenantId,
        groupId,
        userId: auth.userId,
        email,
        address,
        addressTenantId: accountTenantIdOf(
          readAccountTenantState(request.headers),
        ),
        basePath: isServeUnderPathsEnabled() ? appBasePath() : "",
        async start() {
          const { data, error } = await sessionClient.rpc(
            "request_recurring_proof",
            { p_tenant: auth.tenantId, p_group: groupId },
          );

          if (error) {
            if (error.code === "P0002" || error.code === "42501") {
              return false;
            }

            throw new Error("monthly_gift_proof_unavailable");
          }

          const parsed = requestedSchema.safeParse(data);

          if (!parsed.success) {
            throw new Error("monthly_gift_proof_unavailable");
          }

          return parsed.data.requested;
        },
      };

      after(() => sendQuietly(ask, deps));

      return NextResponse.json(PROOF_REQUESTED, {
        status: 202,
        headers: SESSION_CACHE_HEADERS,
      });
    },
    { roleClasses: ["donor"] },
  );
}

export const requestMonthlyGiftProof = monthlyGiftProofRoute();
