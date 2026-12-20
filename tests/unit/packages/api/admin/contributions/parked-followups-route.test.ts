import {
  administrator,
  callerHeaders,
  rpcFetch,
} from "../organization-funds-fixture";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";
import {
  parkedGET,
  parkedPOST,
} from "../../../../../../packages/api/src/admin/contribution-operations/parked";

const refusalAnswer = z.looseObject({
  code: z.string().optional(),
  error: z.string().optional(),
});

const rpc =
  vi.fn<
    (
      name: string,
      args: import("@asym/database/types").JsonObject,
    ) => Promise<{ data: unknown; error: unknown }>
  >();

beforeEach(() => {
  vi.stubGlobal("fetch", rpcFetch(administrator, rpc));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const endpoint = "http://localhost/api/admin/contribution-operations/parked";

const id = "00000000-0000-4000-8000-000000000001";
const event = "00000000-0000-4000-8000-000000000002";

test("passes the decision and bounded directory candidates through the staff session", async () => {
  rpc.mockResolvedValueOnce({ data: [id], error: null });

  const res = await parkedGET(
    new NextRequest(
      `${endpoint}?${new URLSearchParams({
        kind: "operation",
        id,
        event,
        generation: "1",
        target: "fund",
        candidates: id,
      })}`,
      { headers: callerHeaders(administrator) },
    ),
  );

  await expect(res.json()).resolves.toEqual([id]);
  expect(rpc).toHaveBeenLastCalledWith("parked_allocation_destinations", {
    p_kind: "operation",
    p_id: id,
    p_generation: 1,
    p_event: event,
    p_target: "fund",
    p_candidates: [id],
  });
});

test.each([
  ["PARKED_GENERATION_CHANGED", "Item changed"],
  ["PARKED_GENERATION_CHANGED", "Item already decided"],
  ["PARKED_BINDING_INACTIVE", "blocked binding"],
  ["unrelated", "private database detail"],
])(
  "only identifies actual stale decisions on the wire (%s, %s)",
  async (hint, message) => {
    rpc.mockResolvedValueOnce({
      data: null,
      error: { code: "55000", hint, message },
    });

    const res = await parkedPOST(
      new NextRequest(endpoint, {
        method: "POST",
        headers: {
          ...callerHeaders(administrator),
          "content-type": "application/json",
        },
        body: JSON.stringify({
          kind: "operation",
          id,
          generation: 1,
          action: "retry",
          reason: "Reviewed evidence",
          confirmed: true,
        }),
      }),
    );

    expect(res.status).toBe(409);
    const answer = refusalAnswer.parse(await res.json());
    expect(answer.code).toBe(
      hint === "PARKED_GENERATION_CHANGED" ? hint : undefined,
    );

    const messages = new Map([
      [
        "PARKED_BINDING_INACTIVE",
        "The original payment account cannot retry this operation in its current state.",
      ],
      [
        "PARKED_GENERATION_CHANGED",
        "This payment changed. Review its latest details.",
      ],
      [
        "unrelated",
        "The item changed or the evidence does not support this decision. Refresh and review it.",
      ],
    ]);

    expect(answer.error).toBe(messages.get(hint));

    expect(JSON.stringify(answer)).not.toContain(message);
  },
);
