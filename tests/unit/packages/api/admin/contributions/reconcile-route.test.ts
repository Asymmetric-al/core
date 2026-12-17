import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "../../../../../../packages/api/src/admin/contributions/reconcile";

const { rpc, gate } = vi.hoisted(() => ({
  rpc: vi.fn(),
  gate: [] as unknown[],
}));

vi.mock("../../../../../../packages/api/src/shared/with-operation", () => ({
  withOperation(
    handler: (context: {
      request: Request;
      requestId: string;
      sessionClient: { rpc: typeof rpc };
    }) => Promise<Response>,
    options: unknown,
  ) {
    gate.push(options);

    return (request: Request) =>
      handler({ request, requestId: "review", sessionClient: { rpc } });
  },
}));

function run(query = "") {
  return POST(
    new NextRequest(
      `http://localhost/api/admin/contributions/reconcile${query}`,
      { method: "POST" },
    ),
  );
}

describe("staff reconciliation POST", () => {
  beforeEach(() => {
    rpc.mockReset();
  });

  it("requires gift management and passes only the continuation cursor to the session RPC", async () => {
    expect(gate).toEqual([{ capability: "admin.gifts.manage" }]);

    const page = {
      runId: "20000000-0000-4000-8000-000000000002",
      status: "succeeded",
      nextCursor: null,
      findings: [],
    };

    rpc.mockResolvedValue({ data: page, error: null });

    for (const cursor of [null, "10000000-0000-4000-8000-000000000001"]) {
      const response = await run(
        cursor ? `?after=${cursor}&tenantId=ignored` : "",
      );

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        reconciliation: page,
        requestId: "review",
      });
      expect(rpc).toHaveBeenLastCalledWith("run_local_giving_reconciliation", {
        p_after: cursor,
      });
    }
  });

  it.each([
    ["no run id", { status: "succeeded", nextCursor: null, findings: [] }],
    [
      "a null run id",
      { runId: null, status: "succeeded", nextCursor: null, findings: [] },
    ],
    [
      "a malformed run id",
      { runId: "run-1", status: "succeeded", nextCursor: null, findings: [] },
    ],
    ["no page", null],
  ])(
    "refuses a reconciliation answer with %s, because every run is recorded",
    async (_label, data) => {
      rpc.mockResolvedValue({ data, error: null });

      const response = await run();
      expect(response.status).toBe(500);
      const body: unknown = await response.json();
      expect(body).toMatchObject({ error: "Internal error" });
      expect(body).not.toHaveProperty("reconciliation");
    },
  );

  it("asks the caller to sign in again when the session expires before the database check", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: {
        code: "42501",
        hint: "SESSION_EXPIRED",
        message: "private database detail",
      },
    });

    const response = await run();
    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      code: "SESSION_EXPIRED",
      error: "Sign in again.",
    });
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it.each([
    ["22P02", 400, "Invalid reconciliation cursor."],
    ["P0002", 404, "Reconciliation cursor not found."],
    [
      "42501",
      403,
      "Giving reconciliation requires an authorized staff assignment.",
    ],
    [
      "22004",
      403,
      "Giving reconciliation requires an authorized staff assignment.",
    ],
    ["XX000", 500, "Internal error"],
  ])(
    "maps %s to %i without exposing database details",
    async (code, status, message) => {
      rpc.mockResolvedValue({
        data: null,
        error: {
          code,
          message: "private database detail",
          hint: code === "42501" ? null : "SESSION_EXPIRED",
        },
      });
      const response = await run("?after=bad");
      expect(response.status).toBe(status);
      const body: unknown = await response.json();
      expect(body).toMatchObject({ error: message });
      expect(JSON.stringify(body)).not.toMatch(
        /private database detail|SESSION_EXPIRED/,
      );
    },
  );
});
