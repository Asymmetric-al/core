import { VERIFIED_NAME_TIMEOUT_MS } from "@asym/auth/verified-name";
import type { Json } from "@asym/database/types";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createGivingConfigHandler } from "../../../../../packages/api/src/donate/guest/config-handler";
import type {
  GivingConfigDeps,
  GivingConfigRpc,
} from "../../../../../packages/api/src/donate/guest/config-handler";
import {
  acceptedGivingTargets,
  givableOrganizationFunds,
} from "../../../../../packages/api/src/donate/guest/giving-accepted";

import type { PublicOrganizationFundsRpc } from "../../../../../packages/api/src/donate/public-organization-funds";

const HOST = "give.example.test";
const FUND_A = "11111111-1111-4111-8111-111111111111";
const FUND_B = "22222222-2222-4222-8222-222222222222";
const WORKER = "33333333-3333-4333-8333-333333333333";
const ROW = { connected_account_id: "acct_alpha1", way_back_host: null };

type Args = Parameters<GivingConfigRpc>[1] & { p_targets?: Json };

type Answer = Awaited<ReturnType<GivingConfigRpc>>;

const targetList = z.array(z.object({ fund_id: z.string() }));

const targetsOf = (args: Args) => targetList.parse(args.p_targets);

const fundId = (index: number) =>
  `44444444-4444-4444-8444-${String(index).padStart(12, "0")}`;

afterEach(() => {
  vi.useRealTimers();
});

function deps(
  answer: (args: Args) => Answer = () => ({ data: [ROW], error: null }),
  over: Partial<GivingConfigDeps> = {},
) {
  const rpc = vi.fn<GivingConfigRpc>(async (...[, args]) => answer(args));
  const built = vi.fn<GivingConfigDeps["rpc"]>(() => rpc);

  return {
    rpc,
    built,
    deps: {
      enabled: () => true,
      publishableKey: () => "pk_test_51abc",
      rpc: built,
      ...over,
    } satisfies GivingConfigDeps,
  };
}

describe("AL-2680 WP7 4e: Give is offered only where checkout would take the gift now, by checkout's own rule", () => {
  it("asks checkout's own read once for one fund, as the website, with no source Site, and answers that fund", async () => {
    const s = deps();
    await expect(
      acceptedGivingTargets(HOST, [{ fund_id: FUND_A }], s.deps),
    ).resolves.toEqual(new Set([FUND_A]));
    expect(s.rpc).toHaveBeenCalledExactlyOnceWith(
      "checkout_giving_config",
      {
        p_host: HOST,
        p_targets: [{ fund_id: FUND_A }],
        p_surface: "website",
        p_source_site: null,
      },
      expect.any(AbortSignal),
    );
  });

  it("answers a worker by the worker ID", async () => {
    const s = deps();
    await expect(
      acceptedGivingTargets(HOST, [{ missionary_id: WORKER }], s.deps),
    ).resolves.toEqual(new Set([WORKER]));
  });

  it("asks once for several targets when checkout takes them together", async () => {
    const s = deps();
    await expect(
      acceptedGivingTargets(
        HOST,
        [{ fund_id: FUND_A }, { fund_id: FUND_B }],
        s.deps,
      ),
    ).resolves.toEqual(new Set([FUND_A, FUND_B]));
    expect(s.rpc).toHaveBeenCalledOnce();
  });

  it("asks for each target alone when checkout refuses them together, and answers only those it takes", async () => {
    const s = deps((args) => {
      const targets = targetsOf(args);

      return {
        data:
          targets.length === 1 && targets[0]?.fund_id === FUND_A ? [ROW] : [],
        error: null,
      };
    });

    await expect(
      acceptedGivingTargets(
        HOST,
        [{ fund_id: FUND_A }, { fund_id: FUND_B }],
        s.deps,
      ),
    ).resolves.toEqual(new Set([FUND_A]));
    expect(s.rpc.mock.calls.map(([, args]) => targetsOf(args))).toEqual([
      [{ fund_id: FUND_A }, { fund_id: FUND_B }],
      [{ fund_id: FUND_A }],
      [{ fund_id: FUND_B }],
    ]);
  });

  it("asks about twelve targets at most, together and then alone, however many it is given, and offers Give to none past them", async () => {
    const s = deps((args) => ({
      data: targetsOf(args).length === 1 ? [ROW] : [],
      error: null,
    }));

    const targets = Array.from({ length: 30 }, (_, index) => ({
      fund_id: fundId(index),
    }));

    const accepted = await acceptedGivingTargets(HOST, targets, s.deps);
    expect([...accepted]).toEqual(targets.slice(0, 12).map((t) => t.fund_id));
    expect(s.rpc).toHaveBeenCalledTimes(13);
    const firstCall = s.rpc.mock.calls[0];
    assert.isDefined(firstCall);
    expect(targetsOf(firstCall[1])).toHaveLength(12);
  });

  it("offers no Give when checkout's read does not answer within the public read deadline, and aborts it", async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    const s = deps();
    s.rpc.mockImplementation((...call) => {
      const signal = call[2];

      if (signal) {
        signals.push(signal);
      }

      return new Promise<never>(() => {});
    });
    const outcome = acceptedGivingTargets(HOST, [{ fund_id: FUND_A }], s.deps);
    await vi.advanceTimersByTimeAsync(VERIFIED_NAME_TIMEOUT_MS);
    await expect(outcome).resolves.toEqual(new Set());
    expect(signals).toHaveLength(1);
    const signal1 = signals[0];
    assert.isDefined(signal1);
    expect(signal1.aborted).toBe(true);
  });

  it("offers no Give, and asks about no target alone, when checkout's read of several targets together does not answer within the public read deadline", async () => {
    vi.useFakeTimers();
    const s = deps();
    s.rpc.mockImplementation(async (...[, args]) =>
      targetsOf(args).length > 1
        ? await new Promise<never>(() => {})
        : { data: [ROW], error: null },
    );

    const outcome = acceptedGivingTargets(
      HOST,
      [{ fund_id: FUND_A }, { fund_id: FUND_B }],
      s.deps,
    );

    await vi.advanceTimersByTimeAsync(VERIFIED_NAME_TIMEOUT_MS);
    await expect(outcome).resolves.toEqual(new Set());
    expect(s.rpc).toHaveBeenCalledOnce();
  });

  it.each<[string, () => Promise<Answer>]>([
    [
      "answers an error",
      async () => ({ data: null, error: { message: "permission denied" } }),
    ],
    [
      "fails on the way",
      async () => {
        throw new Error("network down");
      },
    ],
    [
      "answers rows of another shape",
      async () => ({ data: [{ connected_account_id: "x" }], error: null }),
    ],
    ["answers two rows", async () => ({ data: [ROW, ROW], error: null })],
  ])(
    "offers no Give, and asks about no target alone, when checkout's read of several targets together %s",
    async (_label, joint) => {
      const s = deps();
      s.rpc.mockImplementation(async (...[, args]) =>
        targetsOf(args).length > 1
          ? await joint()
          : { data: [ROW], error: null },
      );
      await expect(
        acceptedGivingTargets(
          HOST,
          [{ fund_id: FUND_A }, { fund_id: FUND_B }],
          s.deps,
        ),
      ).resolves.toEqual(new Set());
      expect(s.rpc).toHaveBeenCalledOnce();
    },
  );

  it.each<[string, ReturnType<typeof deps>]>([
    ["guest giving closed", deps(undefined, { enabled: () => false })],
    [
      "no publishable key",
      deps(undefined, { publishableKey: () => undefined }),
    ],
    [
      "a live publishable key",
      deps(undefined, { publishableKey: () => "pk_live_51abc" }),
    ],
  ])("offers no Give, and asks nothing, with %s", async (_label, s) => {
    await expect(
      acceptedGivingTargets(HOST, [{ fund_id: FUND_A }], s.deps),
    ).resolves.toEqual(new Set());
    expect(s.rpc).not.toHaveBeenCalled();
  });

  it.each<[string, ReturnType<typeof deps>]>([
    ["no database", deps(undefined, { rpc: () => null })],
    ["no row", deps(() => ({ data: [], error: null }))],
    ["an error", deps(() => ({ data: null, error: { message: "down" } }))],
    ["two rows", deps(() => ({ data: [ROW, ROW], error: null }))],
    [
      "an account that is not one",
      deps(() => ({
        data: [{ ...ROW, connected_account_id: "x" }],
        error: null,
      })),
    ],
    [
      "a read that throws",
      deps(() => {
        throw new Error("down");
      }),
    ],
  ])("offers no Give with %s", async (_label, s) => {
    await expect(
      acceptedGivingTargets(HOST, [{ fund_id: FUND_A }], s.deps),
    ).resolves.toEqual(new Set());
  });

  it("asks nothing for no target or no host", async () => {
    const s = deps();
    await expect(acceptedGivingTargets(HOST, [], s.deps)).resolves.toEqual(
      new Set(),
    );
    await expect(
      acceptedGivingTargets("  ", [{ fund_id: FUND_A }], s.deps),
    ).resolves.toEqual(new Set());
    expect(s.built).not.toHaveBeenCalled();
  });

  it("answers exactly as checkout's config route answers the same question, case by case", async () => {
    const cases: ReturnType<typeof deps>[] = [
      deps(),
      deps(undefined, { enabled: () => false }),
      deps(undefined, { publishableKey: () => "pk_live_51abc" }),
      deps(undefined, { rpc: () => null }),
      deps(() => ({ data: [], error: null })),
      deps(() => ({ data: null, error: { message: "down" } })),
      deps(() => ({ data: [ROW, ROW], error: null })),
    ];

    for (const s of cases) {
      const response = await createGivingConfigHandler(s.deps)(
        new Request(`https://${HOST}/api/checkout/config`, {
          method: "POST",
          headers: { host: HOST, "content-type": "application/json" },
          body: JSON.stringify({ targets: [{ fundId: FUND_A }] }),
        }),
      );

      const accepted = await acceptedGivingTargets(
        HOST,
        [{ fund_id: FUND_A }],
        s.deps,
      );

      expect(accepted.has(FUND_A)).toBe(response.status === 200);
    }
  });
});

describe("AL-2680 WP7 4e: the home page's fund list makes a bounded number of reads, each within the public read deadline", () => {
  function funds(rows: unknown[] | (() => Promise<never>)) {
    const rpc = vi.fn<PublicOrganizationFundsRpc>(async () =>
      Array.isArray(rows) ? { data: rows, error: null } : await rows(),
    );

    return { rpc, get: () => rpc };
  }

  const row = (index: number) => ({
    id: fundId(index),
    name: `Fund ${String(index).padStart(2, "0")}`,
    public_note: null,
  });

  it("with guest giving closed, reads no fund list and asks checkout nothing", async () => {
    const giving = deps(undefined, { enabled: () => false });
    const list = funds([row(1)]);
    await expect(
      givableOrganizationFunds(HOST, { giving: giving.deps, funds: list.get }),
    ).resolves.toEqual([]);
    expect(list.rpc).not.toHaveBeenCalled();
    expect(giving.rpc).not.toHaveBeenCalled();
  });

  it("shows the first twelve listed funds checkout takes, in the list's order, with fourteen reads at most however many funds there are", async () => {
    const giving = deps((args) => {
      const targets = targetsOf(args);

      return {
        data:
          targets.length === 1 && targets[0]?.fund_id !== fundId(3)
            ? [ROW]
            : [],
        error: null,
      };
    });

    const list = funds(Array.from({ length: 40 }, (_, index) => row(index)));

    const shown = await givableOrganizationFunds(HOST, {
      giving: giving.deps,
      funds: list.get,
    });

    expect(shown.map((fund) => fund.id)).toEqual(
      Array.from({ length: 12 }, (_, index) => fundId(index)).filter(
        (id) => id !== fundId(3),
      ),
    );
    expect(list.rpc).toHaveBeenCalledOnce();
    expect(list.rpc.mock.calls.length + giving.rpc.mock.calls.length).toBe(14);
  });

  it("shows nothing, and asks checkout about no fund alone, when checkout's read of the listed funds together does not answer within the public read deadline", async () => {
    vi.useFakeTimers();
    const giving = deps();
    giving.rpc.mockImplementation(async (...[, args]) =>
      targetsOf(args).length > 1
        ? await new Promise<never>(() => {})
        : { data: [ROW], error: null },
    );
    const list = funds([row(1), row(2), row(3)]);

    const outcome = givableOrganizationFunds(HOST, {
      giving: giving.deps,
      funds: list.get,
    });

    await vi.advanceTimersByTimeAsync(VERIFIED_NAME_TIMEOUT_MS);
    await expect(outcome).resolves.toEqual([]);
    expect(giving.rpc).toHaveBeenCalledOnce();
  });

  it("shows nothing, and asks checkout nothing, when the fund list does not answer within the public read deadline", async () => {
    vi.useFakeTimers();
    const giving = deps();
    const list = funds(() => new Promise<never>(() => {}));

    const outcome = givableOrganizationFunds(HOST, {
      giving: giving.deps,
      funds: list.get,
    });

    await vi.advanceTimersByTimeAsync(VERIFIED_NAME_TIMEOUT_MS);
    await expect(outcome).resolves.toEqual([]);
    expect(giving.rpc).not.toHaveBeenCalled();
  });
});
