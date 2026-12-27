import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  installProxyHarness,
  OPS,
  request,
  state,
  TENANT,
  USER,
  useMode,
} from "./operator-area-proxy-harness";

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The landing decision must see the operator list's answer, a failed read and a live membership from one session client, without a network.
vi.mock("@supabase/ssr", async () =>
  (await import("./operator-area-proxy-harness")).supabaseSsrModule(),
);

const { proxy } = await import("../../../../apps/admin/proxy");

const OFF = { name: "off", base: "" } as const;

const STAFF_ROW = {
  id: "00000000-0000-4000-8000-000000000101",
  user_id: USER,
  tenant_id: TENANT,
  role: "staff",
  staff_role: "finance",
  is_tenant_admin: false,
  updated_at: "2026-12-22T09:00:00.000000+00:00",
};

const DONOR_ROW = { ...STAFF_ROW, role: "donor", staff_role: null };

async function landing(
  path: string,
  init: Parameters<typeof request>[2] = {},
): Promise<{ status: number; path: string | null }> {
  const response = await proxy(request(OFF, path, init));
  const location = response.headers.get("location");

  if (location === null) {
    return { status: response.status, path: null };
  }

  const url = new URL(location);

  return { status: response.status, path: `${url.pathname}${url.search}` };
}

installProxyHarness();

describe("AL-2671 FR-75 (b): where a signed-in person with no membership lands in Mission Control", () => {
  useMode(OFF);

  beforeEach(() => {
    state.user = { id: USER };
  });

  it("takes a platform operator from plain /login to the operator area, not to No access", async () => {
    await expect(landing("/login")).resolves.toEqual({
      status: 307,
      path: "/",
    });
    await expect(landing("/")).resolves.toEqual({
      status: 307,
      path: "/operator",
    });
  });

  it("keeps the rotated session cookies on the way to the operator area", async () => {
    state.refresh = true;
    const response = await proxy(request(OFF, "/"));

    expect(response.headers.get("location")).toContain("/operator");
    expect(response.headers.get("set-cookie")).toContain("rotated-session");
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("does not admit anyone by itself: the area still asks the operator list again", async () => {
    await landing("/");
    state.rpcCalls = [];
    state.listAnswer = { data: false, error: null };

    const response = await proxy(request(OFF, "/operator"));

    expect(response.status).toBe(404);
    expect(state.rpcCalls).toEqual(["caller_is_platform_operator"]);
  });

  it.each([
    ["is not on the operator list", { data: false, error: null }],
    [
      "has an unreadable operator list",
      { data: null, error: { code: "57014", message: "timeout" } },
    ],
    ["gets an answer that is not a boolean", { data: "true", error: null }],
  ])("sends a person who %s to No access as before", async (_, answer) => {
    state.listAnswer = answer;

    await expect(landing("/")).resolves.toEqual({
      status: 307,
      path: "/no-access",
    });
  });

  it("sends the person to No access when the operator read throws", async () => {
    state.rpcThrows = true;

    await expect(landing("/")).resolves.toEqual({
      status: 307,
      path: "/no-access",
    });
  });

  it("leaves an operator who holds a staff membership in their organization", async () => {
    state.assignments = [STAFF_ROW];

    await expect(landing("/")).resolves.toEqual({
      status: 307,
      path: `/${TENANT}`,
    });
    expect(state.rpcCalls).not.toContain("caller_is_platform_operator");
  });

  it("asks no operator question for a person with another kind of membership", async () => {
    state.assignments = [DONOR_ROW];

    await expect(landing("/")).resolves.toEqual({
      status: 307,
      path: "/no-access",
    });
    expect(state.rpcCalls).not.toContain("caller_is_platform_operator");
  });

  it("does not point at the operator area from an address where that area answers 404", async () => {
    await expect(landing("/", { host: "localhost:3030" })).resolves.toEqual({
      status: 307,
      path: "/no-access",
    });
    expect(state.rpcCalls).not.toContain("caller_is_platform_operator");
  });

  it("does not reveal the area through a forwarded host that is not the operations address", async () => {
    await expect(
      landing("/", { headers: { "x-forwarded-host": `other.${OPS}` } }),
    ).resolves.toEqual({ status: 307, path: "/no-access" });
  });

  it("still sends a signed-out visitor to sign-in", async () => {
    state.user = null;

    const { path } = await landing("/");
    expect(path).toMatch(/^\/login/);
    expect(state.rpcCalls).not.toContain("caller_is_platform_operator");
  });
});
