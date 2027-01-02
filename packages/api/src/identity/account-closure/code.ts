import { createHmac, randomBytes, randomInt } from "node:crypto";

import { sessionCookiePolicyForRequest } from "@asym/database/session-cookie";

import { readCookieValue } from "../../auth/website-hand-off";

const DIGITS = 8;
const SECONDS = 10 * 60;
const SECRET = /^[A-Za-z0-9_-]{43}$/;

const isSecure = (request: Request) =>
  sessionCookiePolicyForRequest(request)?.secure ?? true;

const cookieName = (secure: boolean) =>
  secure ? "__Host-account-closure" : "account-closure";

function cookieOf(request: Request, value: string, seconds: number): string {
  const secure = isSecure(request);

  return `${cookieName(secure)}=${value}; Path=/; Max-Age=${seconds}; SameSite=Strict${secure ? "; Secure" : ""}; HttpOnly`;
}

export const newCode = (): string =>
  randomInt(0, 10 ** DIGITS)
    .toString()
    .padStart(DIGITS, "0");

export const newSecret = (): string => randomBytes(32).toString("base64url");

export const closureDigest = (secret: string, code: string): Buffer =>
  createHmac("sha256", Buffer.from(secret, "base64url"))
    .update(`asym.account-closure.code.v1|${code}`)
    .digest();

export const keepSecret = (request: Request, secret: string): string =>
  cookieOf(request, secret, SECONDS);

export const endSecret = (request: Request): string => cookieOf(request, "", 0);

export function readSecret(request: Request): string | null {
  const secret = readCookieValue(request, cookieName(isSecure(request)));

  return secret !== null && SECRET.test(secret) ? secret : null;
}
