import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";

import { z } from "zod";

import { PUBLISHED } from "./commands";
import {
  endConnection,
  endpointOf,
  findPlace,
  giveUp,
  requestTokens,
} from "./oauth";
import type { Place } from "./oauth";
import type { Ports } from "./ports";
import { EXIT, ProblemError, loginCommand } from "./problem";
import { alone, readConnection, requireRoom, saveConnection } from "./store";
import type { Connection } from "./store";

const HERE = "127.0.0.1";

const BACK_PATH = "/callback";

const boundSchema = z.object({ port: z.number().positive() });

const secret = () => randomBytes(32).toString("base64url");

const digestOf = (text: string) => createHash("sha256").update(text).digest();

const isSame = (one: string, other: string) =>
  timingSafeEqual(digestOf(one), digestOf(other));

type Back = { readonly code: string } | { readonly refused: true };

function say(response: ServerResponse, status: number, text: string) {
  response.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    Connection: "close",
  });
  response.end(text);
}

function readBack(
  { method, url = "" }: IncomingMessage,
  { state, issuer }: { state: string; issuer: string },
): Back | null {
  const here = `http://${HERE}`;

  if (!URL.canParse(url, here)) {
    return null;
  }

  const { pathname, searchParams } = new URL(url, here);

  if (
    method !== "GET" ||
    pathname !== BACK_PATH ||
    !isSame(searchParams.get("state") ?? "", state) ||
    searchParams.get("iss") !== issuer
  ) {
    return null;
  }

  const code = searchParams.get("code");

  if (code) {
    return { code };
  }

  return searchParams.has("error") ? { refused: true } : null;
}

function waitForBack(
  server: Server,
  expected: { state: string; issuer: string },
  signal: AbortSignal,
): Promise<Back | null> {
  const { promise, resolve } = Promise.withResolvers<Back | null>();

  server.on("request", (request, response) => {
    const back = readBack(request, expected);

    if (!back) {
      say(response, 404, "There is nothing here.");

      return;
    }

    response.on("close", () => resolve(back));
    say(
      response,
      200,
      "refused" in back
        ? "The program wasn’t allowed. You can close this page."
        : "Done. You can close this page and go back to the program.",
    );
  });
  signal.addEventListener("abort", () => resolve(null), { once: true });

  return promise;
}

function pageToOpen(
  { authorizationEndpoint, address, rights }: Place,
  {
    redirect,
    state,
    verifier,
  }: { redirect: string; state: string; verifier: string },
): string {
  const page = new URL(authorizationEndpoint);

  page.search = new URLSearchParams({
    response_type: "code",
    client_id: PUBLISHED.clientId,
    redirect_uri: redirect,
    code_challenge: digestOf(verifier).toString("base64url"),
    code_challenge_method: "S256",
    resource: endpointOf(address),
    scope: rights.join(" "),
    state,
  }).toString();

  return page.toString();
}

async function listen(): Promise<{ server: Server; redirect: string }> {
  const server = createServer();
  server.listen(0, HERE);
  await once(server, "listening");
  const { port } = boundSchema.parse(server.address());

  return { server, redirect: `http://${HERE}:${port}${BACK_PATH}` };
}

async function askThePerson(
  ports: Ports,
  place: Place,
  waitSeconds: number,
): Promise<Connection> {
  const { server, redirect } = await listen();
  const state = secret();
  const verifier = secret();

  try {
    const back = waitForBack(
      server,
      { state, issuer: place.issuer },
      AbortSignal.timeout(waitSeconds * 1000),
    );

    ports.err(
      JSON.stringify({
        waiting: {
          message: `Open this page in a browser on this computer and allow asym. It waits ${waitSeconds} seconds.`,
          open: pageToOpen(place, { redirect, state, verifier }),
        },
      }),
    );

    const answer = await back;

    if (answer === null) {
      throw new ProblemError(
        EXIT.signIn,
        "Nobody allowed the connection in time.",
        {
          code: "not_allowed_in_time",
          suggestion: `Run \`${loginCommand(place.address)}\` again and open the page it names.`,
        },
      );
    }

    if ("refused" in answer) {
      throw new ProblemError(
        EXIT.notAllowed,
        "The person refused the connection.",
        {
          code: "refused_by_person",
          suggestion: "Ask the person before you try again.",
        },
      );
    }

    return await requestTokens(
      ports,
      { ...place, loginId: randomUUID() },
      {
        grant_type: "authorization_code",
        code: answer.code,
        code_verifier: verifier,
        redirect_uri: redirect,
      },
    );
  } finally {
    server.close();
    server.closeAllConnections();
  }
}

async function endEarlier(
  ports: Ports,
  earlier: Connection,
): Promise<"ended" | "still_open"> {
  try {
    await endConnection(ports, earlier);

    return "ended";
  } catch {
    return "still_open";
  }
}

async function keepInstead(
  ports: Ports,
  connection: Connection,
): Promise<Connection | null> {
  try {
    return await alone(ports, connection.address, async () => {
      const earlier = await readConnection(ports, connection.address);
      await saveConnection(ports, connection);

      return earlier;
    });
  } catch {
    throw await giveUp(ports, connection);
  }
}

export async function signIn(
  ports: Ports,
  address: string,
  waitSeconds: number,
) {
  await requireRoom(ports, address);
  const place = await findPlace(ports, address);
  const connection = await askThePerson(ports, place, waitSeconds);

  const earlier = await keepInstead(ports, connection);

  return {
    address,
    connected: true,
    rights: connection.rights,
    earlierConnection: earlier ? await endEarlier(ports, earlier) : "none",
  };
}
