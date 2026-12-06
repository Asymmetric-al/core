import { describe, expect, it, vi } from "vitest";

import {
  createGivingConfigHandler,
  type GivingConfigDeps,
} from "../../../../../packages/api/src/donate/guest/config-handler";
import { acceptedGivingTargets } from "../../../../../packages/api/src/donate/guest/giving-accepted";

const HOST = "give.example.test";
const FUND_A = "11111111-1111-4111-8111-111111111111";
const FUND_B = "22222222-2222-4222-8222-222222222222";
const WORKER = "33333333-3333-4333-8333-333333333333";
const ROW = { connected_account_id: "acct_alpha1", way_back_host: null };

type Args = { p_targets: Array<Record<string, string>> };

function deps(
  answer: (args: Args) => { data: unknown; error: unknown } = () => ({
    data: [ROW],
    error: null,
  }),
  over: Partial<GivingConfigDeps> = {},
) {
  const rpc = vi.fn(async (_fn: string, args: Args) => answer(args));
  const built = vi.fn(() => rpc as never);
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
    expect(s.rpc).toHaveBeenCalledTimes(1);
    expect(s.rpc).toHaveBeenCalledWith("checkout_giving_config", {
      p_host: HOST,
      p_targets: [{ fund_id: FUND_A }],
      p_surface: "website",
      p_source_site: null,
    });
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
    expect(s.rpc).toHaveBeenCalledTimes(1);
  });

  it("asks for each target alone when checkout refuses them together, and answers only those it takes", async () => {
    const s = deps((args) => ({
      data:
        args.p_targets.length === 1 && args.p_targets[0]!.fund_id === FUND_A
          ? [ROW]
          : [],
      error: null,
    }));
    await expect(
      acceptedGivingTargets(
        HOST,
        [{ fund_id: FUND_A }, { fund_id: FUND_B }],
        s.deps,
      ),
    ).resolves.toEqual(new Set([FUND_A]));
    expect(s.rpc.mock.calls.map(([, args]) => args.p_targets)).toEqual([
      [{ fund_id: FUND_A }, { fund_id: FUND_B }],
      [{ fund_id: FUND_A }],
      [{ fund_id: FUND_B }],
    ]);
  });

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
    const cases: Array<ReturnType<typeof deps>> = [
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
