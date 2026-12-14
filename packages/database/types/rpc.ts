import type { Database } from "./supabase.generated";

type PublicFunctions = Database["public"]["Functions"];

export type RpcFunctionName = keyof PublicFunctions;

export type NullableRpcArgs<
  FnName extends RpcFunctionName,
  BigintKeys extends keyof PublicFunctions[FnName]["Args"] = never,
> = {
  [K in keyof PublicFunctions[FnName]["Args"]]:
    | PublicFunctions[FnName]["Args"][K]
    | null
    | (K extends BigintKeys ? string : never);
};

export function rpcArgs<
  FnName extends RpcFunctionName,
  BigintKeys extends keyof PublicFunctions[FnName]["Args"] = never,
>(
  _fn: FnName,
  args: NullableRpcArgs<FnName, BigintKeys>,
): PublicFunctions[FnName]["Args"] {
  return { ...args } as PublicFunctions[FnName]["Args"];
}

export function partialRpcArgs<FnName extends RpcFunctionName>(
  _fn: FnName,
  args: Partial<NullableRpcArgs<FnName>>,
): PublicFunctions[FnName]["Args"] {
  return { ...args } as PublicFunctions[FnName]["Args"];
}
