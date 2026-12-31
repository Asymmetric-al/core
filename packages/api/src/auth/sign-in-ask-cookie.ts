import { createHash } from "node:crypto";

import { safeNextParam } from "@asym/auth/demo-login";
import { signedInNoticeCookie, signInAskCookie } from "@asym/auth/sign-in-ask";
import { sessionCookiePolicyForRequest } from "@asym/database/session-cookie";

import { newLandingId } from "./link-seal";
import { readCookieValue } from "./website-hand-off";

const ASK_SECONDS = 30 * 60;
const NOTICE_SECONDS = 10 * 60;
const KEPT_REQUESTS = 5;
const NEXT_MAX_LENGTH = 2048;
const VALUE_MAX_LENGTH = 3500;
const KEPT_REQUEST = /^([A-Za-z0-9_-]{43})([A-Za-z0-9_-]*)$/;
const ACCOUNT = /^[0-9a-f]{64}$/;

export interface SignInRequest {
  secret: string;
  next: string | null;
}

export interface SignInAsk {
  account: string;
  requests: readonly SignInRequest[];
}

const digest = (...parts: string[]) =>
  createHash("sha256").update(parts.join("|"), "utf-8").digest();

export const selectorOf = (
  { account }: Pick<SignInAsk, "account">,
  secret: string,
): string =>
  digest("asym.sign-in.selector.v1", account, secret).toString("base64url");

export const codeDigest = (secret: string, code: string): Buffer =>
  digest("asym.sign-in.code.v1", secret, code);

const isSecure = (request: Request) =>
  sessionCookiePolicyForRequest(request)?.secure ?? true;

const attributes = (request: Request, seconds: number) =>
  `Path=/; Max-Age=${seconds}; SameSite=Lax${isSecure(request) ? "; Secure" : ""}`;

function safeNext(value: string | undefined): string | null {
  const next = safeNextParam(value ?? null);

  return next !== null && next.length <= NEXT_MAX_LENGTH ? next : null;
}

function readRequest(kept: string): SignInRequest | null {
  const [, secret, next] = KEPT_REQUEST.exec(kept) ?? [];

  return secret === undefined
    ? null
    : {
        secret,
        next: safeNext(Buffer.from(next ?? "", "base64url").toString("utf-8")),
      };
}

const valueOf = ({ account, requests }: SignInAsk): string =>
  [
    account,
    ...requests.map(
      ({ secret, next }) =>
        `${secret}${Buffer.from(next ?? "").toString("base64url")}`,
    ),
  ].join(".");

export function readSignInAsk(request: Request): SignInAsk | null {
  const value = readCookieValue(request, signInAskCookie(isSecure(request)));
  const [account, ...kept] = value?.split(".") ?? [];
  const requests = kept.map(readRequest).filter((entry) => entry !== null);

  if (
    account === undefined ||
    !ACCOUNT.test(account) ||
    requests.length === 0 ||
    requests.length > KEPT_REQUESTS ||
    requests.length !== kept.length
  ) {
    return null;
  }

  return { account, requests };
}

export interface NewSignInAsk {
  ask: SignInAsk;
  secret: string;
}

export function newSignInAsk(
  request: Request,
  account: string,
  next: string | undefined,
): NewSignInAsk {
  const earlier = readSignInAsk(request);
  const secret = newLandingId();

  const requests = [
    { secret, next: safeNext(next) },
    ...(earlier?.account === account ? earlier.requests : []),
  ].slice(0, KEPT_REQUESTS);

  while (
    requests.length > 1 &&
    valueOf({ account, requests }).length > VALUE_MAX_LENGTH
  ) {
    requests.pop();
  }

  return { secret, ask: { account, requests } };
}

export const keepSignInAsk = (request: Request, ask: SignInAsk): string =>
  `${signInAskCookie(isSecure(request))}=${valueOf(ask)}; ${attributes(request, ASK_SECONDS)}; HttpOnly`;

export const endSignInAsk = (request: Request): string =>
  `${signInAskCookie(isSecure(request))}=; ${attributes(request, 0)}; HttpOnly`;

export function requestOfLink(
  request: Request,
  selector: string,
): SignInRequest | null {
  const ask = readSignInAsk(request);

  return (
    ask?.requests.find(({ secret }) => selectorOf(ask, secret) === selector) ??
    null
  );
}

export const noticeOfSignIn = (request: Request): string =>
  `${signedInNoticeCookie(isSecure(request))}=1; ${attributes(request, NOTICE_SECONDS)}`;
