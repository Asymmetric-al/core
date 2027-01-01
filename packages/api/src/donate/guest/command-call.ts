import type {
  JsonObject,
  RpcArgs,
  RpcFunctionName,
} from "@asym/database/types";

export type CommandCall<
  Name extends RpcFunctionName,
  Options extends unknown[] = [],
> = Name extends RpcFunctionName
  ? [fn: Name, args: RpcArgs<Name>, ...options: Options]
  : never;

export type CommandAnswer<CommandError> = Promise<{
  data: unknown;
  error: CommandError | null;
}>;

export type SignedInGiftCommand =
  | "signed_in_gift_for_fund"
  | "signed_in_gift_for_worker";

export type SignedInGiftAnchor =
  | Pick<RpcArgs<"signed_in_gift_for_fund">, "p_fund_id">
  | Pick<RpcArgs<"signed_in_gift_for_worker">, "p_missionary_id">;

export function signedInGiftStep(
  anchor: SignedInGiftAnchor,
  step: string,
  request: JsonObject,
): CommandCall<SignedInGiftCommand> {
  const asked = { p_step: step, p_request: request };

  return "p_fund_id" in anchor
    ? ["signed_in_gift_for_fund", { ...anchor, ...asked }]
    : ["signed_in_gift_for_worker", { ...anchor, ...asked }];
}
