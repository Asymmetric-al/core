import type { PostgrestError } from "@supabase/supabase-js";

import type { Database } from "./supabase.generated";

type PublicFunctions = Database["public"]["Functions"];

export type RpcFunctionName = keyof PublicFunctions;

type EachOverload<Args> = { [Key in keyof Args]: Args[Key] };

export type RpcArgs<FnName extends RpcFunctionName> = EachOverload<
  PublicFunctions[FnName]["Args"]
>;

export type RpcResponse<FnName extends RpcFunctionName> =
  | { data: PublicFunctions[FnName]["Returns"]; error: null }
  | { data: null; error: PostgrestError };

export interface RpcClient {
  rpc: <FnName extends RpcFunctionName>(
    fn: FnName,
    args: PublicFunctions[FnName]["Args"],
  ) => PromiseLike<RpcResponse<FnName>>;
}

export function rpcArgs<FnName extends RpcFunctionName>(
  _fn: FnName,
  args: RpcArgs<FnName>,
): RpcArgs<FnName> {
  return args;
}
