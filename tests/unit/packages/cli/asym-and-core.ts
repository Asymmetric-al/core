import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { onTestFinished, vi } from "vitest";
import { z } from "zod";

import { allowUnitLoopback } from "../../../setup/unit-network.mjs";
import { run } from "../../../../packages/cli/src/run";
import { makeSecret } from "../../../../packages/api/src/agent-access";
import * as endpoint from "../../../../packages/api/src/agent-endpoint/mcp";
import { endpointMetadata } from "../../../../packages/api/src/agent-endpoint/metadata";
import { answerAuthorizeRequest } from "../../../../packages/api/src/oauth/authorize";
import { GET as issuerMetadata } from "../../../../packages/api/src/oauth/metadata";
import { POST as revoke } from "../../../../packages/api/src/oauth/revoke";
import { POST as token } from "../../../../packages/api/src/oauth/token";
import {
  HOST,
  answerDatabase,
  replies,
  says,
} from "../api/agent-endpoint/endpoint-requests";

export const CORE = "https://admin.asymmetric.al";

const TENANT = "10000000-0000-4000-8000-000000000001";

export function openCore() {
  answerDatabase();
  replies.set("exchange_agent_code", issued(600));
  replies.set("exchange_agent_refresh", issued(600));
  replies.set("end_agent_connection_by_token", says({ outcome: "done" }));
  vi.stubEnv("AGENT_CONNECTIONS_ENABLED", "true");
  vi.stubEnv("AGENT_CONNECTIONS_ISSUER", CORE);
  vi.stubEnv("NEXT_PUBLIC_APP_URL", CORE);
}

export const issued = (seconds: number) =>
  says({
    outcome: "issued",
    scope: ["accounting.view"],
    access_expires_at: new Date(Date.now() + seconds * 1000).toISOString(),
  });

type Handler = (request: Request) => Response | Promise<Response>;

const PATHS = new Map<string, Handler>([
  [`POST https://${HOST}/api/mcp`, endpoint.POST],
  [
    `GET https://${HOST}/.well-known/oauth-protected-resource/api/mcp`,
    endpointMetadata,
  ],
  [`GET ${CORE}/.well-known/oauth-authorization-server`, issuerMetadata],
  [`POST ${CORE}/oauth/token`, token],
  [`POST ${CORE}/oauth/revoke`, revoke],
]);

export async function toCore(url: string, init: RequestInit) {
  const request = new Request(url, init);
  request.headers.set("host", new URL(url).host);
  const handler = PATHS.get(`${request.method} ${url}`);

  if (!handler) {
    throw new TypeError(`nothing answers ${request.method} ${url}`);
  }

  return await handler(request);
}

const fetchHere = globalThis.fetch;

const askHere = async (address: URL) => {
  const forbid = allowUnitLoopback(address.origin);

  try {
    return await fetchHere(address);
  } finally {
    forbid();
  }
};

export const backTo = async (page: URL, fields: Record<string, string>) => {
  const back = new URL(page.searchParams.get("redirect_uri") ?? "");
  back.search = new URLSearchParams({
    state: page.searchParams.get("state") ?? "",
    iss: page.origin,
    ...fields,
  }).toString();

  return await askHere(back);
};

export const knockAt = async (page: URL, target: string) => {
  const { origin } = new URL(page.searchParams.get("redirect_uri") ?? "");

  return await askHere(new URL(`${origin}${target}`));
};

type Person = (page: URL) => Promise<Response | null>;

const PERSON = "20000000-0000-4000-8000-000000000001";

const askCore = (page: URL) =>
  answerAuthorizeRequest(new Request(page), {
    lookUpName: async () => ({
      kind: "admitted",
      tenantId: TENANT,
      generation: 1,
    }),
    readPerson: async () => ({
      kind: "signed_in",
      userId: PERSON,
      organizationNames: new Map(),
      assignments: [
        {
          assignmentId: "30000000-0000-4000-8000-000000000001",
          userId: PERSON,
          tenantId: TENANT,
          revision: "1",
          membershipRole: "staff",
          staffRole: null,
          isTenantAdmin: true,
        },
      ],
    }),
  });

export const allows: Person = async (page) => {
  const consent = await askCore(page);

  if (consent.status !== 303) {
    throw new Error(`Core answered ${consent.status} to asym's own request`);
  }

  return await backTo(page, { code: makeSecret("code").value });
};

export const refuses: Person = (page) =>
  backTo(page, { error: "access_denied" });

export const doesNothing: Person = async () => null;

const waitingSchema = z.object({ waiting: z.object({ open: z.url() }) });

export async function newHome(): Promise<string> {
  const home = await mkdtemp(path.join(tmpdir(), "asym-cli-"));
  onTestFinished(() => rm(home, { recursive: true, force: true }));

  return home;
}

interface Options {
  readonly env?: Record<string, string>;
  readonly person?: Person;
  readonly web?: typeof toCore;
}

export async function asym(
  home: string,
  words: string,
  { env = {}, person = doesNothing, web = toCore }: Options = {},
) {
  const out: string[] = [];
  const err: string[] = [];
  const { promise: lost, reject } = Promise.withResolvers<never>();

  const running = run(words.split(" ").filter(Boolean), {
    fetch: web,
    out: (text) => {
      out.push(text);
    },
    err: (text) => {
      const waiting = waitingSchema.safeParse(JSON.parse(text));

      if (waiting.success) {
        person(new URL(waiting.data.waiting.open)).catch(reject);

        return;
      }

      err.push(text);
    },
    env,
    home,
  });

  const exit = await Promise.race([running, lost]);

  return { exit, out: out.join("\n"), err: err.join("\n") };
}

const problemSchema = z.object({
  error: z.object({
    message: z.string().min(1),
    code: z.string().min(1),
    suggestion: z.string().min(1),
    retryAfterSeconds: z.number().optional(),
  }),
});

export const problemIn = (err: string) =>
  problemSchema.parse(JSON.parse(err)).error;
