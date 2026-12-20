import { serviceClient, scopedClient } from "./staff-clients";
import { staffRequests, staffRpc } from "./staff-requests";
import type { Caller } from "./organization-funds-fixture";
import { isText } from "../../../../../packages/auth/guards";
import { NextRequest } from "next/server";
import {
  afterEach,
  assert,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { POST as identityPOST } from "../../../../../packages/api/src/admin/sites/identity";

const USER = "00000000-0000-4000-9000-000000000001";
const TENANT = "00000000-0000-4000-8000-0000000000a1";
const OTHER_TENANT = "00000000-0000-4000-8000-0000000000b2";
const ADMIN_ROW = "00000000-0000-4000-8000-00000000a0a1";
const STAFF_ROW = "00000000-0000-4000-8000-00000000a0a2";
const SITE = "00000000-0000-4000-8000-00000000c0c1";

const session =
  vi.fn<
    (name: string, args: unknown) => Promise<{ data: unknown; error: unknown }>
  >();

const staff = staffRequests("sites-fixture", async (url, request) => {
  if (
    request.headers.get("x-asym-assignment") !== ADMIN_ROW ||
    ![
      "/rest/v1/rpc/set_site_identity",
      "/rest/v1/rpc/check_staff_session",
    ].includes(url.pathname)
  ) {
    throw new Error("Unexpected site identity session");
  }

  return await staffRpc(url, request, USER, TENANT, session);
});

function makeAuth(
  membershipRole: "staff" | "missionary" | "donor",
  isTenantAdmin = false,
): Caller {
  return {
    userId: USER,
    email: "member@example.org",
    tenantId: TENANT,
    role: membershipRole,
    staffRole: membershipRole === "staff" ? "development" : null,
    isTenantAdmin,
    assignmentId: isTenantAdmin ? ADMIN_ROW : STAFF_ROW,
    revision: "1",
    profileId: "00000000-0000-4000-8000-000000000001",
  };
}

function postIdentity(body: unknown, contentType = "application/json") {
  return new NextRequest(
    "https://admin.example.test/api/admin/sites/identity",
    {
      method: "POST",
      headers: {
        "content-type": contentType,
        ...staff.headers(),
      },
      body: isText(body) ? body : JSON.stringify(body),
    },
  );
}

describe("AL-2671 N2 part 3 PR A: admin Site identity route and contract", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    assert.deepEqual(serviceClient.mock.calls, []);
  });

  it("calls set_site_identity once with auth.tenantId and returns 200 with Cache-Control: no-store", async () => {
    staff.select(makeAuth("staff", true));

    const forged = postIdentity({
      siteId: SITE,
      name: "Alpha",
      footerCredit: false,
    });

    forged.headers.set("x-asym-tenant", OTHER_TENANT);
    const refused = await identityPOST(forged);
    expect(refused.status).toBe(401);
    expect(refused.headers.get("x-asym-scope-refused")).toBe("no_assignment");
    expect(scopedClient).not.toHaveBeenCalled();
    expect(session).not.toHaveBeenCalled();

    const rpc = vi.fn().mockResolvedValue({
      data: {
        id: SITE,
        tenant_id: TENANT,
        name: "Hope International",
        is_default: true,
        status: "active",
        primary_domain: "hope.example",
        footer_credit: true,
      },
      error: null,
    });

    session.mockImplementation(rpc);

    const res = await identityPOST(
      postIdentity({
        siteId: SITE,
        name: "Hope International",
        footerCredit: true,
      }),
    );

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    await expect(res.json()).resolves.toEqual({
      site: {
        id: SITE,
        name: "Hope International",
        is_default: true,
        status: "active",
        primary_domain: "hope.example",
        footer_credit: true,
      },
    });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("set_site_identity", {
      p_tenant_id: TENANT,
      p_site_id: SITE,
      p_name: "Hope International",
      p_footer_credit: true,
    });
  });

  it("refuses unacceptable names and malformed payloads before calling RPC", async () => {
    staff.select(makeAuth("staff", true));
    const rpc = vi.fn();
    session.mockImplementation(rpc);

    const badName = await identityPOST(
      postIdentity({ siteId: SITE, name: "  Leading", footerCredit: false }),
    );

    expect(badName.status).toBe(400);
    await expect(badName.json()).resolves.toMatchObject({
      code: "INVALID_NAME",
    });

    for (const interiorBadName of [
      "North\u202ESite",
      "North\u2028Site",
      "North\u2029Site",
      "North\u200BSite",
    ]) {
      const interiorRefusal = await identityPOST(
        postIdentity({ siteId: SITE, name: interiorBadName }),
      );

      expect(interiorRefusal.status, interiorBadName).toBe(400);
      await expect(interiorRefusal.json()).resolves.toMatchObject({
        code: "INVALID_NAME",
      });
    }

    const badCredit = await identityPOST(
      postIdentity({ siteId: SITE, name: "Valid", footerCredit: "yes" }),
    );

    expect(badCredit.status).toBe(400);
    await expect(badCredit.json()).resolves.toMatchObject({
      code: "INVALID_REQUEST",
    });

    const extraField = await identityPOST(
      postIdentity({
        siteId: SITE,
        name: "Valid",
        footerCredit: false,
        tenantId: OTHER_TENANT,
      }),
    );

    expect(extraField.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("maps P0002 to 404, 42501 to 403, 23514 to 400, and rejects cross-tenant command output with 500", async () => {
    staff.select(makeAuth("staff", true));

    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: { code: "P0002" } })
      .mockResolvedValueOnce({ data: null, error: { code: "42501" } })
      .mockResolvedValueOnce({ data: null, error: { code: "23514" } })
      .mockResolvedValueOnce({
        data: {
          id: SITE,
          tenant_id: OTHER_TENANT,
          name: "Tampered",
          is_default: false,
          status: "active",
          primary_domain: null,
          footer_credit: false,
        },
        error: null,
      });

    session.mockImplementation(rpc);

    const notFound = await identityPOST(
      postIdentity({ siteId: SITE, name: "Alpha", footerCredit: false }),
    );

    expect(notFound.status).toBe(404);
    await expect(notFound.json()).resolves.toMatchObject({
      code: "SITE_NOT_FOUND",
    });

    const forbidden = await identityPOST(
      postIdentity({ siteId: SITE, name: "Alpha", footerCredit: false }),
    );

    expect(forbidden.status).toBe(403);
    await expect(forbidden.json()).resolves.toMatchObject({
      code: "NOT_PERMITTED",
    });

    const invalid = await identityPOST(
      postIdentity({ siteId: SITE, name: "Alpha", footerCredit: false }),
    );

    expect(invalid.status).toBe(400);
    await expect(invalid.json()).resolves.toMatchObject({
      code: "INVALID_NAME",
    });

    const tampered = await identityPOST(
      postIdentity({ siteId: SITE, name: "Alpha", footerCredit: false }),
    );

    expect(tampered.status).toBe(500);
    await expect(tampered.json()).resolves.toMatchObject({
      code: "SITES_UNAVAILABLE",
    });
  });

  it("refuses callers without sites.manage before touching RPC", async () => {
    const rpc = vi.fn();
    session.mockImplementation(rpc);

    for (const caller of [
      makeAuth("staff", false),
      makeAuth("donor", false),
      makeAuth("missionary", false),
    ]) {
      staff.select(caller);

      const res = await identityPOST(
        postIdentity({ siteId: SITE, name: "Alpha", footerCredit: false }),
      );

      expect(res.status).toBe(403);
    }

    expect(rpc).not.toHaveBeenCalled();
  });

  it("accepts partial name-only and footerCredit-only patches and rejects an empty patch (N7)", async () => {
    staff.select(makeAuth("staff", true));

    const rpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: {
          id: SITE,
          tenant_id: TENANT,
          name: "Renamed Only",
          is_default: true,
          status: "active",
          primary_domain: null,
          footer_credit: true,
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: {
          id: SITE,
          tenant_id: TENANT,
          name: "Concurrent Name",
          is_default: true,
          status: "active",
          primary_domain: null,
          footer_credit: false,
        },
        error: null,
      });

    session.mockImplementation(rpc);

    const nameOnly = await identityPOST(
      postIdentity({ siteId: SITE, name: "Renamed Only" }),
    );

    expect(nameOnly.status).toBe(200);
    expect(rpc).toHaveBeenNthCalledWith(1, "set_site_identity", {
      p_tenant_id: TENANT,
      p_site_id: SITE,
      p_name: "Renamed Only",
      p_footer_credit: null,
    });

    const creditOnly = await identityPOST(
      postIdentity({ siteId: SITE, footerCredit: false }),
    );

    expect(creditOnly.status).toBe(200);
    expect(rpc).toHaveBeenNthCalledWith(2, "set_site_identity", {
      p_tenant_id: TENANT,
      p_site_id: SITE,
      p_name: null,
      p_footer_credit: false,
    });

    const emptyPatch = await identityPOST(postIdentity({ siteId: SITE }));
    expect(emptyPatch.status).toBe(400);
    await expect(emptyPatch.json()).resolves.toMatchObject({
      code: "INVALID_REQUEST",
    });
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("thin Next.js route re-exports POST from @asym/api/admin/sites/identity", async () => {
    const route =
      await import("../../../../../apps/admin/app/api/admin/sites/identity/route");

    expect(route.POST).toBe(identityPOST);
  });
});
