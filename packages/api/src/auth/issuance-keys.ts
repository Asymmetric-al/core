import { createHash } from "node:crypto";

import { isDonorAccountZoneSet } from "@asym/auth/donor-account-zone";
import type { MailAddress } from "@asym/auth/login-mailbox";

import { signInAccountKey } from "./sign-in-answers";
import type { ProtectedSurface } from "../identity/protected-links";
import type { SignInLimitKey } from "../identity/sign-in-limits";

export const mailboxOf = (email: MailAddress): string =>
  signInAccountKey(email.normalize("NFKC"));

function mailboxAt(place: string, email: MailAddress): string {
  return createHash("sha256")
    .update(`${place}|${mailboxOf(email)}`, "utf-8")
    .digest("hex");
}

const visitorAt = (tenantId: string, visitor: string) =>
  `${tenantId}|${visitor}`;

export const mailboxKey = (
  addressTenantId: string | null,
  email: MailAddress,
): string =>
  addressTenantId === null
    ? mailboxOf(email)
    : mailboxAt(addressTenantId, email);

export function issuanceLimitKeys(
  addressTenantId: string | null,
  email: MailAddress,
  visitor: string,
): [account: string, visitor: string] {
  return [
    mailboxKey(addressTenantId, email),
    addressTenantId === null ? visitor : visitorAt(addressTenantId, visitor),
  ];
}

export const signInMailKeys = (
  tenantId: string,
  email: MailAddress,
  visitor: string,
): [account: string, visitor: string] => [
  mailboxKey(tenantId, email),
  `${visitorAt(tenantId, visitor)}|sign_in`,
];

export function passwordLimitKey(
  addressTenantId: string | null,
  email: MailAddress,
  visitor: string,
): SignInLimitKey {
  const [account, address] = issuanceLimitKeys(addressTenantId, email, visitor);

  return { account, address };
}

export const codeAccountKey = (tenantId: string, email: MailAddress): string =>
  mailboxAt(`code|${tenantId}`, email);

export const codeLimitKey = (
  tenantId: string,
  account: string,
  visitor: string,
): SignInLimitKey => ({ account, address: visitorAt(tenantId, visitor) });

export function issuanceLeaseKey(
  surface: ProtectedSurface,
  tenantId: string,
  email: MailAddress,
): string {
  return surface === "donor_account" && isDonorAccountZoneSet()
    ? mailboxAt(tenantId, email)
    : mailboxOf(email);
}

export function addressMailLeaseKey(email: MailAddress): string {
  return mailboxAt("account_address", email);
}
