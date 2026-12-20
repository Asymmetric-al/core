import { z } from "zod";
import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
  parsePostgrestJsonBody,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { describe, expect, it, vi } from "vitest";

import {
  loadEveGovernanceAdminView,
  loadEveGovernanceSnapshot,
  recordEveGovernanceDecision,
} from "../../../../packages/api/src/eve/governance/store";
import { createClearedEveKillSwitchState } from "../../../../packages/api/src/eve/governance/types";
import { strictTableClient } from "../../../../packages/api/tests/fixtures/strict-table-client";

function createReadClient(input: {
  state: typeof persistedState | null;
  runs?: {
    id: string;
    tenant_id: string;
    action: string;
    target: null;
    governance_decision: string;
    decision_reason: string;
    status: string;
    updated_at: string;
  }[];
}) {
  const state = strictTableClient({
    eve_governance_state:
      input.state === null ? [] : [{ id: "global", ...input.state }],
  });

  const runs = strictTableClient({ eve_run_summaries: input.runs ?? [] });

  return createFakeSupabaseClient(async (request) => {
    const { pathname, searchParams } = postgrestRequestUrl(request);
    const table = pathname.replace("/rest/v1/", "");
    const tables = table === "eve_governance_state" ? state : runs;

    const query = tables
      .from(table)
      .select(z.string().parse(searchParams.get("select")));

    if (table === "eve_governance_state") {
      query.eq(
        "id",
        z.string().startsWith("eq.").parse(searchParams.get("id")).slice(3),
      );
    } else {
      const tenant = z
        .string()
        .startsWith("eq.")
        .parse(searchParams.get("tenant_id"))
        .slice(3);

      const order = z
        .enum(["updated_at.asc", "updated_at.desc"])
        .parse(searchParams.get("order"));

      query
        .eq("tenant_id", tenant)
        .order("updated_at", { ascending: order.endsWith(".asc") })
        .limit(
          z.coerce.number().int().positive().parse(searchParams.get("limit")),
        );
    }

    const result = await query;

    return Response.json(result.data);
  });
}

const TENANT = "00000000-0000-4000-8000-00000000000a";

const persistedState = {
  release_enabled: false,
  emergency_off: false,
  kill_switch_state: createClearedEveKillSwitchState(),
  policy_status: "not_configured",
  policy_summary: null,
  state_version: 1,
  updated_at: "2026-07-17T00:00:00.000Z",
};

describe("Eve governance store", () => {
  it("maps the persisted singleton into the kernel snapshot", async () => {
    const client = createReadClient({ state: persistedState });

    await expect(
      loadEveGovernanceSnapshot({ supabaseAdmin: client }),
    ).resolves.toEqual({
      source: "persisted",
      releaseEnabled: false,
      emergencyOff: false,
      killSwitchState: createClearedEveKillSwitchState(),
      policyStatus: "not_configured",
      stateVersion: 1,
      updatedAt: "2026-07-17T00:00:00.000Z",
    });
  });

  it("projects a missing singleton as visibly fail-closed", async () => {
    const client = createReadClient({ state: null });

    const view = await loadEveGovernanceAdminView({
      supabaseAdmin: client,
      tenantId: TENANT,
    });

    expect(view.system).toEqual(
      expect.objectContaining({
        source: "missing",
        releaseEnabled: false,
        emergencyOff: false,
        policyStatus: "not_configured",
      }),
    );
    expect(Object.values(view.system.killSwitchState)).toEqual(
      Array.from({ length: 8 }, () => true),
    );
    expect(view.recentRuns).toEqual([]);
  });

  it("AL-2681 late finding 18: the view, read from two organizations' runs, shows the caller's organization's runs alone, newest first, at most twenty", async () => {
    const OTHER = "00000000-0000-4000-8000-00000000000b";

    const run = (n: number, tenant: string, day: number) => ({
      id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
      tenant_id: tenant,
      action: "github.review",
      target: null,
      governance_decision: "allowed",
      decision_reason: "governance_allowed",
      status: "completed",
      updated_at: `2026-11-${String(day).padStart(2, "0")}T00:00:00.000Z`,
    });

    const own = Array.from({ length: 22 }, (_, i) => run(i + 1, TENANT, i + 1));

    const client = createReadClient({
      state: persistedState,
      runs: [...own, run(99, OTHER, 30)],
    });

    const view = await loadEveGovernanceAdminView({
      supabaseAdmin: client,
      tenantId: TENANT,
    });

    expect(view.recentRuns.map((summary) => summary.id)).toEqual(
      own
        .slice(2)
        .reverse()
        .map((row) => row.id),
    );
  });

  it("upserts decision summaries by run id", async () => {
    const upsert = vi.fn();

    const client = createFakeSupabaseClient(async (request, init) => {
      const { pathname, searchParams } = postgrestRequestUrl(request);
      const preferences = new Headers(init?.headers).get("prefer")?.split(",");

      if (
        pathname !== "/rest/v1/eve_run_summaries" ||
        init?.method !== "POST" ||
        !preferences?.includes("resolution=merge-duplicates")
      ) {
        throw new Error("Expected an Eve run summary upsert");
      }

      upsert(
        await parsePostgrestJsonBody(init, z.record(z.string(), z.json())),
        { onConflict: searchParams.get("on_conflict") },
      );

      return new Response(null, { status: 201 });
    });

    await recordEveGovernanceDecision({
      supabaseAdmin: client,
      record: {
        id: "59a8f7b5-d745-4ae6-97aa-c02c6d55cd32",
        action: "github.review",
        target: "Asymmetric-al/core#999",
        decision: "blocked",
        reason: "release_disabled",
        status: "skipped",
        stateVersion: 1,
      },
    });

    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "59a8f7b5-d745-4ae6-97aa-c02c6d55cd32",
        governance_decision: "blocked",
        decision_reason: "release_disabled",
        status: "skipped",
      }),
      { onConflict: "id" },
    );
  });
});
