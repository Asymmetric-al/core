import { sessionCookie, withRequestStore } from "./next-request-store";
import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { offlineFetch } from "./offline-supabase";
import { withOperation } from "../../src/shared/with-operation";

import type { AuthContext, AuthContextReader } from "@asym/auth/context";
import type { AuthMembership } from "@asym/auth/permissions";

const invalidInputErrorSchema = z.strictObject({
  error: z.string(),
  code: z.string(),
  requestId: z.string(),
});

const ports = { readAuth: vi.fn<AuthContextReader["getAuthContext"]>() };

const TENANT = "00000000-0000-4000-8000-0000000000a1";

function context(membership: Partial<AuthMembership> | null): AuthContext {
  const memberships: AuthMembership[] = membership
    ? [
        {
          tenantId: TENANT,
          role: "staff",
          staffRole: "development",
          isActive: true,
          isTenantAdmin: false,
          ...membership,
        },
      ]
    : [];

  return {
    userId: "00000000-0000-4000-8000-0000000000b1",
    email: null,
    tenantId: TENANT,
    role: membership?.isTenantAdmin ? "admin" : (membership?.role ?? "staff"),
    assignment: membership
      ? {
          assignmentId: "00000000-0000-4000-8000-000000000001",
          tenantId: TENANT,
          userId: "00000000-0000-4000-8000-0000000000b1",
          membershipRole: membership.role ?? "staff",
          staffRole:
            membership.staffRole === undefined
              ? "development"
              : membership.staffRole,
          isTenantAdmin: membership.isTenantAdmin ?? false,
          revision: "1",
        }
      : null,
    memberships,
    profileId: "00000000-0000-4000-8000-0000000000c1",
    isAuthenticated: true,
  };
}

const request = () =>
  new NextRequest("https://admin.example.test/api/x", {
    headers: { cookie: `__Host-sb-127-auth-token=${sessionCookie()}` },
  });

const ok = vi.fn(async () => NextResponse.json({ ok: true }));

async function status(
  options: Parameters<typeof withOperation>[1],
  auth: AuthContext,
) {
  ports.readAuth.mockResolvedValue(auth);

  const incoming = request();

  const result = await withRequestStore(incoming, () =>
    withOperation(ok, options, ports)(incoming),
  );

  return result.status;
}

beforeEach(() => {
  vi.clearAllMocks();
  offlineFetch(() => {
    throw new Error("An access probe must not reach the database");
  });
});

describe("withOperation access options (AL-2675)", () => {
  it("does not run the caller handler without a resolved assignment", async () => {
    await expect(status({}, context(null))).resolves.toBe(403);
    expect(ok).not.toHaveBeenCalled();
  });

  it("capability: admits a holder and refuses a row whose bundle lacks it", async () => {
    const gate = { capability: "contributions.apply_corrections" } as const;
    await expect(status(gate, context({ staffRole: "finance" }))).resolves.toBe(
      200,
    );
    await expect(
      status(gate, context({ staffRole: "mobilizer" })),
    ).resolves.toBe(403);
    await expect(
      status(gate, context({ role: "donor", staffRole: null })),
    ).resolves.toBe(403);
  });

  it("tenantAdministrator: admits only the flagged staff row", async () => {
    const gate = { tenantAdministrator: true } as const;
    await expect(status(gate, context({ isTenantAdmin: true }))).resolves.toBe(
      200,
    );
    await expect(status(gate, context({ isTenantAdmin: false }))).resolves.toBe(
      403,
    );
  });

  it("roleClasses: admits a live membership of a listed class", async () => {
    const gate = { roleClasses: ["donor", "staff"] } as const;
    await expect(
      status(gate, context({ role: "donor", staffRole: null })),
    ).resolves.toBe(200);
    await expect(status(gate, context({}))).resolves.toBe(200);
    await expect(
      status(gate, context({ role: "missionary", staffRole: null })),
    ).resolves.toBe(403);
  });

  it("an unauthenticated caller gets 401 under every option", async () => {
    const anonymous: AuthContext = {
      ...context(null),
      isAuthenticated: false,
      userId: null,
      role: null,
    };

    for (const gate of [
      { capability: "admin.dashboard.access" as const },
      { tenantAdministrator: true as const },
      { roleClasses: ["staff" as const] },
    ]) {
      await expect(status(gate, anonymous)).resolves.toBe(401);
    }

    expect(ok).not.toHaveBeenCalled();
  });
});

describe("authenticated mutation admission", () => {
  it.each(["admin", "donor", "missionary"])(
    "verifies browser writes on %s",
    async (surface) => {
      ports.readAuth.mockResolvedValue(context({}));
      const origin = `https://${surface}.example.test`;

      const submit = (headers: Record<string, string>, body?: string) =>
        withOperation(
          ok,
          undefined,
          ports,
        )(
          new NextRequest(`${origin}/api/example`, {
            method: "PATCH",
            headers: { authorization: "Bearer example", ...headers },
            body,
          }),
        );

      expect(
        (
          await submit(
            {
              origin,
              "sec-fetch-site": "same-origin",
              "content-type": "application/json",
            },
            "{}",
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await submit(
            {
              origin: "https://other.example.test",
              "content-type": "application/json",
            },
            "{}",
          )
        ).status,
      ).toBe(403);
      expect(
        (await submit({ origin, "sec-fetch-site": "same-site" })).status,
      ).toBe(403);
      const wrongType = await submit({ "content-type": "text/plain" }, "{}");
      expect(wrongType.status).toBe(415);
      expect(wrongType.headers.get("cache-control")).toBe("no-store");

      const wrongTypeBody = invalidInputErrorSchema.parse(
        await wrongType.json(),
      );

      expect(wrongTypeBody).toEqual({
        error: "Check the form and try again.",
        code: "INVALID_INPUT",
        requestId: wrongTypeBody.requestId,
      });
      const defaultType = await submit({}, "{}");
      expect(defaultType.status).toBe(415);
      await expect(defaultType.json()).resolves.toMatchObject({
        code: "INVALID_INPUT",
      });
      expect((await submit({})).status).toBe(200);
    },
  );

  it.each<{ sent: string; headers: Record<string, string>; answer: number }>([
    {
      sent: "a declared length",
      headers: { "content-length": "5" },
      answer: 415,
    },
    {
      sent: "a chunked body",
      headers: { "transfer-encoding": "chunked" },
      answer: 415,
    },
    { sent: "an empty body", headers: { "content-length": "0" }, answer: 200 },
    { sent: "no body", headers: {}, answer: 200 },
  ])(
    "answers $answer to a write without a content type that has $sent",
    async ({ headers, answer }) => {
      ports.readAuth.mockResolvedValue(context({}));

      const untyped = new NextRequest(
        "https://admin.example.test/api/example",
        {
          method: "POST",
          headers: { authorization: "Bearer example", ...headers },
        },
      );

      expect(untyped.headers.has("content-type")).toBe(false);

      const response = await withOperation(ok, undefined, ports)(untyped);

      expect(response.status).toBe(answer);
    },
  );

  it.each<{
    caller: string;
    method: "GET" | "POST";
    headers: Record<string, string>;
    answer: number;
  }>([
    {
      caller: "a write no page started, with a bearer token",
      method: "POST",
      headers: { "sec-fetch-site": "none", authorization: "Bearer example" },
      answer: 200,
    },
    {
      caller: "a write no page started, with a bearer token and a cookie",
      method: "POST",
      headers: {
        "sec-fetch-site": "none",
        authorization: "Bearer example",
        cookie: "session=example",
      },
      answer: 403,
    },
    {
      caller: "a write no page started, without a bearer token",
      method: "POST",
      headers: { "sec-fetch-site": "none" },
      answer: 403,
    },
    {
      caller: "a write from another site, with a bearer token",
      method: "POST",
      headers: {
        "sec-fetch-site": "cross-site",
        authorization: "Bearer example",
      },
      answer: 403,
    },
    {
      caller: "a read typed into the address bar",
      method: "GET",
      headers: {
        "sec-fetch-site": "none",
        cookie: `__Host-sb-127-auth-token=${sessionCookie()}`,
      },
      answer: 200,
    },
    {
      caller: "a read opened from another site",
      method: "GET",
      headers: {
        "sec-fetch-site": "cross-site",
        cookie: `__Host-sb-127-auth-token=${sessionCookie()}`,
      },
      answer: 200,
    },
  ])("answers $answer to $caller", async ({ method, headers, answer }) => {
    ports.readAuth.mockResolvedValue(context({}));

    const incoming = new NextRequest("https://admin.example.test/api/example", {
      method,
      headers,
    });

    const response = await withRequestStore(incoming, () =>
      withOperation(ok, undefined, ports)(incoming),
    );

    expect(response.status).toBe(answer);
  });

  it("refuses raw file bytes even when a route asks to accept them", async () => {
    ports.readAuth.mockResolvedValue(context({}));

    const submit = async (gate: Parameters<typeof withOperation>[1]) => {
      const { status: answered } = await withOperation(
        ok,
        gate,
        ports,
      )(
        new NextRequest("https://admin.example.test/api/example", {
          method: "POST",
          headers: {
            authorization: "Bearer example",
            "content-type": "application/octet-stream",
          },
          body: "a,b",
        }),
      );

      return answered;
    };

    await expect(submit(undefined)).resolves.toBe(415);
    const legacy = { roleClasses: ["staff"], fileBytes: true } as const;
    await expect(submit(legacy)).resolves.toBe(415);
  });
});
