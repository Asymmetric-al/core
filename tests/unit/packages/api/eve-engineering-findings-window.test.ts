import { loadEveEngineeringMonitorAdminView } from "@asym/api/eve/engineering-monitors";
import { describe, expect, it } from "vitest";

import {
  createFakeSupabaseClient,
  postgrestRequestUrl,
} from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { strictTableClient } from "../../../../packages/api/tests/fixtures/strict-table-client";

const TENANT = "00000000-0000-4000-8000-00000000000a";
const OTHER = "00000000-0000-4000-8000-00000000000b";
const NOW = Date.parse("2026-12-05T12:00:00.000Z");

function finding(index: number, tenant = TENANT, minutesAgo = index) {
  const observed = new Date(NOW - minutesAgo * 60_000).toISOString();
  const serial = String(index).padStart(12, "0");
  const id = `00000000-0000-4000-${tenant === TENANT ? "8000" : "9000"}-${serial}`;

  return {
    id,
    tenant_id: tenant,
    monitor_id: "ci",
    run_id: id,
    signal_type: "ci_failure",
    target_id: tenant === TENANT ? `check-${index}` : `other-${index}`,
    target_revision: "abc123",
    first_observed_at: observed,
    last_observed_at: observed,
    severity: "high",
    status: "open",
    dedupe_key: `dedupe-${index}`,
    policy_version: 1,
    safe_evidence: {},
    decision_summary: `ci_failure observed for check-${index}.`,
    observation_count: 1,
  };
}

type FindingRow = ReturnType<typeof finding>;

function sessionOver(rows: readonly FindingRow[]) {
  const tables = strictTableClient({ eve_engineering_findings: rows });

  return createFakeSupabaseClient(async (input, init) => {
    const { pathname, searchParams } = postgrestRequestUrl(input);
    const table = pathname.slice("/rest/v1/".length);

    if (table !== "eve_engineering_findings") {
      return Response.json([]);
    }

    const counted = new Headers(init?.headers)
      .get("prefer")
      ?.includes("count=exact");

    const query = tables
      .from(table)
      .select(
        searchParams.get("select") ?? "*",
        counted ? { count: "exact" } : undefined,
      );

    const offset = Number(searchParams.get("offset") ?? 0);
    const limit = Number(searchParams.get("limit") ?? Infinity);

    for (const [column, term] of searchParams) {
      if (column === "order") {
        for (const sort of term.split(",")) {
          const [field = "", direction] = sort.split(".");
          query.order(field, { ascending: direction !== "desc" });
        }
      } else if (term.startsWith("eq.")) {
        query.eq(column, term.slice(3));
      } else if (!["select", "offset", "limit"].includes(column)) {
        throw new Error(`Unsupported findings filter ${column}`);
      }
    }

    const { data, count } = await query.range(offset, offset + limit - 1);

    if (count === undefined) {
      return Response.json(data);
    }

    if (offset > count) {
      return Response.json(
        {
          code: "PGRST103",
          details: `An offset of ${offset} was requested, but there are only ${count} rows.`,
          hint: null,
          message: "Requested range not satisfiable",
        },
        { status: 416, headers: { "content-range": `*/${count}` } },
      );
    }

    const last = Math.min(offset + limit, count) - 1;

    return Response.json(data, {
      headers: {
        "content-range": `${last < offset ? "*" : `${offset}-${last}`}/${count}`,
      },
    });
  });
}

const twoTenants = [
  ...Array.from({ length: 60 }, (_, index) => finding(index, OTHER, -index)),
  ...Array.from({ length: 52 }, (_, index) => finding(index)),
];

describe("Eve engineering findings window (ISM-47)", () => {
  it("reads the tenant's 50 most recently observed findings and counts all of them, never another tenant's", async () => {
    const view = await loadEveEngineeringMonitorAdminView({
      sessionClient: sessionOver(twoTenants),
      tenantId: TENANT,
    });

    expect(view.findings.map((row) => row.targetId)).toEqual(
      Array.from({ length: 50 }, (_, index) => `check-${index}`),
    );
    expect(view.findingsOffset).toBe(0);
    expect(view.findingsTotal).toBe(52);
  });

  it("reads the older findings at an offset", async () => {
    const view = await loadEveEngineeringMonitorAdminView({
      findingsOffset: 50,
      sessionClient: sessionOver(twoTenants),
      tenantId: TENANT,
    });

    expect(view.findings.map((row) => row.targetId)).toEqual([
      "check-50",
      "check-51",
    ]);
    expect(view.findingsOffset).toBe(50);
    expect(view.findingsTotal).toBe(52);
  });

  it("orders findings observed at the same moment by ID, so no page repeats or skips one", async () => {
    const view = await loadEveEngineeringMonitorAdminView({
      findingsOffset: 50,
      sessionClient: sessionOver(
        Array.from({ length: 52 }, (_, index) => finding(index, TENANT, 0)),
      ),
      tenantId: TENANT,
    });

    expect(view.findings.map((row) => row.targetId)).toEqual([
      "check-1",
      "check-0",
    ]);
  });

  it("answers an offset past the end with an empty page and the true total, not another page's findings", async () => {
    const view = await loadEveEngineeringMonitorAdminView({
      findingsOffset: 100,
      sessionClient: sessionOver(twoTenants),
      tenantId: TENANT,
    });

    expect(view.findings).toEqual([]);
    expect(view.findingsOffset).toBe(100);
    expect(view.findingsTotal).toBe(52);
  });
});
