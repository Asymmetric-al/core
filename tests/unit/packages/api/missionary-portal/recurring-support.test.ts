import { expectUnusedAdminClient } from "../../../../fixtures/expect-unused-admin-client";
import { NextRequest } from "next/server";
import { afterAll, aroundEach, describe, expect, it, vi } from "vitest";

import { recurringSupportGET } from "../../../../../packages/api/src/missionary-portal";

import { createAuditLogger } from "@asym/lib/audit/logger";
import { runWithOperationResources } from "../../../../../packages/api/src/shared/with-operation";
import { offlineFetch } from "../../../../../packages/api/tests/unit/offline-supabase";
import {
  callerHeaders,
  callerFetch,
} from "../admin/organization-funds-fixture";
import type { Caller, rpcFetch } from "../admin/organization-funds-fixture";
import { z } from "zod";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const DONOR = "00000000-0000-4000-8000-0000000000d1";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "unused-admin-client-fixture");
});

afterAll(expectUnusedAdminClient);

const getAdminClient = vi.fn(() => {
  throw new Error("monthly support used the service key");
});

aroundEach(async (run) => {
  await runWithOperationResources({ createAuditLogger, getAdminClient }, run);
});

function caller(role: "missionary" | "staff") {
  const identity: Caller = {
    userId: "00000000-0000-4000-9000-000000000001",
    profileId: "00000000-0000-4000-9000-000000000001",
    tenantId: TENANT,
    assignmentId: "00000000-0000-4000-9000-0000000000a1",
    revision: "1",
    role,
    email: "worker@example.org",
    staffRole: role === "staff" ? "finance" : null,
    isTenantAdmin: false,
  };

  const rpc = vi.fn<Parameters<typeof rpcFetch>[1]>();

  const session = callerFetch(
    identity,
    async (url, request) => {
      if (
        request.method !== "POST" ||
        !url.pathname.startsWith("/rest/v1/rpc/")
      ) {
        throw new Error(`Unexpected monthly request ${url.pathname}`);
      }

      const args = z.record(z.string(), z.json()).parse(await request.json());

      const { data, error } = await rpc(
        url.pathname.slice("/rest/v1/rpc/".length),
        args,
      );

      return Response.json(error ?? data, {
        status: error === null ? 200 : 400,
      });
    },
    "caller-token",
  );

  offlineFetch((_url, request) => session(request));
  const authorization = callerHeaders(identity, "caller-token");

  function get(query = "") {
    return new NextRequest(
      `http://localhost/api/missionary/recurring${query}`,
      {
        headers: authorization,
      },
    );
  }

  return { rpc, get };
}

const LINES = [
  {
    donor_id: DONOR,
    amount_cents: 2500,
    currency: "usd",
    status: "past_due",
    next_date: "2027-03-31",
    invoice_status: "payment_failed",
  },
  {
    donor_id: null,
    amount_cents: 1000,
    currency: "usd",
    status: "active",
    next_date: "2027-03-15",
    invoice_status: "paid",
  },
  {
    donor_id: DONOR,
    amount_cents: 1500,
    currency: "usd",
    status: "active",
    next_date: null,
    invoice_status: null,
    uncollected: true,
  },
];

describe("a missionary's monthly support", () => {
  it("reads every support line on the caller's session, masked lines included", async () => {
    const { get, rpc } = caller("missionary");
    rpc.mockResolvedValue({ data: LINES, error: null });

    const response = await recurringSupportGET(get());

    expect(response.status).toBe(200);
    expect(getAdminClient).not.toHaveBeenCalled();
    expect(response.headers.get("cache-control")).toContain("no-store");
    await expect(response.json()).resolves.toEqual({
      support: LINES,
      truncated: false,
    });
    expect(rpc).toHaveBeenCalledWith("missionary_supporter_recurring", {
      p_tenant: TENANT,
      p_donor_ids: null,
      p_limit: 101,
    });
  });

  it("reads one partner's support when the page names the partner", async () => {
    const { get, rpc } = caller("missionary");
    rpc.mockResolvedValue({ data: [LINES[0]], error: null });

    const response = await recurringSupportGET(get(`?donorId=${DONOR}`));

    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("missionary_supporter_recurring", {
      p_tenant: TENANT,
      p_donor_ids: [DONOR],
      p_limit: 101,
    });
  });

  it.each([
    { lines: 100, shown: 100, truncated: false },
    { lines: 101, shown: 100, truncated: true },
  ])(
    "shows one partner's newest 100 lines and says so past them ($lines lines)",
    async ({ lines, shown, truncated }) => {
      const { get, rpc } = caller("missionary");

      const rows = Array.from({ length: lines }, (_, index) => ({
        ...LINES[0],
        amount_cents: index + 1,
      }));

      rpc.mockResolvedValue({ data: rows, error: null });

      const response = await recurringSupportGET(get(`?donorId=${DONOR}`));

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        support: rows.slice(0, shown),
        truncated,
      });
    },
  );

  it("refuses a malformed partner id before any read", async () => {
    const { get, rpc } = caller("missionary");

    const response = await recurringSupportGET(get("?donorId=nope"));

    expect(response.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses staff, who read monthly gifts in Mission Control", async () => {
    const { get, rpc } = caller("staff");

    const response = await recurringSupportGET(get());

    expect(response.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("tells a worker with no worker record why the read is refused", async () => {
    const { get, rpc } = caller("missionary");
    rpc.mockResolvedValue({
      data: null,
      error: {
        code: "42501",
        message: "tenant_guard: the caller has no ministry in this tenant",
        hint: "worker_record_not_set_up",
      },
    });

    const response = await recurringSupportGET(get());

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      code: "WORKER_RECORD_NOT_SET_UP",
    });
  });
});
