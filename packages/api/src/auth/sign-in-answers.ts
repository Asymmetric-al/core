import { SESSION_CACHE_CONTROL } from "@asym/database/session-cookie";
import { isDonorLoginAddress } from "@asym/env/donor-login-address";
import { NextResponse } from "next/server";
import { z } from "zod";

export {
  signInClientAddress,
  visitorAddress,
} from "@asym/auth/visitor-address";

export const SIGN_IN_PASSWORD_MAX_LENGTH = 1024;
export const SIGN_IN_EMAIL_MAX_LENGTH = 320;

export function signInAccountKey(address: string): string {
  return address.trim().toLowerCase();
}

const passwordTextSchema = z.string().min(1).max(SIGN_IN_PASSWORD_MAX_LENGTH);
const emailTextSchema = z.string();

export function noStoreJson<TBody>(
  body: TBody,
  status = 200,
): NextResponse<TBody> {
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
    error.status === 408 ||
    error.status === 429 ||
    error.status >= 500
  );
}

export function readPassword(value: string | null | undefined): string | null {
  const parsed = passwordTextSchema.safeParse(value);

  return parsed.success ? parsed.data : null;
}

export function readEmail(value: string | null | undefined): string | null {
  const parsed = emailTextSchema.safeParse(value);

  if (!parsed.success) {
    return null;
  }

  const email = parsed.data.trim();

  return email &&
    email.length <= SIGN_IN_EMAIL_MAX_LENGTH &&
    !isDonorLoginAddress(email)
    ? email
    : null;
}

export const wait = (milliseconds: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, Math.max(0, milliseconds));
  });
