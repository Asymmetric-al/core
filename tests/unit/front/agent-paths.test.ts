import {
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../packages/api/tests/fixtures/fake-supabase-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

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

const lookups: string[] = [];

describe("AL-2898: the paths for agents on an organization's own address", () => {
  beforeEach(() => {
    lookups.splice(0);
    vi.stubEnv("CORE_SERVE_UNDER_PATHS", "");
    vi.stubEnv("AGENT_CONNECTIONS_ENABLED", "true");
    vi.stubEnv("AGENT_CONNECTIONS_ISSUER", "https://admin.asymmetric.al");
    vi.stubGlobal(
      "fetch",
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const { pathname } = postgrestRequestUrl(input);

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
});
