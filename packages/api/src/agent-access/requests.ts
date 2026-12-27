import { isCapability } from "@asym/auth/context";

import { parseClientAddress } from "./client-address";
import { readFields, readForm } from "./fields";
import { ASYM_CLIENT } from "./known-client";
import { isChallenge, s256Challenge } from "./pkce";
import { isUsableRedirect, redirectMatches } from "./redirects";
import { resourceHost } from "./resource";
import { secretDigest } from "./secrets";

import type { OAuthErrorCode } from "./errors";
import type { Fields } from "./fields";
import type { Capability } from "@asym/auth/context";

const STATE = /^[\u0020-\u007E]{1,1024}$/;
const IGNORED_SCOPE = "offline_access";
const CLIENT_PROOFS = ["client_secret", "client_assertion"];

interface Refused {
  ok: false;
  error: OAuthErrorCode;
}

export interface AuthorizeRequest {
  clientId: string;
  redirectUri: string;
  challenge: string;
  host: string;
  capabilities: Capability[];
  state: string | null;
}

export interface CodeExchange {
  grant: "code";
  digest: Buffer;
  clientId: string;
  redirectUri: string;
  challenge: string;
  host: string;
}

export interface Renewal {
  grant: "refresh";
  digest: Buffer;
  clientId: string;
  host: string;
  capabilities: Capability[];
}

export interface ShownSecret {
  kind: "code" | "refresh";
  digest: Buffer;
}

export type TokenRequest = (
  | { ok: true; asked: CodeExchange | Renewal }
  | Refused
) & { shown: ShownSecret | null };

function refused(error: OAuthErrorCode): Refused {
  return { ok: false, error };
}

function readScope(scope: string | null): Capability[] | null {
  const names = new Set(scope?.split(" "));
  names.delete(IGNORED_SCOPE);
  const known = [...names].filter(isCapability);

  return known.length === names.size ? known : null;
}

function clientProblem(clientId: string | null): OAuthErrorCode | null {
  if (clientId === null) {
    return "invalid_request";
  }

  return clientId === ASYM_CLIENT.clientId || parseClientAddress(clientId)
    ? null
    : "invalid_client";
}

function redirectFits(clientId: string, redirectUri: string): boolean {
  return clientId === ASYM_CLIENT.clientId
    ? redirectMatches(ASYM_CLIENT.redirectUris, redirectUri)
    : isUsableRedirect(redirectUri);
}

function showsClientProof(request: Request, fields: Fields): boolean {
  return (
    request.headers.has("authorization") ||
    CLIENT_PROOFS.some((name) => fields.value(name) !== null)
  );
}

export function parseAuthorizeRequest(
  search: string,
): { ok: true; asked: AuthorizeRequest } | Refused {
  const fields = readFields(search);

  if (!fields || fields.repeated) {
    return refused("invalid_request");
  }

  const clientId = fields.value("client_id");
  const problem = clientProblem(clientId);

  if (clientId === null || problem) {
    return refused(problem ?? "invalid_request");
  }

  const redirectUri = fields.value("redirect_uri");

  if (redirectUri === null || !redirectFits(clientId, redirectUri)) {
    return refused("invalid_request");
  }

  const responseType = fields.value("response_type");

  if (responseType !== "code") {
    return refused(
      responseType === null ? "invalid_request" : "unsupported_response_type",
    );
  }

  const challenge = fields.value("code_challenge");
  const state = fields.value("state");

  if (
    challenge === null ||
    !isChallenge(challenge) ||
    fields.value("code_challenge_method") !== "S256" ||
    (state !== null && !STATE.test(state))
  ) {
    return refused("invalid_request");
  }

  const host = resourceHost(fields.value("resource") ?? "");

  if (host === null) {
    return refused("invalid_target");
  }

  const capabilities = readScope(fields.value("scope"));

  if (capabilities === null) {
    return refused("invalid_scope");
  }

  return {
    ok: true,
    asked: { clientId, redirectUri, challenge, host, capabilities, state },
  };
}

function readShown(fields: Fields): ShownSecret | null {
  const grantType = fields.value("grant_type");
  const code = secretDigest("code", fields.value("code") ?? "");
  const refresh = secretDigest("refresh", fields.value("refresh_token") ?? "");

  if (refresh && (!code || grantType === "refresh_token")) {
    return { kind: "refresh", digest: refresh };
  }

  return code && (!refresh || grantType === "authorization_code")
    ? { kind: "code", digest: code }
    : null;
}

function readTokenFields(
  fields: Fields,
  shown: ShownSecret | null,
): { ok: true; asked: CodeExchange | Renewal } | Refused {
  const grantType = fields.value("grant_type");

  if (grantType === null) {
    return refused("invalid_request");
  }

  if (grantType !== "authorization_code" && grantType !== "refresh_token") {
    return refused("unsupported_grant_type");
  }

  const clientId = fields.value("client_id");
  const problem = clientProblem(clientId);

  if (clientId === null || problem) {
    return refused(problem ?? "invalid_request");
  }

  const kind = grantType === "refresh_token" ? "refresh" : "code";

  if (shown?.kind !== kind) {
    return refused(
      fields.value(kind === "refresh" ? "refresh_token" : "code") === null
        ? "invalid_request"
        : "invalid_grant",
    );
  }

  const { digest } = shown;
  const host = resourceHost(fields.value("resource") ?? "");

  if (host === null) {
    return refused("invalid_target");
  }

  if (shown.kind === "refresh") {
    const capabilities = readScope(fields.value("scope"));

    return capabilities === null
      ? refused("invalid_scope")
      : {
          ok: true,
          asked: { grant: "refresh", digest, clientId, host, capabilities },
        };
  }

  const redirectUri = fields.value("redirect_uri");
  const challenge = s256Challenge(fields.value("code_verifier") ?? "");

  if (
    redirectUri === null ||
    !redirectFits(clientId, redirectUri) ||
    challenge === null
  ) {
    return refused("invalid_request");
  }

  return {
    ok: true,
    asked: { grant: "code", digest, clientId, redirectUri, challenge, host },
  };
}

export async function parseTokenRequest(
  request: Request,
): Promise<TokenRequest> {
  const fields = await readForm(request);

  if (!fields) {
    return { ok: false, error: "invalid_request", shown: null };
  }

  const shown = readShown(fields);

  if (fields.repeated) {
    return { ok: false, error: "invalid_request", shown };
  }

  if (showsClientProof(request, fields)) {
    return { ok: false, error: "invalid_client", shown };
  }

  return { ...readTokenFields(fields, shown), shown };
}

export async function parseRevokeRequest(
  request: Request,
): Promise<
  { ok: true; asked: { digest: Buffer | null; clientId: string } } | Refused
> {
  const fields = await readForm(request);

  if (!fields || fields.repeated) {
    return refused("invalid_request");
  }

  if (showsClientProof(request, fields)) {
    return refused("invalid_client");
  }

  const token = fields.value("token");
  const clientId = fields.value("client_id");
  const problem = clientProblem(clientId);

  if (token === null || clientId === null || problem) {
    return refused(problem ?? "invalid_request");
  }

  return {
    ok: true,
    asked: {
      digest: secretDigest("access", token) ?? secretDigest("refresh", token),
      clientId,
    },
  };
}
