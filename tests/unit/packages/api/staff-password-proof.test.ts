import { z } from "zod";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, expect, test, vi } from "vitest";

import {
  administrator,
  callerFetch,
  callerHeaders,
} from "./admin/organization-funds-fixture";

const email = "staff@localhost.test";

const staff = {
  ...administrator,
  email,
  staffRole: "development",
  isTenantAdmin: false,
} as const;

const check = vi.fn();
const write = vi.fn();

const session = callerFetch(staff, async (url, request) => {
  if (
    url.pathname !== "/rest/v1/rpc/check_staff_session" ||
    request.method !== "POST"
  ) {
    throw new Error("Unexpected session call");
  }

  z.strictObject({
    p_tenant_id: z.literal(staff.tenantId),
    p_touch: z.literal(false),
  }).parse(await request.json());

  return Response.json({
    state: "active",
    user_id: staff.userId,
    session_id: "session",
    proof: null,
  });
});

const transport = vi.fn<typeof fetch>(async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);

  if (url.origin !== process.env.NEXT_PUBLIC_SUPABASE_URL) {
    throw new Error("Unexpected verification host");
  }

  const auth = request.headers.get("authorization");

  if (auth === "Bearer fixture") {
    return await session(request);
  }

  if (request.method !== "POST") {
    throw new Error("Unexpected proof method");
  }

  if (
    url.pathname === "/auth/v1/token" &&
    url.searchParams.get("grant_type") === "password"
  ) {
    check(auth, await request.json());

    return Response.json({
      user: { id: staff.userId, email },
      access_token: "proof-session",
      refresh_token: "refresh",
      expires_in: 3600,
      token_type: "bearer",
    });
  }

  if (url.pathname === "/auth/v1/logout" && auth === "Bearer proof-session") {
    return new Response(null, { status: 204 });
  }

  if (auth !== "Bearer offline-admin") {
    throw new Error("Expected an admin write");
  }

  switch (url.pathname) {
    case "/rest/v1/rpc/reserve_sign_in_attempt": {
      return Response.json("window");
    }

    case "/rest/v1/rpc/settle_sign_in_attempt": {
      return Response.json(null);
    }

    case "/rest/v1/rpc/record_staff_proof": {
      write("record_staff_proof", await request.json());

      return Response.json(true);
    }

    default: {
      throw new Error(`Unexpected verification call ${url.pathname}`);
    }
  }
});

const handlers = () =>
  import("../../../../packages/api/src/auth/staff-password-proof");

function req(
  path: string,
  body?: { password: string },
  host = "localhost:3130",
) {
  return new NextRequest(`http://${host}/api/admin/staff-session/${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      ...callerHeaders(staff),
      host,
      origin: `http://${host}`,
      "content-type": "application/json",
      "x-forwarded-for": "127.0.0.1",
    },
    ...(body && { body: JSON.stringify(body) }),
  });
}

beforeEach(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-admin");
  vi.stubGlobal("fetch", transport);

  return () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();

    for (const result of transport.mock.settledResults) {
      if (result.type === "rejected") {
        throw new Error("Unexpected offline request", { cause: result.value });
      }
    }
  };
});

test("records password proof in the same session and organization after checking the current password", async () => {
  const password = randomUUID();

  const res = await (
    await handlers()
  ).passwordPOST(req("password", { password }));

  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toContain("no-store");
  expect(check).toHaveBeenCalledExactlyOnceWith(
    `Bearer ${process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY}`,
    expect.objectContaining({ email, password }),
  );
  expect(check).toHaveBeenCalledBefore(write);
  expect(write).toHaveBeenCalledWith("record_staff_proof", {
    p_user_id: staff.userId,
    p_session_id: "session",
    p_tenant_id: staff.tenantId,
    p_method: "password",
  });
});

test("rejects a tenant-owned credential endpoint before opening the session", async () => {
  expect(
    (
      await (
        await handlers()
      ).passwordPOST(
        req("password", { password: randomUUID() }, "ministry.example.org"),
      )
    ).status,
  ).toBe(404);
  expect(check).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});
