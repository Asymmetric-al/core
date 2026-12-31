import { z } from "zod";

import { PUBLISHED } from "./commands";
import type { Ports } from "./ports";
import {
  EXIT,
  ProblemError,
  connectionReplaced,
  mayBeOpen,
  notConnected,
  notKept,
  tryLater,
  unexpectedAnswer,
} from "./problem";
import { alone, forgetLogin, readConnection, saveConnection } from "./store";
import type { Connection, StillAlone } from "./store";
import { ask, isPaused, read, secondsToWait } from "./web";

const CLIENT_ID = PUBLISHED.clientId;

const RENEW_BEFORE_END_MS = 30_000;

export const endpointOf = (address: string) =>
  `https://${address}${PUBLISHED.endpointPath}`;

const placeSchema = z.object({
  resource: z.string(),
  authorization_servers: z.tuple([z.string()]),
  scopes_supported: z.array(z.string()).min(1),
});

const issuerSchema = z.object({
  issuer: z.string(),
  authorization_endpoint: z.string(),
  token_endpoint: z.string(),
  revocation_endpoint: z.string(),
});

const tokenSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  expires_in: z.number().nonnegative(),
  scope: z.string(),
});

const refusalSchema = z.object({ error: z.string() });

export interface Place {
  readonly address: string;
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly revocationEndpoint: string;
  readonly rights: readonly string[];
}

const isHttpsOrigin = (issuer: string) =>
  URL.canParse(issuer) &&
  issuer.startsWith("https://") &&
  new URL(issuer).origin === issuer;

async function document<Answer>(
  ports: Ports,
  url: string,
  schema: z.ZodType<Answer>,
): Promise<Answer> {
  const response = await ask(ports, url);
  const { host } = new URL(url);

  if (response.status === 404) {
    throw new ProblemError(
      EXIT.notFound,
      `No program can connect at ${host}.`,
      {
        code: "not_open",
        suggestion:
          "Check the address. It is the organization’s own website, and connecting programs must be switched on for it.",
      },
    );
  }

  if (isPaused(response)) {
    throw tryLater(host, secondsToWait(response));
  }

  return await read(response, schema, host);
}

export async function findPlace(ports: Ports, address: string): Promise<Place> {
  const place = await document(
    ports,
    `https://${address}/.well-known/oauth-protected-resource${PUBLISHED.endpointPath}`,
    placeSchema,
  );

  const [issuer] = place.authorization_servers;

  if (place.resource !== endpointOf(address) || !isHttpsOrigin(issuer)) {
    throw unexpectedAnswer(address);
  }

  const server = await document(
    ports,
    `${issuer}/.well-known/oauth-authorization-server`,
    issuerSchema,
  );

  const endpoints = [
    server.authorization_endpoint,
    server.token_endpoint,
    server.revocation_endpoint,
  ];

  if (
    server.issuer !== issuer ||
    !endpoints.every((endpoint) => endpoint.startsWith(`${issuer}/`))
  ) {
    throw unexpectedAnswer(new URL(issuer).host);
  }

  return {
    address,
    issuer,
    authorizationEndpoint: server.authorization_endpoint,
    tokenEndpoint: server.token_endpoint,
    revocationEndpoint: server.revocation_endpoint,
    rights: place.scopes_supported,
  };
}

const postForm = (ports: Ports, url: string, fields: Record<string, string>) =>
  ask(ports, url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(),
  });

type Server = Pick<
  Connection,
  "loginId" | "address" | "issuer" | "tokenEndpoint" | "revocationEndpoint"
>;

async function refusedToken(
  response: Response,
  address: string,
): Promise<ProblemError> {
  const { error } = await read(response, refusalSchema, address);

  switch (error) {
    case "invalid_grant": {
      return notConnected(address);
    }

    case "invalid_scope": {
      return new ProblemError(
        EXIT.notAllowed,
        "The agent can use none of the rights of this connection now.",
        {
          code: "no_right",
          suggestion:
            "Ask the person who allowed it to look at the agent’s rights in Mission Control, under Agents.",
        },
      );
    }

    default: {
      return unexpectedAnswer(address);
    }
  }
}

export async function requestTokens(
  ports: Ports,
  { loginId, address, issuer, tokenEndpoint, revocationEndpoint }: Server,
  proof: Record<string, string>,
): Promise<Connection> {
  const response = await postForm(ports, tokenEndpoint, {
    ...proof,
    client_id: CLIENT_ID,
    resource: endpointOf(address),
  });

  if (isPaused(response)) {
    throw tryLater(address, secondsToWait(response));
  }

  if (!response.ok) {
    throw await refusedToken(response, address);
  }

  const tokens = await read(response, tokenSchema, address);

  return {
    loginId,
    address,
    issuer,
    tokenEndpoint,
    revocationEndpoint,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    accessExpiresAt: Date.now() + tokens.expires_in * 1000,
    rights: tokens.scope.split(" "),
  };
}

export async function endConnection(
  ports: Ports,
  { address, revocationEndpoint, refreshToken }: Connection,
): Promise<void> {
  const response = await postForm(ports, revocationEndpoint, {
    token: refreshToken,
    token_type_hint: "refresh_token",
    client_id: CLIENT_ID,
  });

  if (isPaused(response)) {
    throw tryLater(address, secondsToWait(response));
  }

  if (!response.ok) {
    throw unexpectedAnswer(address);
  }
}

export async function tryToEnd(
  ports: Ports,
  connection: Connection,
): Promise<"ended" | "still_open"> {
  try {
    await endConnection(ports, connection);

    return "ended";
  } catch {
    return "still_open";
  }
}

export const giveUp = async (ports: Ports, connection: Connection) =>
  notKept(connection.address, await tryToEnd(ports, connection));

export async function sameLogin(
  ports: Ports,
  used: Connection,
): Promise<Connection> {
  const held = await readConnection(ports, used.address);

  if (!held) {
    throw notConnected(used.address);
  }

  if (held.loginId !== used.loginId) {
    throw connectionReplaced(used.address);
  }

  return held;
}

const forgetEnded = (
  ports: Ports,
  stillAlone: StillAlone,
  ended: Connection,
): Promise<Connection | null> =>
  stillAlone(() => forgetLogin(ports, ended)).catch(() => null);

async function askRenewal(
  ports: Ports,
  stillAlone: StillAlone,
  held: Connection,
): Promise<Connection> {
  try {
    return await requestTokens(ports, held, {
      grant_type: "refresh_token",
      refresh_token: held.refreshToken,
    });
  } catch (error) {
    const isEnded = error instanceof ProblemError && error.exit === EXIT.signIn;

    if (isEnded && (await forgetEnded(ports, stillAlone, held))) {
      throw connectionReplaced(held.address);
    }

    throw error;
  }
}

async function saveOverLogin(
  ports: Ports,
  renewed: Connection,
): Promise<Connection | null> {
  const saved = await readConnection(ports, renewed.address);

  if (saved?.loginId !== renewed.loginId) {
    return saved;
  }

  await saveConnection(ports, renewed);

  return renewed;
}

async function keepRenewed(
  ports: Ports,
  stillAlone: StillAlone,
  renewed: Connection,
): Promise<Connection> {
  const { address } = renewed;
  let saved: Connection | null;

  try {
    saved = await stillAlone(() => saveOverLogin(ports, renewed));
  } catch (error) {
    const isStillLocked = error instanceof ProblemError;

    const [problem] = await Promise.all([
      giveUp(ports, renewed),
      isStillLocked ? null : forgetEnded(ports, stillAlone, renewed),
    ]);

    throw problem;
  }

  if (saved === renewed) {
    return renewed;
  }

  const problem = saved ? connectionReplaced(address) : notConnected(address);
  const atCore = await tryToEnd(ports, renewed);

  throw atCore === "ended" ? problem : mayBeOpen(problem);
}

export async function renew(
  ports: Ports,
  used: Connection,
): Promise<Connection> {
  return await alone(ports, used.address, async (stillAlone) => {
    const held = await sameLogin(ports, used);

    if (held.refreshToken !== used.refreshToken) {
      return held;
    }

    return await keepRenewed(
      ports,
      stillAlone,
      await askRenewal(ports, stillAlone, held),
    );
  });
}

export async function workingConnection(
  ports: Ports,
  address: string,
): Promise<Connection> {
  const held = await readConnection(ports, address);

  if (!held) {
    throw notConnected(address);
  }

  return held.accessExpiresAt - Date.now() > RENEW_BEFORE_END_MS
    ? held
    : await renew(ports, held);
}
