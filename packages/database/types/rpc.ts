import type { Database } from "./supabase.generated";

type PublicFunctions = Database["public"]["Functions"];

export type RpcFunctionName = keyof PublicFunctions;

export type NullableRpcArgs<FnName extends RpcFunctionName> = {
  [
    K in keyof PublicFunctions[FnName]["Args"]
  ]: PublicFunctions[FnName]["Args"][K];
};

export function rpcArgs<FnName extends RpcFunctionName>(
  _fn: FnName,
  args: NullableRpcArgs<FnName>,
): NullableRpcArgs<FnName> {
  return args;
}
