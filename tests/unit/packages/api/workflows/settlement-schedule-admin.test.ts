import type { Json, JsonObject } from "@asym/database/types";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const ACCOUNT_ROW = "55555555-5555-4555-8555-555555555555";
const TICKET = "99999999-9999-4999-8999-999999999999";
const RPC = "/rest/v1/rpc/";

const ALLOWED = [
  "settlement_due_work",
  "start_settlement_read",
  "record_settlement_page",
  "record_settlement_failure",
];

const read = (stage: string) => ({
  stage,
  created_gte: null,
  created_lt: 1_700_000_000,
  starting_after: null,
});

const refused = Object.assign(new Error("offline"), { statusCode: 500 });

async function scheduleWith(enabled: string) {
  const requests: string[] = [];
  const later: (JsonObject | null)[] = [read("payouts"), null];

  const answers = new Map<string, () => Json>([
    [
      "settlement_due_work",
      () => [
        { id: ACCOUNT_ROW, tenant_id: ACCOUNT_ROW },
        { id: TICKET, tenant_id: ACCOUNT_ROW },
      ],
    ],
    [
      "start_settlement_read",
      () => ({
        outcome: "read",
        ticket: TICKET,
        account: "acct_offline",
        next: read("balance"),
      }),
    ],
    [
      "record_settlement_page",
      () => ({
        outcome: "kept",
        kept: 0,
        unread: null,
        next: later.shift() ?? null,
      }),
    ],
    ["record_settlement_failure", () => ({ outcome: "recorded" })],
  ]);

  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://schedule.example.test");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-workflow-fixture");
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_offline");
  vi.stubEnv("SETTLEMENT_EVIDENCE_ENABLED", enabled);
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const { origin, pathname } = new URL(
      input instanceof Request ? input.url : input,
    );

    requests.push(pathname);

    const answer = answers.get(pathname.slice(RPC.length));

    if (
      origin !== "https://schedule.example.test" ||
      !pathname.startsWith(RPC) ||
      !answer
    ) {
      throw new Error(`Unexpected request ${pathname}`);
    }

    return Response.json(answer());
  });

  const { Stripe } =
    await import("../../../../../packages/api/node_modules/stripe/esm/stripe.esm.node");

  const provider = vi
    .spyOn(Stripe.StripeResource.prototype, "_makeRequest")
    .mockResolvedValueOnce({ data: [], has_more: false })
    .mockResolvedValueOnce({ data: [], has_more: false })
    .mockRejectedValue(refused);

  const { getAdminClient } = await import("@asym/database/supabase/admin");
  const { client } = getAdminClient();
  assert.isNotNull(client);
  const from = vi.spyOn(client, "from");

  const { settlementScheduleHandler } =
    await import("../../../../../packages/api/src/workflows/functions/settlement-schedule");

  return { from, provider, requests, run: settlementScheduleHandler };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("the settlement schedule's admin client (W8-R46)", () => {
  it("calls the four settlement functions and nothing else, reads no table, and only reads at the provider", async () => {
    const { from, provider, requests, run } = await scheduleWith("true");
    await expect(run()).rejects.toThrow(
      /^settlement_evidence_failed read_failed$/,
    );
    expect([...new Set(requests)].toSorted()).toStrictEqual(
      ALLOWED.map((name) => `${RPC}${name}`).toSorted(),
    );
    expect(from).not.toHaveBeenCalled();
    expect(
      provider.mock.calls.map(([method]) => z.string().parse(method)),
    ).toStrictEqual(["GET", "GET", "GET"]);
  });

  it.each(["false", "", "TRUE", "1"])(
    "makes no request while the switch reads %j",
    async (enabled) => {
      const { provider, requests, run } = await scheduleWith(enabled);
      await expect(run()).resolves.toStrictEqual({ enabled: false });
      expect(requests).toStrictEqual([]);
      expect(provider).not.toHaveBeenCalled();
    },
  );
});
