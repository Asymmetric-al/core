import { describe, expect, it } from "vitest";

import { sqlArgumentRules } from "../../../../scripts/db/sql-argument-rules.mts";
import { acceptSqlNullArguments } from "../../../../scripts/db/sql-null-arguments.mts";
import {
  compileNativeFiles,
  functionLines,
  lineOf,
  repositoryText,
} from "./rpc-args-compiler-fixture";

const PROBE = "tests/unit/packages/database/rpc-args-probe.virtual.ts";
const RPC = "packages/database/types/rpc.ts";
const GENERATED = "packages/database/types/supabase.generated.ts";

const tenantRequiredForEve = [
  "create_eve_admin_memory",
  "update_eve_admin_memory",
  "delete_eve_admin_memory",
  "set_eve_admin_memory_auto_save",
  "set_eve_kill_switch_for_operator",
];

const imports = `
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type { ServerSupabaseClient } from "@asym/database/supabase/server";
import type { Database } from "@asym/database/types";
import { rpcArgs } from "@asym/database/types";
import type { SupabaseClient } from "@supabase/supabase-js";

type Same<A, B> =
  (<G>() => G extends A ? 1 : 2) extends <G>() => G extends B ? 1 : 2
    ? true
    : false;
type Fns = Database["public"]["Functions"];
`;

const at = (source: string, marker: string) => lineOf(source, marker);

const literalUnion = (names: readonly string[]) =>
  names.map((name) => JSON.stringify(name)).join(" | ");

const tenantKey = `
type TenantKey<A> = Extract<
  keyof A,
  \`\${string}_tenant_id\` | "p_tenant" | "target_tenant"
>;
`;

describe("SQL function arguments in the Database type the typed clients take", () => {
  it("is the generator's output under the committed rules: applying them again changes nothing", () => {
    const committed = repositoryText(GENERATED);

    expect(acceptSqlNullArguments(committed, sqlArgumentRules)).toBe(committed);
  });

  it("lists only functions where a null tenant has an intended meaning", () => {
    const listed = sqlArgumentRules.tenantArgumentsAcceptingNull;

    expect(listed.map((entry) => entry.function)).toEqual([
      "activate_eve_model_policy",
      "apply_eve_model_budget_override",
      "check_staff_session",
      "claim_media_generation_purges",
      "claim_media_staging_sweeps",
      "create_eve_model_policy_draft",
      "evaluate_eve_model_policy_draft",
      "fail_abandoned_media_uploads",
      "rollback_eve_model_policy",
      "set_eve_kill_switch",
    ]);
    expect(listed.every((entry) => entry.nullTenant === "intended")).toBe(true);
    expect(listed.every((entry) => entry.meaning.length > 0)).toBe(true);
  });

  describe("under the native compiler", () => {
    const compileProbe = (body: string) => {
      const source = `${imports}\n${body}`;

      return { source, errors: compileNativeFiles({ [PROBE]: source }) };
    };

    it("accepts null for an argument that is not a tenant id on every typed client, because Postgres cannot declare a function argument NOT NULL", () => {
      const { errors } = compileProbe(`
export async function acceptsNull(
  admin: AdminSupabaseClient,
  server: ServerSupabaseClient,
  client: SupabaseClient<Database>,
) {
  await admin.rpc("activate_domain", { p_host: null, p_tenant_id: "tenant" });
  await server.rpc(
    "activate_domain",
    rpcArgs("activate_domain", { p_host: null, p_tenant_id: "tenant" }),
  );
  await client.rpc("acquire_workflow_work_claim", {
    p_claimed_by: null,
    p_subject_id: null,
    p_subject_type: null,
    p_tenant_id: "tenant",
    p_ttl_seconds: null,
  });
  await client.rpc(
    "acquire_workflow_work_claim",
    rpcArgs("acquire_workflow_work_claim", {
      p_claimed_by: "worker",
      p_subject_id: "subject",
      p_subject_type: "donation",
      p_tenant_id: "tenant",
    }),
  );
}
`);

      expect(errors).toEqual([]);
    });

    it("keeps optional marks, returns, overloads and argument-free functions as the CLI wrote them", () => {
      const { errors } = compileProbe(`
export const argumentFree: Same<
  Fns["admin_workflow_run_summaries"]["Args"],
  Record<PropertyKey, never>
> = true;
export const optionalMarks: Same<
  Fns["acquire_workflow_work_claim"]["Args"],
  {
    p_claimed_by: string | null;
    p_subject_id: string | null;
    p_subject_type: string | null;
    p_tenant_id: string;
    p_ttl_seconds?: number | null;
  }
> = true;
export const returns: Same<
  Fns["website_recheck_page"]["Returns"],
  {
    digest: string;
    generation: string;
    host: string;
    observed_at: string;
    record_name: string;
  }[]
> = true;
type HasReceiptDecision<T> = T extends {
  Args: { p_expected_receipt_decision: unknown };
}
  ? true
  : false;
export const overloads: Same<
  HasReceiptDecision<Fns["apply_contribution_adjustment_locked"]>,
  boolean
> = true;
`);

      expect(errors).toEqual([]);
    });

    it("rejects a wrong value type, a missing required key, an extra key, an unknown function name, undefined for a required key and text for a number", () => {
      const { source, errors } = compileProbe(`
export function rejected() {
  const wrongValueType = rpcArgs("activate_domain", { p_host: 1, p_tenant_id: "tenant" });
  const missingRequiredKey = rpcArgs("activate_domain", { p_host: "host" });
  const extraKey = rpcArgs("activate_domain", { p_host: "host", p_tenant_id: "tenant", p_other: 1 });
  const unknownName = rpcArgs("no_such_function", {});
  const undefinedRequired = rpcArgs("activate_domain", { p_host: undefined, p_tenant_id: "tenant" });
  const textForNumber = rpcArgs("acquire_workflow_work_claim", { p_claimed_by: "worker", p_subject_id: "subject", p_subject_type: "donation", p_tenant_id: "tenant", p_ttl_seconds: "60" });

  return [wrongValueType, missingRequiredKey, extraKey, unknownName, undefinedRequired, textForNumber];
}
`);

      const refusals = [
        [
          "const wrongValueType",
          2322,
          /Type 'number' is not assignable to type 'string/,
        ],
        ["const missingRequiredKey", 2741, /Property 'p_tenant_id' is missing/],
        ["const extraKey", 2353, /'p_other' does not exist/],
        ["const unknownName", 2345, /"no_such_function"/],
        ["const undefinedRequired", 2322, /Type 'undefined' is not assignable/],
        [
          "const textForNumber",
          2322,
          /Type 'string' is not assignable to type 'number/,
        ],
      ] satisfies [string, number, RegExp][];

      expect(
        errors.map(({ line, code, message }) => {
          const refusal = refusals.find(
            ([marker]) => at(source, marker) === line,
          );

          return refusal
            ? {
                marker: refusal[0],
                code,
                refused: refusal[2].test(message),
              }
            : { marker: line, code, refused: false };
        }),
      ).toEqual(
        refusals.map(([marker, code]) => ({ marker, code, refused: true })),
      );
    });

    it("keeps a tenant id non-null in every function that is not listed and accepts null only in the listed ones", () => {
      const { tenantIds, tenantArgumentsAcceptingNull } = sqlArgumentRules;

      expect({
        suffix: tenantIds.suffix,
        otherNames: tenantIds.otherNames.map((other) => other.name),
      }).toEqual({
        suffix: "_tenant_id",
        otherNames: ["p_tenant", "target_tenant"],
      });

      const { source, errors } = compileProbe(`
export async function tenants(
  admin: AdminSupabaseClient,
  client: SupabaseClient<Database>,
) {
  const unlistedNullTenant = rpcArgs("activate_domain", { p_host: "host", p_tenant_id: null });
  const unlistedNullTenantOnTheClient = await admin.rpc("activate_domain", { p_host: "host", p_tenant_id: null });
  await client.rpc("check_staff_session", { p_tenant_id: null, p_touch: false });
  await admin.rpc("claim_media_staging_sweeps", {
    p_disposable_tenant_id: null,
    p_fencing_token: "token",
    p_limit: 1,
  });

  return [unlistedNullTenant, unlistedNullTenantOnTheClient];
}

${tenantRequiredForEve
  .map(
    (name) =>
      `export const ${name}: Fns["${name}"]["Args"]["p_tenant_id"] = null;`,
  )
  .join("\n")}

${tenantKey}
type AcceptsNullTenant<A> = A extends unknown
  ? true extends { [K in TenantKey<A>]: null extends A[K] ? true : false }[TenantKey<A>]
    ? true
    : false
  : never;
type Accepting = {
  [F in keyof Fns]: true extends AcceptsNullTenant<Fns[F]["Args"]> ? F : never;
}[keyof Fns];
export const exactlyTheListedFunctions: Same<
  Accepting,
  ${literalUnion(tenantArgumentsAcceptingNull.map((entry) => entry.function))}
> = true;
`);

      expect(errors.map(({ line, code }) => ({ line, code }))).toEqual([
        { line: at(source, "const unlistedNullTenant ="), code: 2322 },
        { line: at(source, "const unlistedNullTenantOnTheClient"), code: 2322 },
        ...tenantRequiredForEve.map((name) => ({
          line: at(source, `const ${name}:`),
          code: 2322,
        })),
      ]);
    });

    it("knows every argument name that mentions a tenant, so a new one fails here until it is decided as a tenant id or not", () => {
      const { errors } = compileProbe(`
type LiteralKey<K> = K extends string ? (string extends K ? never : K) : never;
type ArgumentName = {
  [F in keyof Fns]: Fns[F]["Args"] extends infer A
    ? A extends unknown
      ? LiteralKey<keyof A>
      : never
    : never;
}[keyof Fns];
export const everyTenantNameIsDecided: Same<
  Extract<ArgumentName, \`\${string}tenant\${string}\`>,
  | "p_tenant_id"
  | "p_expected_tenant_id"
  | "p_disposable_tenant_id"
  | "p_tenant"
  | "target_tenant"
  | "p_is_tenant_admin"
  | "p_tenant_admin"
> = true;
`);

      expect(errors).toEqual([]);
    });

    it("knows every argument name that mentions an organization, so a tenant id under such a name fails here until it is renamed as a tenant id or decided not to be one", () => {
      const probe = (pattern: string, expected: string) => `
type LiteralKey<K> = K extends string ? (string extends K ? never : K) : never;
type MatchingKey<A> = Extract<LiteralKey<keyof A>, \`\${string}${pattern}\${string}\`>;
type OrganizationArguments = {
  [F in keyof Fns]: Fns[F]["Args"] extends infer A
    ? A extends unknown
      ? \`\${F & string}.\${MatchingKey<A>}\`
      : never
    : never;
}[keyof Fns];
export const everyOrganizationNameIsDecided: Same<
  OrganizationArguments,
  ${expected}
> = true;
`;

      expect(
        compileProbe(
          probe(
            "org",
            literalUnion([
              "add_crm_organization_contact.p_organization_id",
              "create_crm_organization.p_organization",
              "crm_party_facets.p_org_type",
              "set_crm_party_kind.p_org_type",
              "update_crm_organization.p_organization_id",
            ]),
          ),
        ).errors,
      ).toEqual([]);
      expect(compileProbe(probe("host", "never")).errors).not.toEqual([]);
    });

    it("finds no argument typed any or unknown, member by member, so a hand edit of a single argument fails here", () => {
      const probe = (expected: string) => `
import type { Database } from "@asym/database/types";

type Same<A, B> =
  (<G>() => G extends A ? 1 : 2) extends <G>() => G extends B ? 1 : 2
    ? true
    : false;
type Fns = Database["public"]["Functions"];
type UncheckedArgument = {
  [F in keyof Fns]: Fns[F]["Args"] extends infer A
    ? A extends unknown
      ? unknown extends A
        ? \`\${F & string}\`
        : {
            [K in keyof A]-?: unknown extends A[K]
              ? \`\${F & string}.\${K & string}\`
              : never;
          }[keyof A]
      : never
    : never;
}[keyof Fns];
export const uncheckedArguments: Same<UncheckedArgument, ${expected}> = true;
`;

      const committed = repositoryText(GENERATED);

      const edited = committed
        .replace(
          "activate_domain: {\n        Args: { p_host: string | null;",
          "activate_domain: {\n        Args: { p_host: unknown;",
        )
        .replace(
          "acquire_workflow_work_claim: {\n        Args: {\n          p_claimed_by: string | null;",
          "acquire_workflow_work_claim: {\n        Args: {\n          p_claimed_by: any;",
        );

      expect(edited).toContain("Args: { p_host: unknown;");
      expect(edited).toContain("p_claimed_by: any;");
      expect(compileNativeFiles({ [PROBE]: probe("never") })).toEqual([]);
      expect(
        compileNativeFiles({
          [PROBE]: probe(
            '"activate_domain.p_host" | "acquire_workflow_work_claim.p_claimed_by"',
          ),
          [GENERATED]: edited,
        }),
      ).toEqual([]);
    });

    it("finds no optional tenant id but the three sweeps', so a hand edit that makes one optional fails here", () => {
      const { errors } = compileProbe(`
${tenantKey}
type OptionalTenantId = {
  [F in keyof Fns]: Fns[F]["Args"] extends infer A
    ? A extends unknown
      ? {
          [K in TenantKey<A>]-?: {} extends Pick<A, K>
            ? \`\${F & string}.\${K & string}\`
            : never;
        }[TenantKey<A>]
      : never
    : never;
}[keyof Fns];
export const onlyTheSweepsHaveAnOptionalTenantId: Same<
  OptionalTenantId,
  | "claim_media_generation_purges.p_disposable_tenant_id"
  | "claim_media_staging_sweeps.p_disposable_tenant_id"
  | "fail_abandoned_media_uploads.p_disposable_tenant_id"
> = true;
`);

      expect(errors).toEqual([]);
    });

    it("accepts a decimal string for the two bigint arguments without a per-call conversion, because a JavaScript number cannot hold a bigint above 2^53", () => {
      const { source, errors } = compileProbe(`
export async function bigints(admin: AdminSupabaseClient) {
  await admin.rpc(
    "website_recheck_page",
    rpcArgs("website_recheck_page", { p_after: "9007199254740993" }),
  );
  await admin.rpc("record_website_recheck", {
    p_control: true,
    p_expires_at: null,
    p_generation: "9007199254740993",
    p_https: true,
    p_observed_at: "2026-12-14T00:00:00Z",
    p_refusals: false,
    p_registration: "unknown",
  });
  const perCallConversion = rpcArgs<"website_recheck_page", "p_after">("website_recheck_page", { p_after: "1" });

  return perCallConversion;
}
`);

      expect(errors.map(({ line, code }) => ({ line, code }))).toEqual([
        { line: at(source, "const perCallConversion"), code: 2558 },
      ]);
    });

    it("carries the null through the generated type, so an argument passed as null cannot be read as a string", () => {
      const { source, errors } = compileProbe(`
export const host: string = rpcArgs("activate_domain", { p_host: null, p_tenant_id: "tenant" }).p_host;
`);

      expect(errors.map(({ line, code }) => ({ line, code }))).toEqual([
        { line: at(source, "export const host"), code: 2322 },
      ]);
    });

    it("takes and returns the function's own Args, overloads included, so a key only one overload has passes through the helper", () => {
      const { errors } = compileProbe(`
type Overloaded = "apply_contribution_adjustment_locked";
export const plainParameter: Same<
  Parameters<typeof rpcArgs<"activate_domain">>[1],
  Fns["activate_domain"]["Args"]
> = true;
export const plainResult: Same<
  ReturnType<typeof rpcArgs<"activate_domain">>,
  Fns["activate_domain"]["Args"]
> = true;
export const overloadedParameter: Same<
  Parameters<typeof rpcArgs<Overloaded>>[1],
  Fns[Overloaded]["Args"]
> = true;
export const overloadedResult: Same<
  ReturnType<typeof rpcArgs<Overloaded>>,
  Fns[Overloaded]["Args"]
> = true;
export const variantOnlyKey = rpcArgs("apply_contribution_adjustment_locked", {
  p_actor_profile_id: "actor",
  p_adjustment_type: "amount",
  p_base_revision: "revision",
  p_confirmed_receipt_delivery: null,
  p_correction_request_id: null,
  p_decider_profile_id: null,
  p_decision_reason: null,
  p_donation_id: "donation",
  p_effective_values: null,
  p_expected_receipt_decision: "keep",
  p_idempotency_key: "key",
  p_reason: "reason",
  p_source_surface: "admin",
  p_tenant_id: "tenant",
});
`);

      expect(errors).toEqual([]);
    });

    it("names the function's own Args RpcArgs and no longer exports NullableRpcArgs, which added no null", () => {
      const { source, errors } = compileProbe(`
import type { NullableRpcArgs, RpcArgs } from "@asym/database/types";

type Overloaded = "apply_contribution_adjustment_locked";
export const plain: Same<
  RpcArgs<"activate_domain">,
  Fns["activate_domain"]["Args"]
> = true;
export const overloaded: Same<RpcArgs<Overloaded>, Fns[Overloaded]["Args"]> =
  true;
export type Gone = NullableRpcArgs<"activate_domain">;
`);

      expect(errors.map(({ line, code }) => ({ line, code }))).toEqual([
        { line: at(source, "import type { NullableRpcArgs"), code: 2305 },
      ]);
    });

    it("checks the helper's body against its result: a body of return {} does not compile", () => {
      const original = repositoryText(RPC);

      const { start, end, bodyStart, bodyEnd } = functionLines(
        original,
        "rpcArgs",
      );

      const emptied = `${original.slice(0, bodyStart)}{\n  return {};\n}${original.slice(bodyEnd)}`;
      const probe = `${imports}\nexport const used = rpcArgs("activate_domain", { p_host: "host", p_tenant_id: "tenant" });\n`;

      expect(compileNativeFiles({ [PROBE]: probe, [RPC]: original })).toEqual(
        [],
      );

      const errors = compileNativeFiles({ [PROBE]: probe, [RPC]: emptied });

      expect(errors.length).toBeGreaterThan(0);
      expect(
        errors.every(
          (error) =>
            error.file === RPC && error.line >= start && error.line <= end,
        ),
      ).toBe(true);
    });

    it("offers no partial-argument helper, and the argument types the tenant guard sends require every key its SQL function requires", () => {
      const { source, errors } = compileProbe(`
import { partialRpcArgs } from "@asym/database/types";

export const shortAcquire: Fns["acquire_workflow_work_claim"]["Args"] = { p_subject_type: "donation", p_tenant_id: "tenant" };
export const shortRelease: Fns["release_workflow_work_claim"]["Args"] = { p_tenant_id: "tenant" };
export const helper = partialRpcArgs;
`);

      expect(errors.map(({ line, code }) => ({ line, code }))).toEqual([
        { line: at(source, "import { partialRpcArgs }"), code: 2305 },
        { line: at(source, "export const shortAcquire"), code: 2739 },
        { line: at(source, "export const shortRelease"), code: 2741 },
      ]);
    });
  });
});
