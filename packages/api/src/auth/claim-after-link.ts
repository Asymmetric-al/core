import { createHash, randomBytes } from "node:crypto";

import { TENANT_HEADER } from "@asym/auth/request-headers";

import { redeemAccountClaim } from "./doorway-account-claim";
import type { VerifiedClient } from "./doorway-password";
import {
  issueAccountClaimAfterLink,
  linkNamesGivingHistory,
} from "../identity/protected-links";
import type { LandingKey } from "../identity/protected-links";

export type ClaimAfterLink = "linked" | "refused" | "unavailable";

export type ClaimingLanding = LandingKey & { tenantId: string };

async function openedClaim(
  tenantId: string,
  client: VerifiedClient,
): Promise<boolean> {
  const { error } = await client
    .rpc("start_account_claim", { p_tenant_id: tenantId })
    .setHeader(TENANT_HEADER, tenantId);

  return !error;
}

async function claimWithLink(
  { tenantId, ...landing }: ClaimingLanding,
  client: VerifiedClient,
  recipientUserId: string,
): Promise<ClaimAfterLink> {
  if (!(await linkNamesGivingHistory(landing.selector))) {
    return "refused";
  }

  if (!(await openedClaim(tenantId, client))) {
    return "unavailable";
  }

  const token = randomBytes(32).toString("base64url");

  const issued = await issueAccountClaimAfterLink({
    ...landing,
    recipientUserId,
    tokenSha256: createHash("sha256").update(token, "utf-8").digest(),
  });

  return issued ? await redeemAccountClaim(tenantId, client, token) : "refused";
}

export async function claimAfterLink(
  landing: ClaimingLanding,
  client: VerifiedClient,
  recipientUserId: string,
): Promise<ClaimAfterLink> {
  try {
    return await claimWithLink(landing, client, recipientUserId);
  } catch {
    return "unavailable";
  }
}
