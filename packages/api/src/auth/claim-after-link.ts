import { createHash, randomBytes } from "node:crypto";

import { TENANT_HEADER } from "@asym/auth/request-headers";

import { redeemAccountClaim } from "./doorway-account-claim";
import type { DoorwayContext } from "./doorway-page";
import { landingKey } from "./doorway-password";
import type { VerifiedClient } from "./doorway-password";
import {
  issueAccountClaimAfterLink,
  linkNamesGivingHistory,
} from "../identity/protected-links";

async function openedClaim(
  context: DoorwayContext,
  client: VerifiedClient,
): Promise<boolean> {
  const { error } = await client
    .rpc("start_account_claim", { p_tenant_id: context.tenantId })
    .setHeader(TENANT_HEADER, context.tenantId);

  return !error;
}

async function claimWithLink(
  context: DoorwayContext,
  client: VerifiedClient,
  recipientUserId: string,
): Promise<"linked" | "refused" | "unavailable"> {
  if (!(await linkNamesGivingHistory(context.selector))) {
    return "refused";
  }

  if (!(await openedClaim(context, client))) {
    return "unavailable";
  }

  const token = randomBytes(32).toString("base64url");

  const issued = await issueAccountClaimAfterLink({
    ...landingKey(context),
    recipientUserId,
    tokenSha256: createHash("sha256").update(token, "utf-8").digest(),
  });

  return issued ? await redeemAccountClaim(context, client, token) : "refused";
}

export async function claimAfterLink(
  context: DoorwayContext,
  client: VerifiedClient,
  recipientUserId: string,
): Promise<void> {
  let outcome: Awaited<ReturnType<typeof claimWithLink>>;

  try {
    outcome = await claimWithLink(context, client, recipientUserId);
  } catch {
    outcome = "unavailable";
  }

  if (outcome === "unavailable") {
    console.error("[auth] registration_claim_not_finished");
  }
}
