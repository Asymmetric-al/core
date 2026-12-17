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
  it("its default runner holds an RPC-only client: one call of money_due_work and no table read (W8-R40; D-18, AL-2681 PR 2b: the purge of expired gift attempts comes first)", async () => {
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

    expect(adminClient.rpc.mock.calls.map((c) => c[0])).toEqual([
      "purge_intake_attempts",
      "money_due_work",
    ]);
    expect(adminClient.from).not.toHaveBeenCalled();
    expect(from).not.toHaveBeenCalled();
    expect(result.parts.every((p) => p.status === "idle")).toBe(true);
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
