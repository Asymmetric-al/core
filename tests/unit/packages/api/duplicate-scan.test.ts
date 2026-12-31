import { randomUUID } from "node:crypto";
import { afterEach, describe, it, expect, vi } from "vitest";
import { scan } from "../../../../packages/api/src/identity/dedupe";
import type { Step } from "../../../../packages/api/src/identity/dedupe";
import { NextRequest } from "next/server";
import {
  createDuplicateSearch,
  searchNow,
} from "../../../../packages/api/src/identity/dedupe/route";
import {
  duplicateScan,
  runDuplicateScan,
} from "../../../../packages/api/src/workflows/functions/duplicate-scan";
import { functions } from "../../../../packages/api/src/workflows/serve";
import { administrator } from "./admin/organization-funds-fixture";
import { staffRequests } from "./admin/staff-requests";

const batch = {
  filed: { high: 1, possible: 2, low: 3 },
  crowded: 4,
  more: false,
};

const result = (data: unknown) => ({ data, error: null });
const run: Step = async (_key, call) => await call();

describe("AL-513 duplicate scan", () => {
  it("does no work by default, including discovery and creating a worker client", async () => {
    const open = vi.fn();
    const step = vi.fn(run);
    await expect(runDuplicateScan(step, open)).resolves.toEqual({
      disabled: true,
    });
    expect(open).not.toHaveBeenCalled();
    expect(step).not.toHaveBeenCalled();
    const request = vi.fn();
    const answer = await searchNow(randomUUID(), request, vi.fn<() => void>());
    expect(answer.status).toBe(503);
    expect(request).not.toHaveBeenCalled();
  });

  it("runs one nightly function and a wake event without taking an organization from either", async () => {
    expect(functions).toContain(duplicateScan);
    expect(duplicateScan.opts).toMatchObject({
      triggers: [
        { cron: "23 3 * * *" },
        { event: "crm/duplicate-scan.requested" },
      ],
      concurrency: [{ limit: 1 }],
    });
    const a = randomUUID();
    const b = randomUUID();

    const due = vi
      .fn()
      .mockResolvedValue(result([{ scan_id: a }, { scan_id: b }]));

    const next = vi
      .fn()
      .mockResolvedValueOnce(result({ ...batch, more: true }))
      .mockResolvedValueOnce(result(batch))
      .mockResolvedValueOnce(result({ busy: true }));

    const step = vi.fn(run);
    await expect(
      runDuplicateScan(step, () => ({ due, next }), true),
    ).resolves.toEqual({
      failed: 0,
      finished: 1,
      busy: 1,
      remaining: 0,
      filed: 12,
      crowded: 4,
    });
    expect(next.mock.calls).toEqual([
      [a, 100],
      [a, 100],
      [b, 100],
    ]);
    expect(new Set(step.mock.calls.map(([key]) => key))).toHaveLength(4);
  });

  it("reports a failed scan only after visiting the next organization", async () => {
    const first = randomUUID();
    const second = randomUUID();
    const due = async () => result([{ scan_id: first }, { scan_id: second }]);

    const next = vi
      .fn()
      .mockRejectedValueOnce(new Error("private database detail"))
      .mockResolvedValueOnce(result(batch));

    await expect(
      runDuplicateScan(run, () => ({ due, next }), true),
    ).rejects.toThrow(new Error(`duplicate_scan_failed: ${first}`));
    expect(next.mock.calls).toEqual([
      [first, 100],
      [second, 100],
    ]);
  });

  it("leaves a stalled batch due and moves on even after earlier progress", async () => {
    const first = randomUUID();
    const second = randomUUID();
    const due = async () => result([{ scan_id: first }, { scan_id: second }]);

    const stalled = {
      filed: { high: 0, possible: 0, low: 0 },
      more: true,
      crowded: 4,
    };

    const next = vi
      .fn(async (id: string) => result(id === first ? stalled : batch))
      .mockResolvedValueOnce(result({ ...batch, more: true }));

    await expect(
      runDuplicateScan(run, () => ({ due, next }), true),
    ).resolves.toMatchObject({
      finished: 1,
      remaining: 1,
      failed: 0,
      filed: 12,
    });
    expect(next.mock.calls).toEqual([
      [first, 100],
      [first, 100],
      [second, 100],
    ]);
  });

  it("keeps unfinished and busy scans due without reporting a failure", async () => {
    const pending = randomUUID();
    const busy = randomUUID();
    const due = async () => result([{ scan_id: pending }, { scan_id: busy }]);

    const next = async (id: string) =>
      result(id === busy ? { busy: true } : { ...batch, more: true });

    await expect(
      runDuplicateScan(run, () => ({ due, next }), true),
    ).resolves.toMatchObject({ failed: 0, busy: 1, remaining: 1 });
  });

  it("keeps visiting other organizations when an anchor expires or a batch fails", async () => {
    const ids = [randomUUID(), randomUUID(), randomUUID()];
    const due = async () => result(ids.map((id) => ({ scan_id: id })));

    const next = vi
      .fn()
      .mockResolvedValueOnce({ data: null, error: { code: "42501" } })
      .mockResolvedValueOnce(result({ ...batch, more: true }))
      .mockRejectedValueOnce(new Error("unwanted"))
      .mockResolvedValueOnce(result(batch));

    await expect(
      runDuplicateScan(run, () => ({ due, next }), true),
    ).rejects.toThrow(new Error(`duplicate_scan_failed: ${ids[0]},${ids[1]}`));
    expect(next).toHaveBeenCalledTimes(4);
  });

  it("removes database details from discovery errors", async () => {
    const due = vi.fn().mockRejectedValue(new Error("unwanted"));
    const next = vi.fn();
    await expect(
      runDuplicateScan(run, () => ({ due, next }), true),
    ).rejects.toThrow("duplicate_scan_unavailable");
    expect(next).not.toHaveBeenCalled();
  });

  it("caps each organization at twenty separate batches", async () => {
    const next = vi.fn().mockResolvedValue(result({ ...batch, more: true }));
    const step = vi.fn(run);

    const answer = await scan({
      scanId: randomUUID(),
      next,
      step,
      position: 0,
    });

    expect(answer).toEqual({
      filed: { high: 20, possible: 40, low: 60 },
      more: true,
      crowded: 4,
    });
    expect(next).toHaveBeenCalledTimes(20);
    expect(step).toHaveBeenCalledTimes(20);
  });

  it.each([
    { staffRole: null, status: 403 },
    { staffRole: "development" as const, status: 401 },
  ])(
    "checks the CRM management right before requiring a session for $staffRole",
    async ({ staffRole, status }) => {
      const tenantId = randomUUID();

      const userId = randomUUID();

      const post = createDuplicateSearch({
        readAuth: async () => ({
          userId,
          assignment: {
            userId,
            assignmentId: randomUUID(),
            tenantId,
            membershipRole: "staff",
            staffRole,
            isTenantAdmin: false,
            revision: "1",
          },
          tenantId,
          profileId: randomUUID(),
          email: null,
          role: "admin",
          isAuthenticated: true,
          memberships: [
            {
              tenantId,
              role: "staff",
              staffRole,
              isActive: true,
              isTenantAdmin: false,
            },
          ],
        }),
      });

      const transport = vi.fn();
      vi.stubGlobal("fetch", transport);

      try {
        const response = await post(
          new NextRequest(
            "https://admin.example.test/api/admin/crm/duplicates/scan",
            { method: "POST" },
          ),
        );

        expect(response.status).toBe(status);
        expect(transport).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("does not wake the schedule for a finished search", async () => {
    const wake = vi.fn<() => void>();

    const response = await searchNow(
      randomUUID(),
      async () => result(batch),
      wake,
      true,
    );

    expect(response.status).toBe(200);
    expect(wake).not.toHaveBeenCalled();
  });

  it("searches the current organization, returning counts only and waking the schedule on overflow", async () => {
    const tenant = randomUUID();
    const next = vi.fn().mockResolvedValue(result({ ...batch, more: true }));
    const wake = vi.fn<() => void>();
    const response = await searchNow(tenant, next, wake, true);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ...batch, more: true });
    expect(next).toHaveBeenCalledWith(tenant, 25);
    expect(wake).toHaveBeenCalledOnce();
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it.each([
    result({ ...batch, name: "unwanted" }),
    result({ filed: { high: -1 } }),
    { data: null, error: { message: "unwanted", code: "XX000" } },
    {
      data: null,
      error: {
        message: "canceling statement due to statement timeout",
        code: "57014",
      },
    },
  ])(
    "throws on unsafe database answers instead of returning 503",
    async (answer) => {
      const wake = vi.fn<() => void>();

      await expect(
        searchNow(randomUUID(), async () => answer, wake, true),
      ).rejects.toThrow("duplicate_scan_unavailable");
      expect(wake).not.toHaveBeenCalled();
    },
  );
});

describe("AL-513 duplicate search route error reporting", () => {
  let rpcResponse: () => Response = () => Response.json(batch);

  const staff = staffRequests("duplicate-scan-route-token", async (url) => {
    if (url.pathname === "/rest/v1/rpc/scan_crm_duplicates_now") {
      return rpcResponse();
    }

    throw new Error(`Unexpected RPC path: ${url.pathname}`);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("returns 503 duplicate_scan_unavailable without reporting when the switch is off", async () => {
    vi.stubEnv("CRM_DUPLICATE_SCAN_ENABLED", "false");
    vi.resetModules();

    const [{ getAuthContext }, { createDuplicateSearch: makeSearchRoute }] =
      await Promise.all([
        import("@asym/auth/context"),
        import("../../../../packages/api/src/identity/dedupe/route"),
      ]);

    const captureError =
      vi.fn<typeof import("@asym/lib/monitoring/sentry").captureError>();

    staff.select(administrator);

    const post = makeSearchRoute({
      readAuth: getAuthContext,
      captureError,
    });

    const response = await post(
      new NextRequest(
        "https://admin.example.test/api/admin/crm/duplicates/scan",
        {
          method: "POST",
          headers: staff.headers(),
        },
      ),
    );

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({
      error: "duplicate_scan_unavailable",
    });
    expect(captureError).not.toHaveBeenCalled();
  });

  it("returns 500 Internal error and reports on database timeout (57014)", async () => {
    vi.stubEnv("CRM_DUPLICATE_SCAN_ENABLED", "true");
    vi.resetModules();

    const [{ getAuthContext }, { createDuplicateSearch: makeSearchRoute }] =
      await Promise.all([
        import("@asym/auth/context"),
        import("../../../../packages/api/src/identity/dedupe/route"),
      ]);

    rpcResponse = () =>
      Response.json(
        {
          code: "57014",
          message: "canceling statement due to statement timeout",
        },
        { status: 500 },
      );

    const captureError =
      vi.fn<typeof import("@asym/lib/monitoring/sentry").captureError>();

    staff.select(administrator);

    const post = makeSearchRoute({
      readAuth: getAuthContext,
      captureError,
    });

    const response = await post(
      new NextRequest(
        "https://admin.example.test/api/admin/crm/duplicates/scan",
        {
          method: "POST",
          headers: staff.headers(),
        },
      ),
    );

    expect(response.status).toBe(500);
    const body = await response.text();
    expect(body).not.toContain("57014");
    expect(body).not.toContain("statement timeout");
    expect(body).not.toContain("duplicate_scan_unavailable");
    expect(JSON.parse(body)).toMatchObject({ error: "Internal error" });
    expect(captureError).toHaveBeenCalledOnce();
  });
});
