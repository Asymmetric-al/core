import { describe, expect, expectTypeOf, it, vi } from "vitest";

import type { RpcArgs } from "@asym/database/types";

import type { GivingConfigRpc } from "../../../../../packages/api/src/donate/guest/giving-config";
import type { GuestIntakeRpc } from "../../../../../packages/api/src/donate/guest/intake-handler";
import type { RecurringRpc } from "../../../../../packages/api/src/donate/guest/recurring-intake-handler";

const FUND = "11111111-1111-4111-8111-111111111111";
const answer = async () => ({ data: null, error: null });
const intake = vi.fn<GuestIntakeRpc>(answer);
const recurring = vi.fn<RecurringRpc>(answer);
const config = vi.fn<GivingConfigRpc>(answer);

type ArgsOf<Call extends unknown[], Name> = Extract<
  Call,
  [fn: Name, ...rest: unknown[]]
>[1];

describe("giving commands take the arguments that the database declares", () => {
  it("ties each command name to its own database arguments", () => {
    expectTypeOf<
      ArgsOf<Parameters<GuestIntakeRpc>, "begin_line_gift">
    >().toEqualTypeOf<RpcArgs<"begin_line_gift">>();
    expectTypeOf<
      ArgsOf<Parameters<RecurringRpc>, "begin_recurring_gift">
    >().toEqualTypeOf<RpcArgs<"begin_recurring_gift">>();
    expectTypeOf<
      ArgsOf<Parameters<GivingConfigRpc>, "checkout_giving_config">
    >().toEqualTypeOf<RpcArgs<"checkout_giving_config">>();
  });

  it("refuses a missing, misspelled, extra, mistyped or borrowed intake argument", async () => {
    await intake("signed_in_gift_for_fund", {
      p_fund_id: FUND,
      p_step: "limit",
      p_request: {},
    });
    // @ts-expect-error A missing argument must not compile.
    await intake("signed_in_gift_for_fund", { p_fund_id: FUND, p_step: "x" });
    await intake("signed_in_gift_for_fund", {
      p_fund_id: FUND,
      p_step: "limit",
      // @ts-expect-error A misspelled argument must not compile.
      p_requset: {},
    });
    await intake("signed_in_gift_for_fund", {
      p_fund_id: FUND,
      p_step: "limit",
      p_request: {},
      // @ts-expect-error An argument the function lacks must not compile.
      p_extra: null,
    });
    // @ts-expect-error An argument of the wrong type must not compile.
    await intake("signed_in_gift_for_fund", {
      p_fund_id: FUND,
      p_step: 1,
      p_request: {},
    });
    await intake("signed_in_gift_for_worker", {
      // @ts-expect-error The other command's target must not compile.
      p_fund_id: FUND,
      p_step: "limit",
      p_request: {},
    });
    expect(intake).toHaveBeenCalledTimes(6);
  });

  it("refuses a command chosen apart from its arguments", async () => {
    const choose = vi.fn<GuestIntakeRpc>(answer);

    const commands = [
      "signed_in_gift_for_fund",
      "signed_in_gift_for_worker",
    ] as const;

    for (const fn of commands) {
      // @ts-expect-error A fund target must not reach the worker command.
      await choose(fn, { p_fund_id: FUND, p_step: "limit", p_request: {} });
    }

    expect(choose).toHaveBeenCalledTimes(2);
  });

  it("refuses a missing or misspelled recurring argument", async () => {
    await recurring("recurring_restart_terms", { p_group: FUND, p_actor: {} });
    // @ts-expect-error A missing argument must not compile.
    await recurring("recurring_restart_terms", { p_group: FUND });
    await recurring("signed_in_recurring_gift_for_fund", {
      p_fund_id: FUND,
      // @ts-expect-error The one-time command's name for this must not compile.
      p_request: {},
    });
    expect(recurring).toHaveBeenCalledTimes(3);
  });

  it("refuses a missing or misspelled config argument", async () => {
    const { signal } = new AbortController();
    await config("checkout_card_fee", { p_host: "give.test" }, signal);
    // @ts-expect-error A missing argument must not compile.
    await config("checkout_card_fee", {});
    // @ts-expect-error A misspelled argument must not compile.
    await config("checkout_card_fee", { p_hots: "give.test" }, signal);
    await config(
      // @ts-expect-error The source site must be stated, even when there is none.
      "checkout_shown_terms",
      { p_host: "give.test", p_targets: [] },
      signal,
    );
    expect(config).toHaveBeenCalledTimes(4);
  });
});
