import { createHash } from "node:crypto";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { proxy } from "../../../../apps/admin/proxy";
import {
  QUICKBOOKS_CALLBACK_PATH,
  XERO_CALLBACK_PATH,
} from "../../../../packages/api/src/admin/accounting/connection-return";
import { stubSupabasePublicEnv } from "../../helpers/supabase-public-env";

const HOST = "localhost:3030";
const RETURNED = "?code=one-time-code&state=one-time-state&realmId=9130347";

const SCOPE_COOKIE = `asym-accounting-connect-${createHash("sha256")
  .update("one-time-state")
  .digest("hex")
  .slice(0, 16)}`;

const part = (...value: Parameters<typeof JSON.stringify>) =>
  Buffer.from(JSON.stringify(...value)).toString("base64url");

function staffCookie() {
  const exp = Math.floor(Date.now() / 1000) + 3600;

  const session = part({
    access_token: [
      part({ alg: "HS256", typ: "JWT" }),
      part({ sub: "user", session_id: "session-a", exp }),
      "c2ln",
    ].join("."),
    refresh_token: "refresh",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: exp,
    user: { id: "user" },
  });

  return `sb-local-db-auth-token=base64-${session}`;
}

const open = async (path: string) =>
  await proxy(
    new NextRequest(`http://${HOST}${path}`, {
      headers: {
        cookie: `${staffCookie()}; ${SCOPE_COOKIE}=tenant.assignment`,
        host: HOST,
      },
    }),
  );

let staffSession: Response;

beforeEach(() => {
  staffSession = Response.json({ state: "expired" });
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const { url } = new Request(input, init);

      if (url.includes("/auth/v1/user")) {
        return Response.json({ id: "user", aud: "authenticated" });
      }

      if (url.includes("/auth/v1/logout")) {
        return new Response(null, { status: 204 });
      }

      if (url.includes("/rest/v1/rpc/check_staff_session")) {
        return staffSession;
      }

      throw new Error(`Unexpected request: ${url}`);
    },
  );

  return stubSupabasePublicEnv("http://local-db.example", "fixture");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe.each([
  ["QuickBooks", QUICKBOOKS_CALLBACK_PATH, ""],
  ["Xero", XERO_CALLBACK_PATH, "&provider=xero"],
])(
  "the return from %s when the staff session can’t be used",
  (_name, callback, hint) => {
    it.each([
      [
        "has ended",
        () => Response.json({ state: "expired" }),
        401,
        "wrong_session",
      ],
      [
        "can’t be checked",
        () => Response.json({ message: "down" }, { status: 500 }),
        503,
        "unavailable",
      ],
    ])(
      "leaves the return address when it %s",
      async (_label, session, status, result) => {
        staffSession = session();
        const other = await open("/api/admin/accounting/connection");
        expect(other.status).toBe(status);
        expect(other.headers.get("location")).toBeNull();

        staffSession = session();
        const response = await open(`${callback}${RETURNED}`);
        expect(response.status).toBe(303);
        expect(response.headers.get("location")).toBe(
          `http://${HOST}/accounting?connect=${result}${hint}`,
        );
        expect(response.headers.get("cache-control")).toContain("no-store");
        expect(response.headers.get("referrer-policy")).toBe("no-referrer");
        expect(response.cookies.get(SCOPE_COOKIE)).toMatchObject({
          value: "",
          maxAge: 0,
          path: callback,
          httpOnly: true,
          sameSite: "lax",
        });
        expect(
          response.cookies
            .getAll()
            .map(({ name }) => name)
            .filter((name) => name !== SCOPE_COOKIE),
        ).toEqual(other.cookies.getAll().map(({ name }) => name));
        expect(JSON.stringify([...response.headers])).not.toMatch(
          /one-time-code|one-time-state|9130347/u,
        );
      },
    );
  },
);
