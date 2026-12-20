import { tryClaim, tryReport } from "./wp8a-p2r1a-harness";
import type { Attempt } from "./wp8a-p2r1a-harness";
import { runProviderOperation } from "../../../../packages/api/src/donate/provider-operations/run";
import type {
  ProviderOperationRpc,
  ProviderOperationRpcArgs,
  ProviderOperationRpcName,
  RpcResponse,
} from "../../../../packages/api/src/donate/provider-operations/run";
import { createStripePaymentAdapter } from "../../../../packages/api/src/donate/provider-operations/stripe-adapter";

import type { StripeProviderFake } from "../../../fixtures/stripe-provider-fake";
import type pg from "pg";

export type WorkerHooks = {
  beforeReport?: () => Promise<void>;
  dropReport?: boolean;
};

export async function runWorker(
  db: pg.Client,
  operationId: string,
  fake: StripeProviderFake,
  hooks: WorkerHooks = {},
) {
  const rpc: ProviderOperationRpc = async (
    fn: ProviderOperationRpcName,
    args: ProviderOperationRpcArgs[ProviderOperationRpcName],
  ) => {
    if (fn === "claim_provider_operation") {
      if (!("p_lease_seconds" in args)) {
        throw new TypeError("Expected claim arguments");
      }

      return rpcAnswer(
        await tryClaim(db, args.p_operation_id, args.p_lease_seconds),
      );
    }

    if (!("p_attempt" in args)) {
      throw new TypeError("Expected report arguments");
    }

    await hooks.beforeReport?.();

    if (hooks.dropReport) {
      return { data: null, error: { message: "the worker crashed" } };
    }

    return rpcAnswer(
      await tryReport(db, args.p_operation_id, args.p_attempt, args.p_result),
    );
  };

  return await runProviderOperation({
    rpc,
    adapter: createStripePaymentAdapter({
      secretKey: "sk_test_provider_fake",
      transport: fake.transport,
    }),
    operationId,
  });
}

const rpcAnswer = (a: Attempt): RpcResponse =>
  a.ok
    ? { data: a.rows[0]?.r ?? null, error: null }
    : { data: null, error: { code: a.code, message: a.message ?? "" } };
