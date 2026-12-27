import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { expect, test, vi } from "vitest";
import { z } from "zod";

import { offlineFetch } from "../../../../../packages/api/tests/unit/offline-supabase";
import * as routes from "../../../../../packages/api/src/donor-portal";

const tenantId = randomUUID();
const groupId = randomUUID();
const key = randomUUID();

type Standing = "suspended" | "active";

function signIn(role: "donor" | "staff", standing: Standing) {
  const caller = {
    userId: randomUUID(),
    profileId: randomUUID(),
    assignmentId: randomUUID(),
  };

  const row = {
    id: caller.assignmentId,
    user_id: caller.userId,
    tenant_id: tenantId,
    role,
    staff_role: role === "staff" ? "finance" : null,
    is_tenant_admin: false,
    updated_at: "2026-12-22T09:00:00.000000+00:00",
  };

  const lists = new Map([
    ["current_user_assignments", standing === "active" ? [row] : []],
    [
      "current_user_suspended_donor_assignments",
      standing === "suspended" && role === "donor" ? [row] : [],
    ],
  ]);

  const rpc = vi.fn<
    (name: string, args: unknown) => Promise<{ data: unknown; error: unknown }>
  >(async () => ({ data: [], error: null }));

  const requests = offlineFetch(async (url, outgoing) => {
    if (outgoing.headers.get("authorization") !== "Bearer fixture") {
      throw new Error("Expected the caller token");
    }

    if (url.pathname === "/auth/v1/user") {
      return Response.json({ id: caller.userId, email: null });
    }

    if (url.pathname === "/rest/v1/profiles") {
      return Response.json({ id: caller.profileId });
    }

    const name = url.pathname.slice("/rest/v1/rpc/".length);
    const list = lists.get(name);

    if (list) {
      return Response.json(list);
    }

    if (
      outgoing.headers.get("x-asym-tenant") !== tenantId ||
      outgoing.headers.get("x-asym-assignment") !== caller.assignmentId
    ) {
      throw new Error("Missing caller scope");
    }

    const { data, error } = await rpc(
      name,
      z.record(z.string(), z.json()).parse(await outgoing.json()),
    );

    return Response.json(error ?? data, { status: error === null ? 200 : 400 });
  });

  function request(path: string, body?: Record<string, string | number>) {
    return new NextRequest(`http://localhost/api/donor${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        authorization: "Bearer fixture",
        "x-asym-role-class": role,
        "content-type": "application/json",
        "sec-fetch-site": "same-origin",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  }

  const commands = () =>
    requests
      .map((sent) => new URL(sent.url).pathname)
      .filter(
        (path) =>
          path.startsWith("/rest/v1/rpc/") &&
          !path.endsWith("/current_user_assignments") &&
          !path.endsWith("/current_user_suspended_donor_assignments"),
      );

  return { rpc, request, commands };
}

const params = { params: Promise.resolve({ groupId }) };

function liveGift(status: string) {
  return {
    group_id: randomUUID(),
    status,
    can_edit: false,
    revision: 1,
    ctrl_state: "managed",
    amount_cents: 2500,
    currency: "usd",
    lines: [],
    giving_tz: "UTC",
    anchor_date: "2026-11-30",
    next_date: "2026-12-30",
    invoice_status: "paid",
    cover_fees: false,
    pm_brand: null,
    pm_last4: null,
    pm_exp_month: null,
    pm_exp_year: null,
    can_request_stop: status === "active",
  };
}

test("lists the suspended organization's donor's live monthly gifts through the one read", async () => {
  const { request, rpc } = signIn("donor", "suspended");
  const gifts = [liveGift("active"), liveGift("stop_pending")];
  rpc.mockResolvedValueOnce({ data: gifts, error: null });

  const response = await routes.getSuspendedDonorRecurring(
    request("/suspended/recurring"),
  );

  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual({
    commitments: gifts,
    nextCursor: null,
  });
  expect(rpc).toHaveBeenCalledExactlyOnceWith(
    "donor_live_recurring_commitments",
    { p_tenant: tenantId, p_limit: 51 },
  );
});

test("records the suspended organization's donor's own stop through cancel_recurring", async () => {
  const { request, rpc } = signIn("donor", "suspended");
  rpc.mockResolvedValueOnce({
    data: {
      group_id: groupId,
      op_id: randomUUID(),
      outcome: "queued",
      status: "stop_pending",
      revision: 3,
    },
    error: null,
  });

  const response = await routes.cancelSuspendedDonorRecurring(
    request(`/suspended/recurring/${groupId}/cancel`, { revision: 2, key }),
    params,
  );

  expect(response.status).toBe(202);
  await expect(response.json()).resolves.toEqual({
    status: "stop_pending",
    revision: 3,
  });
  expect(rpc).toHaveBeenCalledExactlyOnceWith("cancel_recurring", {
    p_tenant: tenantId,
    p_group: groupId,
    p_rev: 2,
    p_key: key,
  });
});

test("answers a refused stop (another donor's gift) as not found", async () => {
  const { request, rpc } = signIn("donor", "suspended");
  rpc.mockResolvedValueOnce({
    data: null,
    error: { code: "P0002", message: "Unknown gift" },
  });

  const response = await routes.cancelSuspendedDonorRecurring(
    request(`/suspended/recurring/${groupId}/cancel`, { revision: 2, key }),
    params,
  );

  expect(response.status).toBe(404);
});

test.each([
  ["list", routes.getDonorRecurring, "/recurring", undefined],
  [
    "amount",
    routes.changeRecurringAmount,
    `/recurring/${groupId}/amount`,
    { revision: 2, key, lineId: randomUUID(), cents: 800, fee: 0 },
  ],
  [
    "cancel",
    routes.cancelRecurring,
    `/recurring/${groupId}/cancel`,
    { revision: 2, key },
  ],
  [
    "skip",
    routes.skipRecurringGift,
    `/recurring/${groupId}/skip`,
    { revision: 2, key, date: "2027-02-10" },
  ],
  [
    "setup",
    routes.setupRecurringCard,
    `/recurring/${groupId}/payment-method/setup`,
    { revision: 2 },
  ],
] as const)(
  "refuses the suspended organization's donor on the ordinary %s route before any command",
  async (_name, handler, path, body) => {
    const { request, commands } = signIn("donor", "suspended");

    const response = await handler(request(path, body), params);

    expect(response.status).toBe(401);
    expect(commands()).toEqual([]);
  },
);

test.each([
  ["an active organization's donor", "donor", "active"],
  ["an active organization's staff member", "staff", "active"],
  ["a suspended organization's staff member", "staff", "suspended"],
] as const)(
  "refuses %s on the suspended routes before any command",
  async (_who, role, standing) => {
    const { request, commands } = signIn(role, standing);

    const list = await routes.getSuspendedDonorRecurring(
      request("/suspended/recurring"),
    );

    const cancel = await routes.cancelSuspendedDonorRecurring(
      request(`/suspended/recurring/${groupId}/cancel`, { revision: 2, key }),
      params,
    );

    expect([list.status, cancel.status]).toEqual([401, 401]);
    expect(commands()).toEqual([]);
  },
);
