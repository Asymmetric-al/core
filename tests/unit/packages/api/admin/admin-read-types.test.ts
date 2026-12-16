import { describe, expect, it } from "vitest";

import {
  compileVirtualFixture,
  lineRangeForFunction,
} from "../../database/generated-client-fixture";

const FIXTURE = `
import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type { RequestSessionClient } from "../../../../../packages/api/src/shared/request-session-client";
import { rpcArgs } from "@asym/database/types";
import type { Json, Tables } from "@asym/database/types";

type RefundAttemptRow = Tables<"contribution_refund_attempts">;
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;

interface ProviderOutcome {
  provider: "stripe" | "resend" | "twenty" | "platform";
  status: string;
  referenceId?: string | null;
  raw?: Record<string, unknown>;
}

export async function positiveControl(session: RequestSessionClient, admin: AdminSupabaseClient, tenantId: string) {
  const policies = await session
    .from("publication_policies")
    .select("ministry_assignment_id, path, mode, reason, set_at")
    .eq("tenant_id", tenantId)
    .order("set_at", { ascending: false });
  const policiesExact: Equal<
    typeof policies.data,
    { ministry_assignment_id: string; path: string; mode: string; reason: string; set_at: string }[] | null
  > = true;

  const reach = await session
    .from("publication_reach_defaults")
    .select("default_reach, reason, set_at")
    .eq("tenant_id", tenantId)
    .maybeSingle();
  const reachExact: Equal<
    typeof reach.data,
    { default_reach: string; reason: string; set_at: string } | null
  > = true;

  const saved = await session.rpc("set_publication_reach_default", {
    p_tenant_id: tenantId,
    p_default_reach: "listed",
    p_reason: "Listed by default.",
  });
  const savedExact: Equal<typeof saved.data, Json> = true;

  const directory = await session
    .rpc("tenant_member_directory", { p_tenant_id: tenantId })
    .eq("role", "staff")
    .order("display_name", { ascending: true, nullsFirst: false })
    .order("membership_id", { ascending: true })
    .range(0, 49);
  const directoryExact: Equal<
    typeof directory.data,
    | {
        display_name: string;
        email: string;
        is_tenant_admin: boolean;
        membership_id: string;
        profile_id: string;
        role: string;
        staff_role: string;
        updated_at: string;
        user_id: string;
      }[]
    | null
  > = true;

  const loaded = await admin
    .from("contribution_refund_attempts")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("idempotency_key", "key")
    .maybeSingle();
  const loadedExact: Equal<typeof loaded.data, RefundAttemptRow | null> = true;

  const byReference = await admin
    .from("contribution_refund_attempts")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("provider_reference_id", "re_1")
    .maybeSingle();
  const referenceExact: Equal<typeof byReference.data, RefundAttemptRow | null> = true;
  const page = await admin.from("contribution_refund_attempts").select("*").order("id").limit(25);
  const pageExact: Equal<typeof page.data, RefundAttemptRow[] | null> = true;

  const advanced = await admin.rpc(
    "advance_contribution_refund_attempt",
    rpcArgs("advance_contribution_refund_attempt", {
      p_tenant_id: tenantId,
      p_attempt_id: "attempt",
      p_expected_updated_at: "token",
      p_parameters: null,
      p_charge_snapshot: null,
    }),
  );
  const advancedRows: RefundAttemptRow[] | null = advanced.data;

  const finalized = await admin.rpc(
    "finalize_contribution_refund_attempt_locked",
    rpcArgs("finalize_contribution_refund_attempt_locked", {
      p_tenant_id: tenantId,
      p_idempotency_key: "key",
      p_expected_updated_at: "token",
      p_provider_outcome: { provider: "stripe", status: "succeeded" },
      p_recovered: false,
      p_holder_context: null,
      p_provider_reference_id: null,
    }),
  );
  const finalizedRow: RefundAttemptRow | undefined = finalized.data?.[0];
  const finalizedApplied: boolean | undefined = finalized.data?.[0]?.applied;
  const finalizedReason: string | undefined = finalized.data?.[0]?.reason;

  const released = await admin.rpc(
    "release_contribution_refund_claim_locked",
    rpcArgs("release_contribution_refund_claim_locked", {
      p_tenant_id: tenantId,
      p_idempotency_key: "key",
      p_expected_updated_at: "token",
      p_correction_request_id: null,
    }),
  );
  const converged = await admin.rpc(
    "converge_contribution_refund_attempt_locked",
    rpcArgs("converge_contribution_refund_attempt_locked", {
      p_tenant_id: tenantId,
      p_attempt_id: "attempt",
      p_provider_outcome: { provider: "stripe", status: "succeeded" },
      p_correction_id: null,
    }),
  );
  const noted = await admin.rpc("note_contribution_refund_recovery", {
    p_tenant_id: tenantId,
    p_attempt_id: "attempt",
    p_expected_updated_at: "token",
    p_reason: "Check the charge.",
    p_needs_person: true,
  });
  const current = await admin.rpc("contribution_refund_replay_current", {
    p_tenant_id: tenantId,
    p_attempt_id: "attempt",
    p_expected_updated_at: "token",
  });
  const booleansExact: [
    Equal<typeof released.data, boolean | null>,
    Equal<typeof converged.data, boolean | null>,
    Equal<typeof noted.data, boolean | null>,
    Equal<typeof current.data, boolean | null>,
  ] = [true, true, true, true];

  const marked = await admin
    .from("contribution_refund_attempts")
    .update({ updated_at: "token" })
    .eq("tenant_id", tenantId)
    .select("id, tenant_id, donation_id, updated_at, recovery_context")
    .maybeSingle();
  const markedExact: Equal<
    typeof marked.data,
    Pick<RefundAttemptRow, "id" | "tenant_id" | "donation_id" | "updated_at" | "recovery_context"> | null
  > = true;

  return [
    policiesExact,
    reachExact,
    savedExact,
    directoryExact,
    loadedExact,
    referenceExact,
    pageExact,
    advancedRows,
    finalizedRow,
    finalizedApplied,
    finalizedReason,
    booleansExact,
    markedExact,
  ];
}

export async function negPolicyPathAndModeAreText(session: RequestSessionClient, tenantId: string) {
  const { data } = await session
    .from("publication_policies")
    .select("ministry_assignment_id, path, mode, reason, set_at")
    .eq("tenant_id", tenantId);
  const policies: { path: "update" | "profile"; mode: "review" | "automatic" }[] = data ?? [];
  return policies;
}

export async function negPolicyProjection(session: RequestSessionClient) {
  const { data } = await session.from("publication_policies").select("path, mode, reason, set_at");
  const rows: Pick<Tables<"publication_policies">, "ministry_assignment_id" | "path" | "mode" | "reason" | "set_at">[] | null = data;
  return rows;
}

export async function negMarkProjection(admin: AdminSupabaseClient) {
  const { data } = await admin.from("contribution_refund_attempts")
    .update({ updated_at: "token" }).select("id, tenant_id, donation_id, updated_at").maybeSingle();
  const mark: Pick<RefundAttemptRow, "id" | "tenant_id" | "donation_id" | "updated_at" | "recovery_context"> | null = data;
  return mark;
}

export async function negFinalizeApplied(admin: AdminSupabaseClient, tenantId: string) {
  const { data } = await admin.rpc("finalize_contribution_refund_attempt_locked", {
    p_tenant_id: tenantId, p_idempotency_key: "key", p_expected_updated_at: "token",
    p_provider_outcome: { provider: "stripe", status: "succeeded" },
  });
  const applied: string | undefined = data?.[0]?.applied;
  return applied;
}

export async function negReachDefaultIsText(session: RequestSessionClient, tenantId: string) {
  const { data } = await session
    .from("publication_reach_defaults")
    .select("default_reach, reason, set_at")
    .eq("tenant_id", tenantId)
    .maybeSingle();
  const reach: "listed" | "link_only" | undefined = data?.default_reach;
  return reach;
}

export async function negReachProjectionIsChecked(session: RequestSessionClient, tenantId: string) {
  const { data } = await session
    .from("publication_reach_defaults")
    .select("default_reach, reason, set_at, reach_note")
    .eq("tenant_id", tenantId)
    .maybeSingle();
  const row: { default_reach: string; reason: string; set_at: string } | null = data;
  return row;
}

export async function negReachSaveAnswerIsJson(session: RequestSessionClient, tenantId: string) {
  const { data, error } = await session.rpc("set_publication_reach_default", {
    p_tenant_id: tenantId,
    p_default_reach: "listed",
    p_reason: "Listed by default.",
  });
  if (error) {
    throw error;
  }
  const saved: { default_reach: string; set_at: string } = data;
  return saved;
}

export async function negDirectoryClassesAreText(session: RequestSessionClient, tenantId: string) {
  const { data, error } = await session.rpc("tenant_member_directory", {
    p_tenant_id: tenantId,
  });
  if (error) {
    throw error;
  }
  const rows: {
    role: "donor" | "missionary" | "staff";
    staff_role: "finance" | "mobilizer" | "development" | "hr" | "member_care" | null;
  }[] = data;
  return rows;
}

export async function negDirectoryArgumentsAreChecked(session: RequestSessionClient) {
  return await session.rpc("tenant_member_directory", { p_tenant: "tenant" });
}

export async function negRefundStateIsText(admin: AdminSupabaseClient, tenantId: string) {
  const { data } = await admin
    .from("contribution_refund_attempts")
    .select("*")
    .eq("tenant_id", tenantId)
    .maybeSingle();
  const state: "claimed" | "finalized" | undefined = data?.state;
  return state;
}

export async function negRefundRecoveryContextIsJson(admin: AdminSupabaseClient, tenantId: string) {
  const { data } = await admin
    .from("contribution_refund_attempts")
    .select("*")
    .eq("tenant_id", tenantId)
    .maybeSingle();
  const context: { approvalId?: string | null; needsPerson?: boolean } | null | undefined =
    data?.recovery_context;
  return context;
}

export async function negAdvanceAnswersRows(admin: AdminSupabaseClient, tenantId: string) {
  const { data, error } = await admin.rpc("advance_contribution_refund_attempt", {
    p_tenant_id: tenantId,
    p_attempt_id: "attempt",
    p_expected_updated_at: "token",
  });
  if (error) {
    throw error;
  }
  const row: RefundAttemptRow = data;
  return row;
}

export async function negNullArgumentNeedsRpcArgs(admin: AdminSupabaseClient, tenantId: string) {
  return await admin.rpc("release_contribution_refund_claim_locked", {
    p_tenant_id: tenantId,
    p_idempotency_key: "key",
    p_expected_updated_at: "token",
    p_correction_request_id: null,
  });
}

export async function negOutcomeNeedsJsonConversion(admin: AdminSupabaseClient, tenantId: string) {
  const outcome: ProviderOutcome = { provider: "stripe", status: "succeeded" };
  return await admin.rpc("converge_contribution_refund_attempt_locked", {
    p_tenant_id: tenantId,
    p_attempt_id: "attempt",
    p_provider_outcome: outcome,
  });
}
`;

describe("generated types behind the admin reads", () => {
  it("types every admin read and command exactly from the generated schema, and refuses what the parsers stand in for", () => {
    const { diagnostics, sourceFile } = compileVirtualFixture(
      FIXTURE,
      "tests/unit/packages/api/admin/__admin_read_types_fixture__.ts",
    );

    const within = (name: string) => {
      const { startLine, endLine } = lineRangeForFunction(sourceFile, name);

      return diagnostics.filter(
        ({ line }) => line >= startLine && line <= endLine,
      );
    };

    expect(within("positiveControl")).toStrictEqual([]);

    const negatives: [string, number, string][] = [
      [
        "negPolicyPathAndModeAreText",
        2322,
        `Type 'string' is not assignable to type '"update" | "profile"'.`,
      ],
      [
        "negPolicyProjection",
        2322,
        "Property 'ministry_assignment_id' is missing",
      ],
      ["negMarkProjection", 2322, "Property 'recovery_context' is missing"],
      [
        "negFinalizeApplied",
        2322,
        "Type 'boolean | undefined' is not assignable to type 'string | undefined'.",
      ],
      [
        "negReachDefaultIsText",
        2322,
        `Type 'string' is not assignable to type '"listed" | "link_only" | undefined'.`,
      ],
      [
        "negReachProjectionIsChecked",
        2322,
        "column 'reach_note' does not exist on 'publication_reach_defaults'.",
      ],
      [
        "negReachSaveAnswerIsJson",
        2322,
        "Type 'Json' is not assignable to type '{ default_reach: string; set_at: string; }'.",
      ],
      [
        "negDirectoryClassesAreText",
        2322,
        `role: "donor" | "missionary" | "staff"`,
      ],
      [
        "negDirectoryArgumentsAreChecked",
        2353,
        "'p_tenant' does not exist in type",
      ],
      [
        "negRefundStateIsText",
        2322,
        `Type 'string' is not assignable to type '"claimed" | "finalized" | undefined'.`,
      ],
      [
        "negRefundRecoveryContextIsJson",
        2322,
        "Type 'string' has no properties in common with type '{ approvalId?: string | null | undefined; needsPerson?: boolean | undefined; }'.",
      ],
      [
        "negAdvanceAnswersRows",
        2740,
        "is missing the following properties from type",
      ],
      [
        "negNullArgumentNeedsRpcArgs",
        2322,
        "Type 'null' is not assignable to type 'string | undefined'.",
      ],
      [
        "negOutcomeNeedsJsonConversion",
        2322,
        "Type 'ProviderOutcome' is not assignable to type 'Json'.",
      ],
    ];

    for (const [name, code, cause] of negatives) {
      expect(
        within(name).map((diag) => ({
          name,
          code: diag.code,
          causeNamed: diag.message.includes(cause),
        })),
      ).toStrictEqual([{ name, code, causeNamed: true }]);
    }

    const placed = new Set(
      ["positiveControl", ...negatives.map(([name]) => name)].flatMap((name) =>
        within(name),
      ),
    );

    expect(diagnostics.filter((diag) => !placed.has(diag))).toStrictEqual([]);
  }, 120_000);
});
