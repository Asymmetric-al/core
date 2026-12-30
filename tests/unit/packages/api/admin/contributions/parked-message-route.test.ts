import type { JsonObject } from "@asym/database/types";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { parkedPOST } from "../../../../../../packages/api/src/admin/contribution-operations/parked";
import { stubCommands } from "../contribution-route-fixture";
import { administrator, callerHeaders } from "../organization-funds-fixture";

const rpc = vi.fn<Parameters<typeof stubCommands>[2]>();

beforeEach(() => {
  rpc.mockReset();
  stubCommands(administrator, ["resolve_parked_provider_work"], rpc);
});

const seen = "a".repeat(64);

const body = {
  kind: "event",
  id: "00000000-0000-4000-8000-000000000001",
  generation: 2,
  action: "abandon",
  reason: "Checked with the provider",
  confirmed: true,
  message: { seen, as: "outside_core" },
};

const post = (value: JsonObject) =>
  parkedPOST(
    new NextRequest(
      "http://localhost/api/admin/contribution-operations/parked",
      {
        method: "POST",
        headers: {
          ...callerHeaders(administrator),
          "Content-Type": "application/json",
        },
        body: JSON.stringify(value),
      },
    ),
  );

describe("a decision about a stopped refund or dispute message", () => {
  it.each([
    ["abandon", { seen, as: "outside_core" }],
    ["abandon", { seen, as: "refunds_fit" }],
    ["retry", { seen }],
    ["retry", { seen, identify: true }],
  ])("passes %s with what the person saw", async (action, message) => {
    rpc.mockResolvedValue({ data: { outcome: "retried" }, error: null });
    const answer = await post({ ...body, action, message });

    expect(answer.status).toBe(200);
    expect(rpc).toHaveBeenCalledExactlyOnceWith(
      "resolve_parked_provider_work",
      {
        p_kind: "event",
        p_id: body.id,
        p_generation: 2,
        p_action: action,
        p_reason: body.reason,
        p_confirmed: true,
        p_event: null,
        p_lines: message,
      },
    );
  });

  it.each([
    { ...body, kind: "event_case" },
    { ...body, confirmed: false },
    { ...body, message: { seen } },
    { ...body, message: { seen, as: "forgiven" } },
    { ...body, message: { seen: "short", as: "outside_core" } },
    { ...body, message: { seen, as: "outside_core", force: true } },
    { ...body, action: "retry" },
    { ...body, action: "adopt", message: { seen } },
    { ...body, message: { seen, as: "outside_core", identify: true } },
    { ...body, eventId: body.id },
    { ...body, action: "retry", message: { seen, identify: false } },
  ])("refuses a malformed choice before the database", async (value) => {
    expect((await post(value)).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it.each([
    ["PARKED_ALREADY_DECIDED", "Someone already decided on this message."],
    [
      "PARKED_MESSAGE_HOLDS_MONEY",
      "This message may name money that Core doesn't hold, so it can't be settled. Correct the gift or record the payment, then try again.",
    ],
    [
      "PARKED_REFUND_NOT_SHOWN",
      "The gift doesn't show this refund. Review its latest details.",
    ],
    [
      "PARKED_WAITS_FOR_PAYMENT",
      "Giving waits for the payment and takes this message up by itself once the payment is recorded.",
    ],
  ])("answers %s in plain words", async (hint, error) => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "55000", hint, message: "private details" },
    });
    const answer = await post(body);

    expect(answer.status).toBe(409);
    await expect(answer.json()).resolves.toMatchObject({ code: hint, error });
  });

  it("asks a person to look again when Giving worked on the same gift at that moment", async () => {
    rpc.mockResolvedValue({
      data: null,
      error: { code: "40P01", message: "deadlock detected" },
    });

    expect((await post(body)).status).toBe(409);
  });
});
