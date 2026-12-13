import { SESSION_CACHE_CONTROL } from "@asym/database/session-cookie";
import { NextResponse } from "next/server";

export {
  signInClientAddress,
  visitorAddress,
} from "@asym/auth/visitor-address";

export const SIGN_IN_PASSWORD_MAX_LENGTH = 1024;
export const SIGN_IN_EMAIL_MAX_LENGTH = 320;

export function signInAccountKey(address: string): string {
  return address.trim().toLowerCase();
}

export function noStoreJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": SESSION_CACHE_CONTROL },
  });
}

export function providerUnavailable(error: {
  status?: number;
  name?: string;
}): boolean {
  return (
    error.name === "AuthRetryableFetchError" ||
    error.status === undefined ||
    error.status === 0 ||
    error.status === 429 ||
    error.status >= 500
  );
}

export function readPassword(value: unknown): string | null {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= SIGN_IN_PASSWORD_MAX_LENGTH
    ? value
    : null;
}

export function readEmail(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const email = value.trim();

  return email && email.length <= SIGN_IN_EMAIL_MAX_LENGTH ? email : null;
}
