import { z } from "zod";
import { randomBytes } from "node:crypto";

import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { stubSupabasePublicEnv } from "../helpers/supabase-public-env";
import {
  FRONT_ORIGIN_HEADER,
  FRONT_STAMP_HEADER,
  resetFrontConfigLogForTests,
  signFrontStamp,
} from "../../../packages/auth/front";
import {
  signWebStudioSelection,
  WEB_STUDIO_TENANT_COOKIE,
} from "../../../packages/auth/web-studio";

const USER = "00000000-0000-4000-8000-0000000000a1";
const TA = "00000000-0000-0000-0000-000000000001";
const TB = "00000000-0000-0000-0000-000000000002";
const ROW_A = "00000000-0000-4000-8000-000000000201";
const ROW_B = "00000000-0000-4000-8000-000000000202";
const SECRET = "unit-test-web-studio-core-name-secret";
const FRONT_ORIGIN = "https://one.asymmetric.al";
const ADMIN_INTERNAL = "https://admin-internal.asymmetric.al";

const state = vi.hoisted(() => ({
  rows: [] as unknown[],
  lookups: 0,
}));

const payload = vi.hoisted(() => ({
  GET: vi.fn(async () => new Response("served")),
  POST: vi.fn(async () => new Response("served")),
  PATCH: vi.fn(async () => new Response("served")),
  PUT: vi.fn(async () => new Response("served")),
  DELETE: vi.fn(async () => new Response("served")),
  OPTIONS: vi.fn(async () => new Response("served")),
}));

vi.mock("@payload-config", () => ({ default: {} }));

vi.mock(
  "../../../apps/admin/node_modules/@payloadcms/next/dist/exports/routes.js",
  () => ({
    REST_GET: () => payload.GET,
    REST_POST: () => payload.POST,
    REST_PATCH: () => payload.PATCH,
    REST_PUT: () => payload.PUT,
    REST_DELETE: () => payload.DELETE,
    REST_OPTIONS: () => payload.OPTIONS,
  }),
);

vi.mock("@supabase/ssr", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createServerClient: () => ({
    auth: {
      getUser: async () => ({
        data: { user: { id: USER, email: "staff@example.org" } },
      }),
    },
    rpc: async (fn: string) => {
      if (fn === "check_staff_session") {
        return { data: { state: "unrestricted" }, error: null };
      }

      if (fn !== "current_user_assignments") {
        throw new Error(fn);
      }

      return { data: state.rows, error: null };
    },
  }),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: () => {
      state.lookups += 1;
      throw new Error("no name lookup on Core's name");
    },
  }),
}));

const { proxy } = await import("../../../apps/admin/proxy");

const route =
  await import("../../../apps/admin/app/(payload)/web-studio/api/[...slug]/route");

function staffRow(id: string, tenantId: string) {
  return {
    id,
    user_id: USER,
    tenant_id: tenantId,
    role: "staff",
    staff_role: "development",
    is_tenant_admin: false,
    updated_at: "2026-12-05T00:00:00.000000+00:00",
  };
}

let key: string;

async function selection(tenantId: string, assignmentId: string) {
  return `${WEB_STUDIO_TENANT_COOKIE}=${await signWebStudioSelection({ tenantId, assignmentId }, SECRET)}`;
}

async function throughProxy(
  method: "GET" | "PATCH",
  path: string,
  cookie: string,
  claims: Record<string, string> = {},
) {
  const stamp = await signFrontStamp(FRONT_ORIGIN, "/admin", key);
  const url = `${ADMIN_INTERNAL}/admin/web-studio/api${path}`;

  const headers = {
    [FRONT_ORIGIN_HEADER]: FRONT_ORIGIN,
    [FRONT_STAMP_HEADER]: stamp,
    origin: FRONT_ORIGIN,
    cookie: `__Host-sb-example-auth-token=x; ${cookie}`,
    ...claims,
  };

  const admitted = await proxy(
    new NextRequest(url, {
      method,
      headers,
      nextConfig: { basePath: "/admin" },
    }),
  );

  expect(admitted.headers.get("x-middleware-next"), path).toBe("1");
  const forwarded = new Headers();

  for (const name of (
    admitted.headers.get("x-middleware-override-headers") ?? ""
  )
    .split(",")
    .filter(Boolean)) {
    const value = admitted.headers.get(`x-middleware-request-${name}`);

    if (value !== null) {
      forwarded.set(name, value);
    }
  }

  expect(forwarded.get("x-asym-name-tenant")).toBe("core");
  expect(forwarded.get("x-asym-name-generation")).toBeNull();

  const init: RequestInit =
    method === "PATCH"
      ? { method, headers: forwarded, body: "{}" }
      : { method, headers: forwarded };

  const handle = z
    .function({
      input: [
        z.instanceof(Request),
        z.object({
          params: z.promise(z.object({ slug: z.array(z.string()) })),
        }),
      ],
      output: z.promise(z.instanceof(Response)),
    })
    .parse(route[method]);

  return await handle(new Request(url, init), {
    params: Promise.resolve({ slug: path.split("/").filter(Boolean) }),
  });
}

beforeEach(() => {
  stubSupabasePublicEnv();
  resetFrontConfigLogForTests();
  key = randomBytes(32).toString("hex").slice(0, 32);
  state.rows = [staffRow(ROW_A, TA), staffRow(ROW_B, TB)];
  state.lookups = 0;

  for (const handler of Object.values(payload)) {
    handler.mockClear();
  }

  vi.stubEnv("CORE_SERVE_UNDER_PATHS", "1");
  vi.stubEnv("CORE_APP_BASE_PATH", "/admin");
  vi.stubEnv("FRONT_STAMP_KEY", key);
  vi.stubEnv("FRONT_STAMP_KEY_PREVIOUS", "");
  vi.stubEnv("PAYLOAD_SECRET", SECRET);
  vi.stubEnv("E2E_AUTH_BYPASS", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("with paths on, Web Studio's REST calls on Core's name pass the real gate in the organization the person chose (issue 2671 carry item 8a)", () => {
  it.each([
    [TA, ROW_A],
    [TB, ROW_B],
  ] as const)(
    "a read and a write in the organization the Web Studio cookie names (%s) reach Payload",
    async (tenantId, rowId) => {
      const cookie = await selection(tenantId, rowId);
      const read = await throughProxy("GET", "/pages", cookie);
      expect(read.status).toBe(200);
      await expect(read.text()).resolves.toBe("served");

      const write = await throughProxy("PATCH", "/pages/1", cookie, {
        "x-asym-tenant": tenantId,
        "x-asym-assignment": rowId,
      });

      expect(write.status).toBe(200);
      expect(payload.GET).toHaveBeenCalledOnce();
      expect(payload.PATCH).toHaveBeenCalledOnce();
      expect(state.lookups).toBe(0);
    },
  );

  it("a write that names another organization than the cookie's is refused and Payload never runs", async () => {
    const cookie = await selection(TA, ROW_A);

    const write = await throughProxy("PATCH", "/pages/1", cookie, {
      "x-asym-tenant": TB,
      "x-asym-assignment": ROW_B,
    });

    expect(write.status).toBe(409);
    expect(payload.PATCH).not.toHaveBeenCalled();
  });

  it("a cookie naming an organization the person no longer belongs to is refused and Payload never runs", async () => {
    state.rows = [staffRow(ROW_A, TA)];

    const read = await throughProxy(
      "GET",
      "/pages",
      await selection(TB, ROW_B),
    );

    expect(read.status).toBe(403);
    expect(payload.GET).not.toHaveBeenCalled();
  });
});
