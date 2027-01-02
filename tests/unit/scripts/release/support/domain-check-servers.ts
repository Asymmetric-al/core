import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { text } from "node:stream/consumers";

import { z } from "zod";

import { runDomainReleaseCheck } from "../../../../../scripts/release/domain-release-check.mjs";
import { allowUnitLoopback } from "../../../../setup/unit-network.mjs";
import { RELEASE_SHA } from "./vercel-release-fixtures";

export const EMAIL = "release-check@example.test";
export const PASSWORD = "stub-password-7f3a";
export const SESSION_VALUE = "stub-session-value-91c2";

interface CheckOptions {
  siteUrl: string;
  sitePath?: string;
  coreUrls: { admin: string; donor: string; missionary: string };
  bypassSecrets?: Record<string, string>;
  credentials?: { email: string; password?: string };
  requireSignIn?: boolean;
  sha?: string;
  projectRef?: string;
  allowLoopback?: boolean;
  request?: (input: URL | RequestInfo, init?: RequestInit) => Promise<Response>;
  timeoutMs?: number;
  budgetMs?: number;
}

interface Verdict {
  passed: boolean;
  failures: string[];
  health: { app: string; detail: string; failures: string[] }[];
  signIn: { proof: string; failures: string[] };
}

export const checkDomains: (options: CheckOptions) => Promise<Verdict> =
  runDomainReleaseCheck;

const addressSchema = z.object({ port: z.number() });
const credentialsSchema = z.object({ email: z.string(), password: z.string() });

export interface Asked {
  method: string;
  path: string;
  headers: IncomingMessage["headers"];
  body: string;
}

export interface StubAnswer {
  status: number;
  headers?: Record<string, string | string[]>;
  body?: string;
}

export type Answerer = (
  asked: Asked,
) => StubAnswer | "hang" | Promise<StubAnswer | "hang">;

const open = new Set<Server>();

async function respond(
  request: IncomingMessage,
  response: ServerResponse,
  asked: Asked[],
  answerer: Answerer,
) {
  const entry = {
    method: request.method ?? "",
    path: request.url ?? "",
    headers: request.headers,
    body: await text(request),
  };

  asked.push(entry);
  const answer = await answerer(entry);

  if (answer === "hang") {
    return;
  }

  response.writeHead(answer.status, answer.headers);
  response.end(answer.body ?? "");
}

export async function serve(answerer: Answerer) {
  const asked: Asked[] = [];

  const server = createServer((request, response) => {
    respond(request, response, asked, answerer).catch(() => {
      response.destroy();
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  open.add(server);
  const { port } = addressSchema.parse(server.address());
  const url = `http://127.0.0.1:${port}`;
  allowUnitLoopback(url);

  return { url, asked };
}

export async function closeServers() {
  for (const server of open) {
    server.closeAllConnections();
    await new Promise((resolve) => {
      server.close(resolve);
    });
  }

  open.clear();
}

export const json = (
  status: number,
  body: unknown,
  headers: StubAnswer["headers"] = {},
): StubAnswer => ({
  status,
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

export const html = (
  headers: StubAnswer["headers"] = {},
  body = "<!doctype html><h1>Hope Missions</h1>",
): StubAnswer => ({
  status: 200,
  headers: { "content-type": "text/html; charset=utf-8", ...headers },
  body,
});

export const refusal = (
  headers: StubAnswer["headers"] = {},
  status = 404,
): StubAnswer => ({
  status,
  headers: { "cache-control": "no-store", ...headers },
});

export type Overrides = Record<string, StubAnswer | "hang">;

const keyOf = ({ method, path }: Asked) => `${method} ${path}`;

export const siteStub =
  (overrides: Overrides = {}): Answerer =>
  (asked) =>
    overrides[keyOf(asked)] ?? (asked.path === "/" ? html() : refusal());

const signIn = ({ body, headers }: Asked): StubAnswer => {
  const sent = credentialsSchema.parse(JSON.parse(body));
  const matches = sent.email === EMAIL && sent.password === PASSWORD;

  if (headers.origin !== `http://${headers.host}`) {
    return json(403, { error: "Mutation origin not accepted." });
  }

  return matches
    ? json(
        200,
        { ok: true },
        {
          "set-cookie": [
            `__Host-asym-session=${SESSION_VALUE}; Path=/; HttpOnly; Secure`,
            "asym-old=; Path=/; Max-Age=0",
          ],
        },
      )
    : json(401, { ok: false, code: "SIGN_IN_REFUSED" });
};

export function coreStub(app: string, overrides: Overrides = {}): Answerer {
  return (asked) => {
    const override = overrides[keyOf(asked)];

    if (override !== undefined) {
      return override;
    }

    const signedIn =
      asked.headers.cookie === `__Host-asym-session=${SESSION_VALUE}`;

    switch (keyOf(asked)) {
      case "GET /api/health": {
        return json(200, {
          status: "ok",
          observability: { surface: app, release: { commit: RELEASE_SHA } },
        });
      }

      case "GET /api/health/migrations": {
        return json(200, { status: "ok" });
      }

      case "GET /login": {
        return html();
      }

      case "POST /api/auth/sign-in": {
        return signIn(asked);
      }

      case "GET /api/auth/session": {
        return json(200, {
          user: signedIn ? { id: "stub-person", email: EMAIL } : null,
        });
      }

      case "POST /api/auth/signout": {
        return signedIn &&
          asked.headers.origin === `http://${asked.headers.host}`
          ? json(200, { ok: true })
          : json(403, { ok: false });
      }

      default: {
        return refusal();
      }
    }
  };
}
