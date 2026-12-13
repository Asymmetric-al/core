import { NextRequest } from "next/server";
import { describe, it, expect, vi } from "vitest";

const { rpc, gates } = vi.hoisted(() => ({
  rpc: vi.fn(),
  gates: [] as string[],
}));

vi.mock("../../../../../../packages/api/src/shared/with-operation", () => ({
  withOperation(
    handler: (c: {
      request: Request;
      requestId: string;
      sessionClient: { rpc: typeof rpc };
    }) => Promise<Response>,
    options: { capability: string },
  ) {
    gates.push(options.capability);

    return (request: Request) =>
      handler({ request, requestId: "parked", sessionClient: { rpc } });
  },
}));

import {
  parkedGET,
  parkedPOST,
} from "../../../../../../packages/api/src/admin/contribution-operations/parked";

const endpoint = "http://localhost/api/admin/contribution-operations/parked";

describe("parked provider command routes", () => {
  it("uses only the selected staff client and forwards a precise keyset", async () => {
    rpc.mockResolvedValue({ data: { items: [], next: null }, error: null });
    const id = "00000000-0000-4000-8000-000000000001";
    const time = "2027-01-01T00:00:00.123456Z";

    const resp = await parkedGET(
      new NextRequest(
        `${endpoint}?${new URLSearchParams({ before: time, id, limit: "12" })}`,
      ),
    );

    expect(resp.status).toBe(200);
    expect(gates).toEqual([
      "contributions.use_provider_actions",
      "contributions.use_provider_actions",
    ]);
    expect(rpc).toHaveBeenCalledWith("parked_provider_work", {
      p_before: time,
      p_id: id,
      p_limit: 12,
    });
    expect(resp.headers.get("cache-control")).toContain("no-store");
  });

  it("returns the public session refusal and never includes the database message", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: {
        code: "42501",
        hint: "SESSION_EXPIRED",
        message: "private processor details",
      },
    });

    const res = await parkedPOST(
      new NextRequest(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind: "operation",
          id: "00000000-0000-4000-8000-000000000001",
          generation: 1,
          action: "retry",
          reason: "Reviewed request",
          confirmed: true,
        }),
      }),
    );

    expect(res.status).toBe(401);
    await expect(res.json()).resolves.toEqual({
      code: "SESSION_EXPIRED",
      error: "Sign in again.",
    });
  });

  it("rejects an unpaired cursor and caller-supplied tenant before the database call", async () => {
    rpc.mockClear();

    const res = await parkedGET(
      new NextRequest(`${endpoint}?before=2027-01-01T00:00:00Z`),
    );

    expect(res.status).toBe(400);

    const body = {
      kind: "operation",
      id: "00000000-0000-4000-8000-000000000001",
      generation: 1,
      action: "retry",
      reason: "Reviewed",
      confirmed: true,
      tenantId: "other",
    };

    expect(
      (
        await parkedPOST(
          new NextRequest(endpoint, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          }),
        )
      ).status,
    ).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });
});
