import type { JsonObject } from "@asym/database/types";
import { createCheckedFetch } from "../checked-fetch";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const ACCOUNT_ROW = "55555555-5555-4555-8555-555555555555";

const { checkedFetch, transportFailures } = createCheckedFetch();

const adminClient = {
  rpc: vi.fn<(name: string, args: JsonObject) => void>(),
  from: vi.fn<(table: string) => void>(),
};

async function databaseRequests(
  compare?: (signal: AbortSignal | null | undefined) => void,
  monthlyDue: JsonObject[] = [],
  gifts: string[] = [],
  accounts: Readonly<Record<string, JsonObject>> = {},
) {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://schedule.example.test");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-workflow-fixture");
  vi.stubGlobal(
    "fetch",
    checkedFetch(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input);

      if (
        url.origin !== "https://schedule.example.test" ||
        !url.pathname.startsWith("/rest/v1/rpc/") ||
        init?.method !== "POST"
      ) {
        adminClient.from(url.pathname);
        throw new Error("The money schedule reads no table");
      }

      if (
        new Headers(init.headers).get("apikey") !== "offline-workflow-fixture"
      ) {
        throw new Error("Expected the workflow admin client");
      }

      const name = url.pathname.slice(13);

      const args = z
        .record(z.string(), z.json())
        .parse(await new Response(init.body).json());

      adminClient.rpc(name, args);

      if (compare && name === "compare_provider_payments") {
        compare(init.signal);

        return Response.json({ ok: true }, { statusText: "OK" });
      }

      if (!compare && name === "due_field_account_gifts") {
        return Response.json(gifts.map((gift_id) => ({ gift_id })));
      }

      if (!compare && name === "settle_due_field_account_gift") {
        return args.p_gift_id === gifts[0]
          ? Response.json({ message: "unavailable" }, { status: 400 })
          : Response.json({ outcome: "settled" });
      }

      if (!compare && name === "due_field_account_integrity_checks") {
        return Response.json(
          Object.keys(accounts).map((legal_entity_id) => ({
            legal_entity_id,
            currency: "usd",
          })),
        );
      }

      if (!compare && name === "check_field_account_integrity") {
        return Response.json(
          accounts[z.string().parse(args.p_legal_entity_id)],
        );
      }

      if (!compare && name === "money_due_work") {
        return Response.json([]);
      }

      if (!compare && name === "recurring_due_work") {
        return Response.json(monthlyDue);
      }

      if (!compare && name === "purge_intake_attempts") {
        return Response.json({ message: "unexpected" }, { status: 400 });
      }

      throw new Error(`Unexpected money RPC ${name}`);
    }),
  );

  const { getAdminClient } = await import("@asym/database/supabase/admin");
  const { client } = getAdminClient();
  assert.isNotNull(client);

  return vi.spyOn(client, "from");
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();

  const rejected = transportFailures.splice(0);

  if (rejected.length > 0) {
    throw new AggregateError(rejected, "Unexpected offline request");
  }
});

describe("AL-2681 PR 2a: the money schedule, one step-free function on the */30 cadence (D-18, AL-2681 PR 2b: every tick first purges the limit's expired attempts)", () => {
  it("its default runner holds an RPC-only client: one call of money_due_work, one of recurring_due_work and no table read (W8-R40; D-18, AL-2681 PR 2b: the purge of expired gift attempts comes before the due work)", async () => {
    adminClient.rpc.mockClear();
    adminClient.from.mockClear();

    const from = await databaseRequests();

    const { moneyScheduleHandler } =
      await import("../../../../../packages/api/src/workflows/functions/money-schedule");

    const step = new Proxy(
      {},
      {
        get: () => () => {
          throw new Error("the money schedule takes no step");
        },
      },
    );

    const result = z
      .object({ parts: z.array(z.object({ status: z.string() })) })
      .parse(await moneyScheduleHandler({ step }));

    const called = adminClient.rpc.mock.calls.map((c) => c[0]);

    expect(
      called.filter(
        (name) =>
          name !== "recurring_due_work" && !name.startsWith("due_field_"),
      ),
    ).toEqual(["purge_intake_attempts", "money_due_work"]);
    expect(called).toHaveLength(5);
    expect(
      called.filter((name) => name.startsWith("due_field_")),
    ).toStrictEqual([
      "due_field_account_gifts",
      "due_field_account_integrity_checks",
    ]);
    expect(called).toContain("recurring_due_work");
    expect(adminClient.from).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
    expect(result.parts.every((p) => p.status === "idle")).toBe(true);
  });

  it("retries only stored gift IDs, continues after a failed call and preserves Giving's result", async () => {
    const gifts = [ACCOUNT_ROW, "66666666-6666-4666-8666-666666666666"];
    await databaseRequests(undefined, [], gifts);

    const { moneyScheduleHandler } =
      await import("../../../../../packages/api/src/workflows/functions/money-schedule");

    const result = z
      .object({ parts: z.array(z.object({ status: z.string() })) })
      .parse(await moneyScheduleHandler({ step: {} }));

    expect(
      adminClient.rpc.mock.calls.filter(
        ([name]) => name === "settle_due_field_account_gift",
      ),
    ).toStrictEqual(
      gifts.map((id) => ["settle_due_field_account_gift", { p_gift_id: id }]),
    );
    expect(result.parts.every((part) => part.status === "idle")).toBe(true);
    expect(JSON.stringify(result)).not.toContain(ACCOUNT_ROW);
  });

  it("counts and logs settlement error outcomes by count alone, without gift or donor details (AL-1144)", async () => {
    const first = "77777777-7777-4777-8777-777777777771";
    const second = "77777777-7777-4777-8777-777777777772";
    const third = "77777777-7777-4777-8777-777777777773";
    const queue = [first, second, third];

    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://schedule.example.test");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-workflow-fixture");

    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    vi.stubGlobal(
      "fetch",
      checkedFetch(async (input, init) => {
        const { pathname } = new URL(
          input instanceof Request ? input.url : input,
        );

        const args = z
          .record(z.string(), z.json())
          .parse(await new Response(init?.body).json());

        switch (pathname) {
          case "/rest/v1/rpc/purge_intake_attempts":
          case "/rest/v1/rpc/money_due_work":
          case "/rest/v1/rpc/due_field_account_integrity_checks":
          case "/rest/v1/rpc/recurring_due_work": {
            return Response.json([]);
          }

          case "/rest/v1/rpc/due_field_account_gifts": {
            return Response.json(queue.map((gift_id) => ({ gift_id })));
          }

          case "/rest/v1/rpc/settle_due_field_account_gift": {
            const id = z.string().parse(args.p_gift_id);
            const idx = queue.indexOf(id);

            if (idx !== -1) {
              queue.splice(idx, 1);
            }

            return Response.json({
              outcome: id === second ? "settled" : "error",
            });
          }

          default: {
            throw new Error(`Unexpected money RPC ${pathname}`);
          }
        }
      }),
    );

    const { moneyScheduleHandler } =
      await import("../../../../../packages/api/src/workflows/functions/money-schedule");

    await moneyScheduleHandler({ step: {} });

    expect(errorLog).toHaveBeenCalledWith(
      "[money-schedule] field_account_retry_failed",
      { failures: 2 },
    );

    const logged = JSON.stringify(errorLog.mock.calls);

    expect(logged).not.toContain(first);
    expect(logged).not.toContain(second);
    expect(logged).not.toContain(third);
  });

  it("drains multiple pages within the budget while keeping per-organization turns and stopping on repeats or deadline (AL-1144)", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://schedule.example.test");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-workflow-fixture");

    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    const orgA = Array.from(
      { length: 120 },
      (_, n) => `aaaaaaaa-aaaa-4aaa-8aaa-${String(n).padStart(12, "0")}`,
    );

    const orgB = Array.from(
      { length: 120 },
      (_, n) => `bbbbbbbb-bbbb-4bbb-8bbb-${String(n).padStart(12, "0")}`,
    );

    const busy = "cccccccc-cccc-4ccc-8ccc-000000000001";
    const settled: string[] = [];
    let scans = 0;

    const interleaved = () => {
      const out: string[] = [];
      const max = Math.max(orgA.length, orgB.length);

      for (let i = 0; i < max; i += 1) {
        const a = orgA[i];

        if (a) {
          out.push(a);
        }

        const b = orgB[i];

        if (b) {
          out.push(b);
        }
      }

      out.push(busy);

      return out.slice(0, 100);
    };

    vi.stubGlobal(
      "fetch",
      checkedFetch(async (input, init) => {
        const { pathname } = new URL(
          input instanceof Request ? input.url : input,
        );

        const args = z
          .record(z.string(), z.json())
          .parse(await new Response(init?.body).json());

        switch (pathname) {
          case "/rest/v1/rpc/purge_intake_attempts":
          case "/rest/v1/rpc/money_due_work":
          case "/rest/v1/rpc/due_field_account_integrity_checks":
          case "/rest/v1/rpc/recurring_due_work": {
            return Response.json([]);
          }

          case "/rest/v1/rpc/due_field_account_gifts": {
            scans += 1;

            return Response.json(interleaved().map((gift_id) => ({ gift_id })));
          }

          case "/rest/v1/rpc/settle_due_field_account_gift": {
            const id = z.string().parse(args.p_gift_id);
            now += 10;
            settled.push(id);

            if (id === busy) {
              return Response.json({ outcome: "link_busy" });
            }

            const aIdx = orgA.indexOf(id);

            if (aIdx !== -1) {
              orgA.splice(aIdx, 1);
            }

            const bIdx = orgB.indexOf(id);

            if (bIdx !== -1) {
              orgB.splice(bIdx, 1);
            }

            return Response.json({ outcome: "settled" });
          }

          default: {
            throw new Error(`Unexpected money RPC ${pathname}`);
          }
        }
      }),
    );

    const { moneyScheduleHandler } =
      await import("../../../../../packages/api/src/workflows/functions/money-schedule");

    await moneyScheduleHandler({ step: {} });

    expect(orgA).toHaveLength(0);
    expect(orgB).toHaveLength(0);
    expect(settled).toHaveLength(241);
    expect(scans).toBe(4);
    expect(settled.slice(0, 6)).toEqual([
      "aaaaaaaa-aaaa-4aaa-8aaa-000000000000",
      "bbbbbbbb-bbbb-4bbb-8bbb-000000000000",
      "aaaaaaaa-aaaa-4aaa-8aaa-000000000001",
      "bbbbbbbb-bbbb-4bbb-8bbb-000000000001",
      "aaaaaaaa-aaaa-4aaa-8aaa-000000000002",
      "bbbbbbbb-bbbb-4bbb-8bbb-000000000002",
    ]);
    expect(settled.slice(100, 104)).toEqual([
      "aaaaaaaa-aaaa-4aaa-8aaa-000000000050",
      "bbbbbbbb-bbbb-4bbb-8bbb-000000000050",
      "aaaaaaaa-aaaa-4aaa-8aaa-000000000051",
      "bbbbbbbb-bbbb-4bbb-8bbb-000000000051",
    ]);
    expect(errorLog).not.toHaveBeenCalled();
  });

  it("stops cleanly when the five-second recovery budget expires and still logs prior error outcomes (AL-1144)", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://schedule.example.test");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-workflow-fixture");

    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

    const waiting = Array.from(
      { length: 200 },
      (_, n) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, "0")}`,
    );

    let tried = 0;

    vi.stubGlobal(
      "fetch",
      checkedFetch(async (input, init) => {
        const { pathname } = new URL(
          input instanceof Request ? input.url : input,
        );

        const args = z
          .record(z.string(), z.json())
          .parse(await new Response(init?.body).json());

        switch (pathname) {
          case "/rest/v1/rpc/purge_intake_attempts":
          case "/rest/v1/rpc/money_due_work":
          case "/rest/v1/rpc/due_field_account_integrity_checks":
          case "/rest/v1/rpc/recurring_due_work": {
            return Response.json([]);
          }

          case "/rest/v1/rpc/due_field_account_gifts": {
            return Response.json(
              waiting.slice(0, 100).map((gift_id) => ({ gift_id })),
            );
          }

          case "/rest/v1/rpc/settle_due_field_account_gift": {
            const id = z.string().parse(args.p_gift_id);
            const idx = waiting.indexOf(id);

            if (idx !== -1) {
              waiting.splice(idx, 1);
            }

            tried += 1;
            now += 40;

            return Response.json({
              outcome: tried === 1 ? "error" : "settled",
            });
          }

          default: {
            throw new Error(`Unexpected money RPC ${pathname}`);
          }
        }
      }),
    );

    const { moneyScheduleHandler } =
      await import("../../../../../packages/api/src/workflows/functions/money-schedule");

    await moneyScheduleHandler({ step: {} });

    expect(tried).toBe(125);
    expect(errorLog).toHaveBeenCalledWith(
      "[money-schedule] field_account_retry_failed",
      { failures: 1 },
    );
    expect(errorLog).not.toHaveBeenCalledWith(
      "[money-schedule] field_account_recovery_unfinished",
    );
  });

  describe("when the recovery of gifts ends early (AL-1144)", () => {
    const page = ["eeeeeeee-eeee-4eee-8eee-000000000001", ACCOUNT_ROW];

    async function recoveryLog(
      answer: (call: {
        readonly scan: boolean;
        readonly nth: number;
        readonly runOut: () => Promise<Response>;
      }) => Response | Promise<Response>,
    ) {
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://schedule.example.test");
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-workflow-fixture");

      let now = 0;
      vi.spyOn(performance, "now").mockImplementation(() => now);
      const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
      const calls = { scan: 0, settle: 0 };

      vi.stubGlobal(
        "fetch",
        checkedFetch(async (input) => {
          const { pathname } = new URL(
            input instanceof Request ? input.url : input,
          );

          const scan = pathname === "/rest/v1/rpc/due_field_account_gifts";

          if (
            !scan &&
            pathname !== "/rest/v1/rpc/settle_due_field_account_gift"
          ) {
            return Response.json([]);
          }

          const kind = scan ? "scan" : "settle";
          calls[kind] += 1;
          now = 4980;

          return await answer({
            scan,
            nth: calls[kind],
            runOut: async () => {
              await new Promise((resolve) => {
                setTimeout(resolve, 120);
              });

              return Response.json(null);
            },
          });
        }),
      );

      const { moneyScheduleHandler } =
        await import("../../../../../packages/api/src/workflows/functions/money-schedule");

      await moneyScheduleHandler({ step: {} });

      return errorLog.mock.calls;
    }

    const listed = (ids: string[]) =>
      Response.json(ids.map((gift_id) => ({ gift_id })));

    const failed = () => Response.json({ outcome: "error" });

    it("still reports the failed gifts when the time ends inside a gift", async () => {
      await expect(
        recoveryLog(({ scan, nth, runOut }) => {
          if (scan) {
            return listed(page);
          }

          return nth === 1 ? failed() : runOut();
        }),
      ).resolves.toEqual([
        ["[money-schedule] field_account_retry_failed", { failures: 1 }],
      ]);
    });

    it("still reports the failed gifts when the time ends inside a later list", async () => {
      await expect(
        recoveryLog(({ scan, nth, runOut }) => {
          if (!scan) {
            return failed();
          }

          return nth === 1 ? listed(page) : runOut();
        }),
      ).resolves.toEqual([
        ["[money-schedule] field_account_retry_failed", { failures: 2 }],
      ]);
    });

    it("reports nothing when the time ends inside a gift and none failed", async () => {
      await expect(
        recoveryLog(({ scan, nth, runOut }) => {
          if (scan) {
            return listed(page);
          }

          return nth === 1 ? Response.json({ outcome: "settled" }) : runOut();
        }),
      ).resolves.toEqual([]);
    });

    it("reports a list that fails together with the gifts that failed before it", async () => {
      await expect(
        recoveryLog(({ scan, nth }) => {
          if (!scan) {
            return failed();
          }

          return nth === 1
            ? listed(page)
            : Response.json({ message: "unavailable" }, { status: 400 });
        }),
      ).resolves.toEqual([
        ["[money-schedule] field_account_recovery_unfinished", { failures: 2 }],
      ]);
    });

    it("reports a run whose whole time went by without one answered gift", async () => {
      await expect(
        recoveryLog(({ scan, runOut }) => (scan ? listed(page) : runOut())),
      ).resolves.toEqual([
        ["[money-schedule] field_account_recovery_unfinished", { failures: 0 }],
      ]);
    });
  });

  it("checks accounts only after the retries, goes on past a failed check, and logs codes and cases but no organization (AL-1150)", async () => {
    const [broken, right, opened] = [
      "77777777-7777-4777-8777-777777777777",
      "88888888-8888-4888-8888-888888888888",
      "99999999-9999-4999-8999-999999999999",
    ];

    adminClient.rpc.mockClear();
    const logged = vi.spyOn(console, "error").mockReturnValue();

    await databaseRequests(undefined, [], [ACCOUNT_ROW], {
      [broken]: { outcome: "failed", code: "0A000" },
      [right]: {
        outcome: "checked",
        complete: true,
        opened: [{ id: opened, cause: "balance_differs" }],
        cleared: 0,
        rebuilt: false,
        repairable: [],
      },
    });

    const { moneyScheduleHandler } =
      await import("../../../../../packages/api/src/workflows/functions/money-schedule");

    const result = z
      .object({ parts: z.array(z.object({ status: z.string() })) })
      .parse(await moneyScheduleHandler({ step: {} }));

    expect(result.parts.every((part) => part.status === "idle")).toBe(true);
    expect(
      adminClient.rpc.mock.calls.filter(([name]) =>
        name.includes("field_account"),
      ),
    ).toStrictEqual([
      ["due_field_account_gifts", { p_limit: 100 }],
      ["settle_due_field_account_gift", { p_gift_id: ACCOUNT_ROW }],
      ["due_field_account_gifts", { p_limit: 100 }],
      ["due_field_account_integrity_checks", { p_limit: 100 }],
      ...[broken, right].map((id) => [
        "check_field_account_integrity",
        { p_legal_entity_id: id, p_currency: "usd" },
      ]),
    ]);
    expect(logged.mock.calls).toStrictEqual([
      ["[money-schedule] field_account_retry_failed", { failures: 1 }],
      [
        "[money-schedule] field_account_cases_opened",
        { opened: 1, cases: [{ id: opened, cause: "balance_differs" }] },
      ],
      [
        "[money-schedule] field_account_check_failed",
        { failures: 1, codes: ["0A000"] },
      ],
    ]);
  });

  it("its default runner without a Stripe key asks for the monthly requests that are due, fails by name when there is one, and sends none (AL-2671 FR-149)", async () => {
    adminClient.rpc.mockClear();
    vi.stubEnv("STRIPE_SECRET_KEY", "");

    await databaseRequests(undefined, [
      { kind: "recurring_op", id: ACCOUNT_ROW, tenant_id: ACCOUNT_ROW },
    ]);

    const { moneyScheduleHandler } =
      await import("../../../../../packages/api/src/workflows/functions/money-schedule");

    await expect(moneyScheduleHandler({ step: {} })).rejects.toThrow(
      /^provider_credentials_refused no_usable_key$/,
    );
    expect(adminClient.rpc.mock.calls.map((c) => c[0])).not.toContain(
      "claim_recurring_op",
    );
  });
});

describe("AL-2671 FR-33: the scheduled function gives posting its own time", () => {
  it("posts page after page past the other parts' 45 seconds, stops within 180 more, and reports what is left", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://schedule.example.test");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-workflow-fixture");

    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);

    const waiting = Array.from({ length: 300 }, (_, n) => ({
      id: `a1a1a1a1-a1a1-4a1a-8a1a-${String(n).padStart(12, "0")}`,
      tenant_id: "b2b2b2b2-b2b2-4b2b-8b2b-b2b2b2b2b2b2",
    }));

    const pageSize = z.object({ p_limit: z.number() });

    vi.stubGlobal(
      "fetch",
      checkedFetch(async (input, init) => {
        const { pathname } = new URL(
          input instanceof Request ? input.url : input,
        );

        const args: unknown = await new Response(init?.body).json();

        switch (pathname) {
          case "/rest/v1/rpc/purge_intake_attempts": {
            return Response.json(null);
          }

          case "/rest/v1/rpc/due_field_account_gifts":
          case "/rest/v1/rpc/due_field_account_integrity_checks":
          case "/rest/v1/rpc/recurring_due_work": {
            return Response.json([]);
          }

          case "/rest/v1/rpc/money_due_work": {
            return Response.json(
              waiting
                .slice(0, pageSize.parse(args).p_limit)
                .map((gift) => ({ kind: "auto_post", ...gift, detail: null })),
            );
          }

          case "/rest/v1/rpc/auto_post_due_work": {
            return Response.json(
              waiting.slice(0, pageSize.parse(args).p_limit).map((gift) => ({
                ...gift,
                due: waiting.length,
                oldest_due_seconds: 3600,
              })),
            );
          }

          case "/rest/v1/rpc/auto_post_staged_gift": {
            now += 1000;
            waiting.shift();

            return Response.json({ outcome: "posted" });
          }

          default: {
            throw new Error(`Unexpected request ${pathname}`);
          }
        }
      }),
    );

    const { moneyScheduleHandler } =
      await import("../../../../../packages/api/src/workflows/functions/money-schedule");

    const result = z
      .object({ parts: z.array(z.looseObject({ part: z.string() })) })
      .parse(await moneyScheduleHandler({ step: {} }));

    expect(result.parts.find((p) => p.part === "posting")).toMatchObject({
      handled: 175,
      due: 125,
      oldestDueSeconds: 3600,
    });
    expect(now).toBe(175_000);
  });
});

describe("AL-1150: the checks of Field Accounts have a time of their own", () => {
  it("begins no check that the database could still be working on when the time is over, and says how many wait", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://schedule.example.test");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "offline-workflow-fixture");

    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    const logged = vi.spyOn(console, "error").mockReturnValue();
    const begun: number[] = [];

    vi.stubGlobal(
      "fetch",
      checkedFetch(async (input) => {
        const { pathname } = new URL(
          input instanceof Request ? input.url : input,
        );

        switch (pathname) {
          case "/rest/v1/rpc/purge_intake_attempts": {
            return Response.json(null);
          }

          case "/rest/v1/rpc/due_field_account_gifts":
          case "/rest/v1/rpc/money_due_work":
          case "/rest/v1/rpc/recurring_due_work": {
            return Response.json([]);
          }

          case "/rest/v1/rpc/due_field_account_integrity_checks": {
            return Response.json(
              Array.from({ length: 6 }, (_, n) => ({
                legal_entity_id: `a1a1a1a1-a1a1-4a1a-8a1a-${String(n).padStart(12, "0")}`,
                currency: "usd",
              })),
            );
          }

          case "/rest/v1/rpc/check_field_account_integrity": {
            begun.push(now);
            now += 30_000;

            return Response.json({
              outcome: "checked",
              complete: true,
              opened: [],
              cleared: 0,
              rebuilt: false,
              repairable: [],
            });
          }

          default: {
            throw new Error(`Unexpected request ${pathname}`);
          }
        }
      }),
    );

    const { moneyScheduleHandler } =
      await import("../../../../../packages/api/src/workflows/functions/money-schedule");

    await moneyScheduleHandler({ step: {} });

    expect(begun).toStrictEqual([0, 30_000, 60_000]);
    expect(logged.mock.calls).toStrictEqual([
      ["[money-schedule] field_account_checks_left", { left: 3 }],
    ]);
  });
});

describe("AL-2681 the payments comparison pass (PR 2901 review, outcome 3): the whole step is inside the budget", () => {
  it("the schedule's own runtime hands the bound to the database call as an abort signal", async () => {
    adminClient.rpc.mockClear();

    const signal = new AbortController().signal;

    const page = {
      payments: [],
      complete: true,
      next_cursor: null,
      listed_at: 1_895_000_000,
      created_gte: 1_894_900_000,
      starting_after: null,
    };

    const abortSignal =
      vi.fn<(signal: AbortSignal | null | undefined) => void>();

    const from = await databaseRequests(abortSignal);

    const { scheduleRpc } =
      await import("../../../../../packages/api/src/workflows/functions/money-schedule");

    await expect(
      scheduleRpc()(
        "compare_provider_payments",
        { p_account_id: ACCOUNT_ROW, p_page: page },
        { signal },
      ),
    ).resolves.toEqual({
      data: { ok: true },
      error: null,
      success: true,
      count: null,
      status: 200,
      statusText: "OK",
    });
    expect(adminClient.rpc).toHaveBeenCalledWith("compare_provider_payments", {
      p_account_id: ACCOUNT_ROW,
      p_page: page,
    });
    expect(abortSignal).toHaveBeenCalledWith(signal);
    expect(from).not.toHaveBeenCalled();
  });
});
