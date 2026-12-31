import { createHash } from "node:crypto";

import { isDonorAccountZoneSet } from "@asym/auth/donor-account-zone";

import { signInAccountKey } from "./sign-in-answers";
import type { ProtectedSurface } from "../identity/protected-links";

function mailboxKey(email: string): string {
  return signInAccountKey(email.normalize("NFKC"));
}

function mailboxAt(place: string, email: string): string {
  return createHash("sha256")
    .update(`${place}|${mailboxKey(email)}`, "utf-8")
    .digest("hex");
}

export function issuanceLimitKeys(
  addressTenantId: string | null,
  email: string,
  visitor: string,
): [account: string, visitor: string] {
  return addressTenantId === null
    ? [mailboxKey(email), visitor]
    : [mailboxAt(addressTenantId, email), `${addressTenantId}|${visitor}`];
}

export function issuanceLeaseKey(
  surface: ProtectedSurface,
  tenantId: string,
  email: string,
): string {
  return surface === "donor_account" && isDonorAccountZoneSet()
    ? mailboxAt(tenantId, email)
    : mailboxKey(email);
}

export function addressMailLeaseKey(email: string): string {
  return mailboxAt("account_address", email);
}
