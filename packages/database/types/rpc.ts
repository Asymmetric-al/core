import type { Database } from "./supabase.generated";

type PublicFunctions = Database["public"]["Functions"];

export type RpcFunctionName = keyof PublicFunctions;

type EachOverload<Args> = { [Key in keyof Args]: Args[Key] };

export type RpcArgs<FnName extends RpcFunctionName> = EachOverload<
  PublicFunctions[FnName]["Args"]
>;

export function rpcArgs<FnName extends RpcFunctionName>(
  _fn: FnName,
  args: RpcArgs<FnName>,
): RpcArgs<FnName> {
  return args;
}
