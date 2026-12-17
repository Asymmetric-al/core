import { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, assert, expect, test, vi } from "vitest";

import { isRefusalOf } from "./isolation-probe";
import { sweepClients } from "./live-stack";
import { mintToken } from "./tokens";

const stack = {
  postgrestUrl: "http://postgrest.invalid",
  jwtSecret: "a-test-secret-that-is-at-least-32-chars",
  databaseUrl: "",
};

function captureRequest(response: Response) {
  const send = vi.fn<typeof fetch>().mockResolvedValue(response);
  vi.stubGlobal("fetch", send);
  vi.setSystemTime(1_700_000_000_000);

  return () => {
    expect(send).toHaveBeenCalledOnce();
    const call = send.mock.calls[0];
    assert.isDefined(call);

    return new Request(...call);
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("passes an unexposed schema through to PostgREST as the service role", async () => {
  const request = captureRequest(
    Response.json(
      { code: "PGRST106", message: "Invalid schema" },
      { status: 406 },
    ),
  );

  const { error } = await sweepClients(stack, { role: "service_role" })
    .probeRelation("authz", "memberships")
    .select("user_id")
    .limit(0);

  expect(error?.code).toBe("PGRST106");
  const { url, headers, method } = request();
  expect(method).toBe("GET");
  expect(url).toBe(
    "http://postgrest.invalid/memberships?select=user_id&limit=0",
  );
  expect(headers.get("Accept-Profile")).toBe("authz");
  const token = mintToken({ role: "service_role" }, stack.jwtSecret);
  expect(headers.get("Authorization")).toBe(`Bearer ${token}`);
  expect(headers.get("apikey")).toBe(token);
});

test("sweeps a relation absent from generated types with the caller's assignment and filter", async () => {
  const request = captureRequest(
    Response.json([{ tenant_id: "other" }], {
      headers: { "Content-Range": "0-0/7" },
    }),
  );

  const claims = { role: "authenticated", sub: "caller" };

  const { probeRelation } = sweepClients(stack, claims, {
    "x-asym-tenant": "home",
    "x-asym-assignment": "staff",
  });

  const { data, count, error } = await probeRelation(null, "new_relation")
    .select("tenant_id", { count: "exact" })
    .neq("tenant_id", "home")
    .limit(3);

  expect(error).toBeNull();
  expect(data).toEqual([{ tenant_id: "other" }]);
  expect(count).toBe(7);
  const { url, headers, method } = request();
  expect(method).toBe("GET");
  expect(url).toBe(
    "http://postgrest.invalid/new_relation?select=tenant_id&tenant_id=neq.home&limit=3",
  );
  expect(headers.get("Prefer")).toBe("count=exact");
  expect(headers.get("Accept-Profile")).toBe("public");
  expect(headers.get("x-asym-tenant")).toBe("home");
  expect(headers.get("x-asym-assignment")).toBe("staff");
  const token = mintToken(claims, stack.jwtSecret);
  expect(headers.get("Authorization")).toBe(`Bearer ${token}`);
  expect(headers.get("apikey")).toBe(token);
});

test("uses the same tenant, assignment and provider session for profile and catalog reads", async () => {
  const request = captureRequest(Response.json([{ id: "caller" }]));

  const claims = {
    role: "authenticated",
    sub: "caller",
    session_id: "session",
  };

  const { client, probeRelation } = sweepClients(stack, claims, {
    "x-asym-tenant": "home",
    "x-asym-assignment": "staff",
  });

  expect(client).toBeInstanceOf(SupabaseClient);

  const { data, error } = await client
    .from("profiles")
    .select("id")
    .eq("id", "caller");

  expect(error).toBeNull();
  expect(data).toEqual([{ id: "caller" }]);
  const { url, headers, method } = request();
  expect(method).toBe("GET");
  expect(url).toBe("http://postgrest.invalid/profiles?select=id&id=eq.caller");
  expect(headers.get("Accept-Profile")).toBe("public");
  expect(headers.get("x-asym-tenant")).toBe("home");
  expect(headers.get("x-asym-assignment")).toBe("staff");
  const token = mintToken(claims, stack.jwtSecret);
  expect(headers.get("Authorization")).toBe(`Bearer ${token}`);
  expect(headers.get("apikey")).toBe(token);

  const page = captureRequest(Response.json([{ key: "visible" }]));
  vi.setSystemTime(1_700_000_010_000);

  const keys = await probeRelation("new_schema", "new_relation")
    .select("key")
    .order("key")
    .range(3, 5);

  expect(keys.error).toBeNull();
  expect(keys.data).toEqual([{ key: "visible" }]);
  const probe = page();
  expect(probe.url).toBe(
    "http://postgrest.invalid/new_relation?select=key&order=key.asc&offset=3&limit=3",
  );
  expect(probe.headers.get("Accept-Profile")).toBe("new_schema");
  expect(probe.headers.get("x-asym-tenant")).toBe("home");
  expect(probe.headers.get("x-asym-assignment")).toBe("staff");
  expect(probe.headers.get("Authorization")).toBe(`Bearer ${token}`);
  expect(probe.headers.get("apikey")).toBe(token);
});

test("preserves a refusal for the probed relation and rejects an unrelated refusal", async () => {
  const request = captureRequest(
    Response.json(
      { code: "42501", message: "permission denied for table new_relation" },
      { status: 403 },
    ),
  );

  const { data, error } = await sweepClients(stack, { role: "anon" })
    .probeRelation("public", "new_relation")
    .select("tenant_id", { count: "exact" })
    .limit(3);

  expect(data).toBeNull();
  assert.isNotNull(error);
  expect(isRefusalOf(error, { schema: "public", table: "new_relation" })).toBe(
    true,
  );
  expect(isRefusalOf(error, { schema: "public", table: "profiles" })).toBe(
    false,
  );
  const { headers, url } = request();
  expect(url).toBe(
    "http://postgrest.invalid/new_relation?select=tenant_id&limit=3",
  );
  expect(headers.get("Accept-Profile")).toBe("public");
  const token = mintToken({ role: "anon" }, stack.jwtSecret);
  expect(headers.get("Authorization")).toBe(`Bearer ${token}`);
  expect(headers.get("apikey")).toBe(token);
});
