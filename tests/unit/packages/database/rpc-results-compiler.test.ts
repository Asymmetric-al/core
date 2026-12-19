import { describe, expect, it } from "vitest";

import {
  compileNativeFiles,
  compileVirtualFiles,
  functionLines,
  lineOf,
  repositoryText,
} from "./rpc-args-compiler-fixture";

const PROBE = "tests/unit/packages/database/rpc-results-probe.virtual.ts";
const RPC = "packages/database/types/rpc.ts";

const DECLARED = 'Promise<Database["public"]["Functions"][FnName]["Returns"]>';

const OTHER =
  'Promise<Database["public"]["Functions"]["mail_receipt_clock"]["Returns"]>';

const WRAPPERS = [
  ["packages/api/src/eve/launch-readiness/control.ts", "command"],
  ["packages/api/src/identity/protected-links.ts", "callLinks"],
  ["packages/api/src/identity/sign-in-limits.ts", "callLimits"],
] as const;

const wrapperPrelude = `
import { getAdminClient } from "@asym/database/supabase/admin";
import type { ServerSupabaseClient } from "@asym/database/supabase/server";
import type {
  Database,
  RpcArgs,
  RpcClient,
  RpcFunctionName,
} from "@asym/database/types";
import { rpcArgs } from "@asym/database/types";

declare class ProtectedLinksUnavailableError extends Error {}
declare class SignInLimitsUnavailableError extends Error {}
type SignInLimitRpcName =
  | "reserve_sign_in_attempt"
  | "settle_sign_in_attempt"
  | "clear_sign_in_account"
  | "trim_sign_in_windows";
type RequestSessionClient = ServerSupabaseClient;
declare function commandClient(
  client: ServerSupabaseClient,
): ServerSupabaseClient;
declare function launchRefusal(
  error: { code?: string; message?: string; hint?: string } | null,
): never;
`;

const wrapperText = (file: string, name: string) => {
  const text = repositoryText(file);
  const { start, end } = functionLines(text, name);

  return text
    .split("\n")
    .slice(start - 1, end)
    .join("\n");
};

const linesOf = (source: string, marker: string) =>
  source
    .split("\n")
    .flatMap((line, index) => (line.includes(marker) ? [index + 1] : []));

const resultPrelude = `
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type { ServerSupabaseClient } from "@asym/database/supabase/server";
import type {
  Database,
  RpcClient,
  RpcFunctionName,
  RpcResponse,
} from "@asym/database/types";

type Same<A, B> =
  (<G>() => G extends A ? 1 : 2) extends <G>() => G extends B ? 1 : 2
    ? true
    : false;
type Fns = Database["public"]["Functions"];
`;

const agreement = `${resultPrelude}
declare const admin: AdminSupabaseClient;
declare const server: ServerSupabaseClient;
type Given<F extends RpcFunctionName> = Awaited<
  ReturnType<typeof admin.rpc<F, Fns[F]["Args"]>>
>;
type Disagreeing = {
  [F in RpcFunctionName]: Same<
    Extract<Given<F>, { error: null }>["data"],
    Extract<RpcResponse<F>, { error: null }>["data"]
  > extends true
    ? never
    : F;
}[RpcFunctionName];
export const everyFunctionAgrees: Same<Disagreeing, never> = true;
export const successData: Same<
  Extract<RpcResponse<"website_recheck_page">, { error: null }>["data"],
  Fns["website_recheck_page"]["Returns"]
> = true;
export const fromAdmin: RpcClient = admin;
export const fromServer: RpcClient = server;
`;

describe("the result types of the generic RPC wrappers", () => {
  describe.each([
    ["the classic compiler", compileVirtualFiles],
    ["the native compiler", compileNativeFiles],
  ])("under %s", (_compiler, compile) => {
    it("gives each function's own Returns on success, exactly as supabase-js types the call for that function, for every function, and takes the admin and server clients", () => {
      expect(compile({ [PROBE]: agreement })).toEqual([]);
    });

    it("fails the agreement pin when RpcResponse claims another result than supabase-js gives", () => {
      const original = repositoryText(RPC);
      const claimed = 'data: PublicFunctions[FnName]["Returns"];';

      expect(original.split(claimed)).toHaveLength(2);

      const errors = compile({
        [PROBE]: agreement,
        [RPC]: original.replace(claimed, "data: string;"),
      });

      expect(errors.map(({ file, line }) => ({ file, line }))).toEqual([
        {
          file: PROBE,
          line: lineOf(agreement, "export const everyFunctionAgrees"),
        },
        { file: PROBE, line: lineOf(agreement, "export const successData") },
      ]);
    });

    it("compiles the three wrappers as written, and refuses each when its result is declared as another function's Returns", () => {
      const texts = WRAPPERS.map(([file, name]) => wrapperText(file, name));

      expect(texts.every((text) => text.split(DECLARED).length === 2)).toBe(
        true,
      );

      const written = `${wrapperPrelude}\n${texts.join("\n\n")}\n`;

      const swapped = `${wrapperPrelude}\n${texts
        .map((text) => text.replace(DECLARED, OTHER))
        .join("\n\n")}\n`;

      expect(compile({ [PROBE]: written })).toEqual([]);

      const returns = linesOf(swapped, "return data;");

      expect(returns).toHaveLength(WRAPPERS.length);
      expect(
        compile({ [PROBE]: swapped }).map(({ line, code }) => ({ line, code })),
      ).toEqual(returns.map((line) => ({ line, code: 2322 })));
    });
  });
});
