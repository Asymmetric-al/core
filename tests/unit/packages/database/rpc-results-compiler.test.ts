import { describe, expect, it } from "vitest";

import {
  compileNativeFiles,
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

const clientPrelude = `
import { getAdminClient } from "@asym/database/supabase/admin";
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type { ServerSupabaseClient } from "@asym/database/supabase/server";
import type {
  Database,
  RpcArgs,
  RpcClient,
  RpcFunctionName,
} from "@asym/database/types";
import { rpcArgs } from "@asym/database/types";

declare class ProtectedLinksUnavailableError extends Error {}
declare function linksClient(): ServerSupabaseClient;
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

declare const admin: AdminSupabaseClient;
declare const server: ServerSupabaseClient;
export const fromAdmin: RpcClient = admin;
export const fromServer: RpcClient = server;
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
export const viewShape: Same<
  RpcClient["rpc"],
  <F extends RpcFunctionName>(
    fn: F,
    args: Fns[F]["Args"],
  ) => PromiseLike<RpcResponse<F>>
> = true;
`;

const VIEW = `  rpc: <FnName extends RpcFunctionName>(
    fn: FnName,
    args: PublicFunctions[FnName]["Args"],
  ) => PromiseLike<RpcResponse<FnName>>;`;

describe("the result types of the generic RPC wrappers", () => {
  describe("under the native compiler", () => {
    it("gives each function's own Returns on success, as supabase-js types a call with that function's whole Args, for every function, and keeps RpcClient's rpc to exactly that generic signature", () => {
      expect(compileNativeFiles({ [PROBE]: agreement })).toEqual([]);
    });

    it("fails the agreement pin when RpcResponse claims another result than supabase-js gives", () => {
      const original = repositoryText(RPC);
      const claimed = 'data: PublicFunctions[FnName]["Returns"];';

      expect(original.split(claimed)).toHaveLength(2);

      const errors = compileNativeFiles({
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

    it.each([
      [
        "a function name not tied to the result",
        VIEW.replace("    fn: FnName,", "    fn: RpcFunctionName,"),
      ],
      [
        "a response without the failure branch, whose data is never null",
        VIEW.replace(
          "  ) => PromiseLike<RpcResponse<FnName>>;",
          '  ) => PromiseLike<{ data: (PublicFunctions[FnName]["Returns"]); error: PostgrestError | null }>;',
        ),
      ],
      [
        "arguments widened to object",
        VIEW.replace(
          '    args: PublicFunctions[FnName]["Args"],',
          "    args?: object,",
        ),
      ],
    ])(
      "fails the shape pin when RpcClient's rpc takes %s",
      (_edit, widened) => {
        const original = repositoryText(RPC);

        expect(original.split(VIEW)).toHaveLength(2);
        expect(widened).not.toBe(VIEW);

        const errors = compileNativeFiles({
          [PROBE]: agreement,
          [RPC]: original.replace(VIEW, widened),
        });

        expect(errors.map(({ file, line }) => ({ file, line }))).toEqual([
          { file: PROBE, line: lineOf(agreement, "export const viewShape") },
        ]);
      },
    );

    it("takes the admin and server clients, compiles the three wrappers as written, and refuses each whose declared result is another function's Returns; it does not check which value a wrapper returns", () => {
      const texts = WRAPPERS.map(([file, name]) => wrapperText(file, name));

      expect(texts.every((text) => text.split(DECLARED).length === 2)).toBe(
        true,
      );

      const swapped = texts.map((text) => text.replace(DECLARED, OTHER));

      const beforeSwapped = [
        clientPrelude,
        "export namespace Written {",
        ...texts,
        "}",
        "export namespace Swapped {",
      ].join("\n");

      const source = [beforeSwapped, ...swapped, "}", ""].join("\n");
      const swappedFrom = beforeSwapped.split("\n").length;

      const returns = linesOf(source, "return data;").filter(
        (line) => line > swappedFrom,
      );

      expect(returns).toHaveLength(WRAPPERS.length);
      expect(
        compileNativeFiles({ [PROBE]: source }).map(({ line, code }) => ({
          line,
          code,
        })),
      ).toEqual(returns.map((line) => ({ line, code: 2322 })));
    });
  });
});
