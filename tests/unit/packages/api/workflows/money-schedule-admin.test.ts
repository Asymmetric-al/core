import type { JsonObject } from "@asym/database/types";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { z } from "zod";

const ACCOUNT_ROW = "55555555-5555-4555-8555-555555555555";

const transportFailures: unknown[] = [];

function checkedFetch(handler: typeof fetch): typeof fetch {
  return async (input, init) => {
    try {
      return await handler(input, init);
    } catch (error) {
      transportFailures.push(error);
      throw error;
    }
  };
}

const adminClient = {
  rpc: vi.fn<(name: string, args: JsonObject) => void>(),
  from: vi.fn<(table: string) => void>(),
};

async function databaseRequests(
  compare?: (signal: AbortSignal | null | undefined) => void,
  monthlyDue: JsonObject[] = [],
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

    expect(called.filter((name) => name !== "recurring_due_work")).toEqual([
      "purge_intake_attempts",
      "money_due_work",
    ]);
    expect(called).toHaveLength(3);
    expect(called).toContain("recurring_due_work");
    expect(adminClient.from).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
    expect(result.parts.every((p) => p.status === "idle")).toBe(true);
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
