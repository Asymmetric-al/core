import { afterEach, describe, expect, it, vi } from "vitest";

import {
  STAFF_SUBROLE_OPTIONS,
  loadStaffAccounts,
  memberRowKey,
  readRouteRefusal,
  routeErrorText,
  staffRoleLabel,
} from "../../../../../apps/admin/app/(app)/settings/teams/staff-directory";

describe("staff-directory", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("labels staff accounts by their sub-role, administrators as Administrator, and missionaries as Missionary", () => {
    expect(
      staffRoleLabel({
        id: "staff-1",
        membership_id: "m-1",
        role: "staff",
        staff_role: "development",
      }),
    ).toBe("Fundraising");
    expect(
      staffRoleLabel({
        id: "staff-2",
        membership_id: "m-2",
        role: "staff",
        staff_role: "mobilizer",
      }),
    ).toBe("Mobilizers");
    expect(
      staffRoleLabel({
        id: "staff-3",
        membership_id: "m-3",
        role: "staff",
        staff_role: "hr",
      }),
    ).toBe("HR");
    expect(
      staffRoleLabel({
        id: "admin-1",
        membership_id: "m-4",
        role: "admin",
        staff_role: "finance",
        is_tenant_admin: true,
      }),
    ).toBe("Administrator");
    expect(
      staffRoleLabel({
        id: "miss-1",
        membership_id: "m-5",
        role: "missionary",
        staff_role: null,
      }),
    ).toBe("Missionary");
  });

  it("exposes all five staff sub-role options", () => {
    expect(STAFF_SUBROLE_OPTIONS.map((option) => option.value).sort()).toEqual([
      "development",
      "finance",
      "hr",
      "member_care",
      "mobilizer",
    ]);
  });

  it("keys rows by membership_id so one person with two memberships is never collapsed", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        users: [
          {
            id: "person-1",
            user_id: "person-1",
            membership_id: "mem-staff",
            tenant_id: "tenant-1",
            display_name: "Alex Dual",
            email: "alex@example.org",
            role: "staff",
            staff_role: "finance",
            is_tenant_admin: false,
            updated_at: "2026-11-23T09:00:00.000Z",
          },
          {
            id: "person-1",
            user_id: "person-1",
            membership_id: "mem-missionary",
            tenant_id: "tenant-1",
            display_name: "Alex Dual",
            email: "alex@example.org",
            role: "missionary",
            staff_role: null,
            is_tenant_admin: false,
            updated_at: "2026-11-23T09:00:01.000Z",
          },
          {
            id: "donor-1",
            user_id: "donor-1",
            membership_id: "mem-donor",
            tenant_id: "tenant-1",
            display_name: "Dana Donor",
            email: "dana@example.org",
            role: "donor",
            staff_role: null,
            is_tenant_admin: false,
            updated_at: "2026-11-23T09:00:02.000Z",
          },
        ],
      }),
    });

    vi.stubGlobal("fetch", fetchMock);

    const rows = await loadStaffAccounts(new AbortController().signal);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(rows.map(memberRowKey)).toEqual(["mem-staff", "mem-missionary"]);
    expect(rows.map(staffRoleLabel)).toEqual(["Finance", "Missionary"]);
  });

  it("refuses a members answer of the wrong shape as a failed load, never an empty list (review of pull request 2993, the same class)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ users: [{ id: 7, role: "staff" }] }),
      }),
    );
    await expect(
      loadStaffAccounts(new AbortController().signal),
    ).rejects.toThrow("Could not load members.");
  });

  it("restarts a cancelled read and checks for another page after 100 rows even when one membership repeats", async () => {
    const users = Array.from({ length: 99 }, (_, index) => ({
      id: `user-${index}`,
      user_id: `user-${index}`,
      membership_id: `membership-${index}`,
      tenant_id: "tenant-1",
      display_name: "Alex",
      email: null,
      role: "staff",
      staff_role: "finance",
      is_tenant_admin: false,
      updated_at: "2026-11-23T09:00:00.000Z",
    }));

    const fullPage = { users: [...users, users[0]] };
    const controller = new AbortController();

    const fetchMock = vi
      .fn<(url: string, init?: RequestInit) => Promise<Response>>()
      .mockResolvedValueOnce(Response.json(fullPage))
      .mockImplementationOnce(async (_input, init) => {
        controller.abort();
        init?.signal?.throwIfAborted();

        return Response.json({ users: [] });
      })
      .mockResolvedValueOnce(Response.json(fullPage))
      .mockResolvedValueOnce(Response.json({ users: [] }));

    vi.stubGlobal("fetch", fetchMock);
    await expect(loadStaffAccounts(controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    await expect(
      loadStaffAccounts(new AbortController().signal),
    ).resolves.toEqual(users);

    const offsets = fetchMock.mock.calls.map(([url]) =>
      new URL(url, "https://admin.example.test").searchParams.get("offset"),
    );

    expect(offsets).toEqual(["0", "100", "0", "100"]);
  });
});

describe("the members routes' refusal envelope is read through one schema (CodeRabbit on pull request 3015, discussion r4812343470)", () => {
  it("reads a text error and a text code", () => {
    expect(
      readRouteRefusal({
        error: "Membership changed since you opened it.",
        code: "CONCURRENT_MODIFICATION",
        requestId: "request-1",
      }),
    ).toEqual({
      error: "Membership changed since you opened it.",
      code: "CONCURRENT_MODIFICATION",
    });
  });

  it("keeps a text code when the error is not text, and a text error when the code is not text", () => {
    expect(
      readRouteRefusal({
        error: { message: "not text" },
        code: "CONCURRENT_MODIFICATION",
      }),
    ).toEqual({ error: null, code: "CONCURRENT_MODIFICATION" });
    expect(readRouteRefusal({ error: "Role not changed.", code: 409 })).toEqual(
      { error: "Role not changed.", code: null },
    );
  });

  it("gives no error for a blank one, so the caller's fixed words show instead of an empty alert", () => {
    expect(readRouteRefusal({ error: "   " }).error).toBeNull();
    expect(routeErrorText({ error: "   " })).toBeNull();
  });

  it.each([null, undefined, "Forbidden", 403, ["error"], {}])(
    "reads nothing from %j, never throws",
    (payload) => {
      expect(readRouteRefusal(payload)).toEqual({ error: null, code: null });
      expect(routeErrorText(payload)).toBeNull();
    },
  );

  it("routeErrorText is the envelope's error", () => {
    expect(routeErrorText({ error: "Invitation already used." })).toBe(
      "Invitation already used.",
    );
    expect(routeErrorText({ error: { message: "not text" } })).toBeNull();
  });
});
