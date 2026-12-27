import { runWithOperationResources } from "../../../../packages/api/src/shared/with-operation";
import { createAuditLogger } from "@asym/lib/audit/logger";
import { afterEach, assert, expect, test, vi } from "vitest";
import type { Database } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { NextRequest } from "next/server";

import { loadFieldPolicies } from "../../../../packages/api/src/field-policies/reader";
import { resolveProjection } from "../../../../packages/api/src/projection";
import { createRequestSessionClient } from "../../../../packages/api/src/shared/request-session-client";
import { fixture } from "../../packages/api/projection/fixtures";
import { serializeAdminCrmReportCsv } from "../../../../packages/api/src/admin/crm/reports/export-projection";
import { reportGroupRevision } from "../../../../packages/api/src/admin/crm/reports/report-revision";
import { GET as exportReport } from "../../../../packages/api/src/admin/crm/reports/export";

vi.hoisted(() => {
  const key = process.env.FIELD_POLICY_IT_ANON_KEY;

  vi.stubEnv(
    "NEXT_PUBLIC_SUPABASE_URL",
    process.env.FIELD_POLICY_IT_SUPABASE_URL,
  );
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", key);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", key);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", undefined);
});

const privilegedAccess = vi.fn(() => {
  throw new Error("Unexpected privileged client");
});

afterEach(() => {
  if (privilegedAccess.mock.calls.length) {
    throw new Error("Unexpected privileged access");
  }
});

const url = process.env.FIELD_POLICY_IT_SUPABASE_URL;

test.skipIf(!url && process.env.FIELD_POLICY_IT_REQUIRED !== "1")(
  "a signed-in caller gets only classified fields; the same token without scope gets none",
  async () => {
    if (!url || !["localhost", "127.0.0.1"].includes(new URL(url).hostname)) {
      throw new Error("Requires a disposable loopback Supabase stack");
    }

    const key = process.env.FIELD_POLICY_IT_ANON_KEY;

    if (!key) {
      throw new Error("Missing local public API key");
    }

    const session = createClient<Database>(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data, error } = await session.auth.signInWithPassword({
      email: "demo-owner@givehope.test",
      password: "demo-password",
    });

    expect(error).toBeNull();

    const { data: assignments, error: rpcError } = await session.rpc(
      "current_user_assignments",
    );

    expect(rpcError).toBeNull();

    assert.isNotNull(assignments);
    const staff = assignments.find((entry) => entry.role === "staff");

    expect(staff).toBeTruthy();
    assert.isDefined(staff);
    assert.isNotNull(data.session);
    assert.isNotNull(data.user);

    const request = new Request(url, {
      headers: { Authorization: `Bearer ${data.session.access_token}` },
    });

    try {
      const unassignedTenant = crypto.randomUUID();
      expect(assignments.map((entry) => entry.tenant_id)).not.toContain(
        unassignedTenant,
      );

      const exportRequest = new NextRequest(
        new URL("/api/admin/crm/reports/export", url),
        {
          headers: {
            authorization: `Bearer ${data.session.access_token}`,
            "sec-fetch-site": "same-origin",
            "x-asym-role-class": "staff",
            "x-asym-tenant": unassignedTenant,
            "x-asym-assignment": staff.id,
          },
        },
      );

      const auditFactory = vi.fn(createAuditLogger);

      const refused = await runWithOperationResources(
        { createAuditLogger: auditFactory, getAdminClient: privilegedAccess },
        () => exportReport(exportRequest),
      );

      expect(refused.status).toBe(401);
      expect(refused.headers.has("x-asym-scope-refused")).toBe(true);
      expect(privilegedAccess).not.toHaveBeenCalled();
      expect(auditFactory).not.toHaveBeenCalled();

      const scopedReports: string[] = [];

      for (const scope of [
        null,
        { tenantId: staff.tenant_id, assignmentId: staff.id },
      ]) {
        const sessionClient = await createRequestSessionClient(request, scope);
        const model = fixture("missionary", "donations");

        const policies = await loadFieldPolicies({
          sessionClient,
          surface: model.surface,
          recordType: model.recordType,
        });

        expect(policies.get("amount")?.visible ?? false).toBe(Boolean(scope));

        if (scope) {
          const reportPolicies = await loadFieldPolicies({
            sessionClient,
            surface: "mission_control",
            recordType: "crm_report_groups",
          });

          const row = {
            id: "fund",
            label: "Local relief",
            amountCents: 4700,
            amounts: [
              {
                currency: "USD",
                amountCents: 4700,
                giftCount: 1,
                donorCount: 1,
                lastGiftAt: null,
              },
            ],
            donorCount: 1,
            giftCount: 1,
            lastGiftAt: null,
            metadata: {},
            status: null,
          };

          const completeness = {
            complete: true,
            donationLimit: 100,
            includedGiftCount: 1,
          };

          const { csv } = serializeAdminCrmReportCsv(
            {
              slice: "funds",
              search: null,
              rows: [
                {
                  groupId: "funds:fund",
                  tenant_id: staff.tenant_id,
                  row,
                  completeness,
                  anonymous: false,
                  revision: reportGroupRevision({
                    tenantId: staff.tenant_id,
                    slice: "funds",
                    groupId: "funds:fund",
                    row,
                    completeness,
                    anonymous: false,
                  }),
                },
              ],
            },
            {
              tenantId: staff.tenant_id,
              assignmentId: staff.id,
              userId: data.user.id,
              membershipRole: "staff",
              staffRole: "finance",
              isTenantAdmin: false,
              revision: "1",
            },
            reportPolicies,
          );

          scopedReports.push(csv);
        }

        expect(
          resolveProjection({
            ...model,
            policies,
            row: { ...model.row, unclassified: "never" },
          }),
        ).toEqual({
          kind: "allowed",
          projection: scope ? { amount: 1250 } : {},
        });
      }

      expect(scopedReports).toHaveLength(1);
      expect(scopedReports[0]).toContain('"label","net_amount_cents"');
      expect(scopedReports[0]).toContain('"Local relief","4700"');
    } finally {
      vi.unstubAllEnvs();
      await session.auth.signOut({ scope: "local" });
    }
  },
);
