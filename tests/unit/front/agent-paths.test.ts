import {
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../packages/api/tests/fixtures/fake-supabase-client";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { GET as describeEndpoint } from "../../../apps/donor/app/.well-known/oauth-protected-resource/api/mcp/route";
import { GET as describeSite } from "../../../apps/donor/app/.well-known/oauth-protected-resource/route";
import {
  GET as readEndpoint,
  POST as askEndpoint,
} from "../../../apps/donor/app/api/mcp/route";
import { proxy } from "../../../apps/donor/proxy";
import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
import {
  donorRequest,
  expectRefused,
  forwarded,
  hostRow,
  TA,
} from "./donor-admission/fixtures";

import type { Answer, Init } from "./donor-admission/fixtures";

const ACTIVE = "give.hope-mission.org";

const ROWS = new Map<string, Answer>([
  [ACTIVE, hostRow(TA)],
  ["claimed.hope-mission.org", hostRow(TA, { state: "claimed" })],
  ["account.hope-mission.org", hostRow(TA, { surfaces: ["donor_account"] })],
  ["broken.hope-mission.org", { data: null, error: { message: "down" } }],
]);

const ENDPOINT = "/api/mcp";

const SITE = "/.well-known/oauth-protected-resource";

const PATHS = [ENDPOINT, SITE, `${SITE}/api/mcp`];

const POST: Init = {
  method: "POST",
  headers: {
    authorization: "Bearer asyma_x",
    cookie: "asym-session=a; consent=yes",
    "content-type": "application/json",
    "x-asym-role-class": "staff",
    "x-asym-tenant": TA,
    "x-asym-front-stamp": "made-up",
  },
  body: "{}",
};

const ACCOUNT = "hope.donor.asymmetric.al";

type Handler = (request: Request) => Response | Promise<Response>;

const HANDLERS = new Map<string, Handler>([
  [`GET ${ENDPOINT}`, readEndpoint],
  [`POST ${ENDPOINT}`, askEndpoint],
  [`GET ${SITE}`, describeSite],
  [`GET ${SITE}/api/mcp`, describeEndpoint],
]);

const lookups: string[] = [];

const accountLookups: string[] = [];

async function statusFromHandler(host: string, call: string) {
  const [method = "", path = ""] = call.split(" ");

  const url = `https://${host}${path}`;

  const init = {
    method,
    headers: { ...POST.headers, host, origin: `https://${host}` },
    ...(method === "POST" && { body: "{}" }),
  };

  const passed = await proxy(new NextRequest(url, init));

  if (passed.headers.get("x-middleware-next") !== "1") {
    return null;
  }

  const headers = new Headers();

  for (const [name, value] of passed.headers) {
    if (name.startsWith("x-middleware-request-")) {
      headers.set(name.slice("x-middleware-request-".length), value);
    }
  }

  const handler = HANDLERS.get(call);

  if (!handler) {
    throw new Error(`No handler for ${call}`);
  }

  const answer = await handler(new Request(url, { ...init, headers }));

  return answer.status;
}

describe("AL-2898: the paths for agents on an organization's own address", () => {
  beforeEach(() => {
    lookups.splice(0);
    accountLookups.splice(0);
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    vi.stubEnv("AGENT_CONNECTIONS_ENABLED", "true");
    vi.stubEnv("AGENT_CONNECTIONS_ISSUER", "https://admin.asymmetric.al");
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const { pathname } = postgrestRequestUrl(input);

        if (pathname === "/rest/v1/rpc/resolve_donor_account_name") {
          const { p_label: label } = await parsePostgrestJsonBody(
            init,
            z.strictObject({ p_label: z.string() }),
          );

          accountLookups.push(label);

          return Response.json([
            {
              tenant_id: TA,
              display_name: "Hope Mission",
              current_label: label,
            },
          ]);
        }

        if (pathname !== "/rest/v1/rpc/resolve_verified_host") {
          throw new Error(`Unexpected request: ${pathname}`);
        }

        const { p_host: host } = await parsePostgrestJsonBody(
          init,
          z.strictObject({ p_host: z.string() }),
        );

        lookups.push(host);
        const { data, error } = ROWS.get(host) ?? { data: [], error: null };

        return error === null
          ? Response.json(data)
          : Response.json(error, { status: 500 });
      },
    );

    return stubSupabasePublicEnv();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each(PATHS)("lets %s through without a cookie", async (path) => {
    for (const init of [POST, { ...POST, method: "GET", body: undefined }]) {
      const { body, ...rest } = init;

      const response = await proxy(
        donorRequest(
          ACTIVE,
          path,
          body === undefined ? rest : { ...rest, body },
        ),
      );

      expect(response.headers.get("x-middleware-next")).toBe("1");
      expect(response.headers.get("set-cookie")).toBeNull();
      expect(forwarded(response, "host")).toBe(ACTIVE);
      expect(forwarded(response, "authorization")).toBe(
        path === ENDPOINT ? "Bearer asyma_x" : null,
      );

      for (const name of [
        "cookie",
        "x-asym-role-class",
        "x-asym-tenant",
        "x-asym-front-stamp",
        "x-asym-name-tenant",
      ]) {
        expect(forwarded(response, name), name).toBeNull();
      }
    }
  });

  it.each(PATHS)("answers %s nowhere else", async (path) => {
    for (const host of [
      "claimed.hope-mission.org",
      "account.hope-mission.org",
      "unknown.hope-mission.org",
    ]) {
      const response = await proxy(donorRequest(host, path, POST));
      expect(response.headers.get("x-middleware-next"), host).toBeNull();
      await expectRefused(response, host);
    }

    const broken = await proxy(
      donorRequest("broken.hope-mission.org", path, POST),
    );

    expect(broken.headers.get("x-middleware-next")).toBeNull();
    await expectRefused(broken, "a lookup that fails", 503);
  });

  it.each(PATHS)("refuses %s while the setting is off", async (path) => {
    vi.stubEnv("AGENT_CONNECTIONS_ENABLED", "false");
    const response = await proxy(donorRequest(ACTIVE, path, POST));
    expect(response.headers.get("x-middleware-next")).toBeNull();
    expect(response.status).toBe(404);
  });

  it.each([
    "/api/mcp/",
    "/api/MCP",
    "/api/mcp/tools",
    "/api/mcp.rsc",
    "/api/%6dcp",
    "/api/v1",
    "/.well-known/oauth-protected-resource/",
    "/.well-known/oauth-protected-resource/api",
    "/.well-known/oauth-authorization-server",
    "/oauth/token",
  ])("knows exactly three paths, and %s is not one", async (path) => {
    const response = await proxy(donorRequest(ACTIVE, path, POST));
    expect(forwarded(response, "authorization")).toBeNull();
    expect(response.headers.get("x-middleware-next")).toBeNull();
  });

  it("keeps the paths closed on Core's own donor name", async () => {
    const response = await proxy(
      donorRequest("donor.asymmetric.al", ENDPOINT, POST),
    );

    expect(lookups).toEqual([]);
    expect(response.headers.get("x-middleware-next")).toBeNull();
  });

  it.each([
    [`GET ${ENDPOINT}`, 405, 404],
    [`POST ${ENDPOINT}`, 401, 404],
    [`GET ${SITE}`, 200, null],
    [`GET ${SITE}/api/mcp`, 200, null],
  ])(
    "answers %s on the website and not on a donor account address",
    async (call, onWebsite, onAccountAddress) => {
      vi.stubEnv("DONOR_ACCOUNT_ZONE", "donor.asymmetric.al");

      await expect(statusFromHandler(ACTIVE, call)).resolves.toBe(onWebsite);
      expect(accountLookups).toEqual([]);

      await expect(statusFromHandler(ACCOUNT, call)).resolves.toBe(
        onAccountAddress,
      );
      expect(accountLookups).toEqual(["hope"]);
      expect(lookups).not.toContain(ACCOUNT);
    },
  );
});
