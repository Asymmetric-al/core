import { z } from "zod";

import type { EveGovernanceSnapshot } from "@asym/api/eve/governance/types";

const auditRow = z.object({
  action: z.string(),
  decision_summary: z.string(),
  policy_id: z.string(),
  result: z.string(),
});

export function eveWorkerBackend(input: {
  loadSnapshot: () => Promise<EveGovernanceSnapshot | null>;
  policyActionId: string;
}) {
  const audit: z.infer<typeof auditRow>[] = [];
  const consults: string[] = [];

  async function respond(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);

    switch (pathname) {
      case "/rest/v1/rpc/read_eve_governance_for_worker": {
        try {
          const snapshot = await input.loadSnapshot();

          return Response.json(
            snapshot && {
              release_enabled: snapshot.releaseEnabled,
              emergency_off: snapshot.emergencyOff,
              kill_switch_state: snapshot.killSwitchState,
              policy_status: snapshot.policyStatus,
              policy_summary: null,
              state_version: snapshot.stateVersion,
              updated_at: snapshot.updatedAt,
            },
          );
        } catch {
          return Response.json(
            { message: "database unavailable" },
            { status: 400 },
          );
        }
      }

      case "/rest/v1/rpc/record_eve_governance_decision_for_worker": {
        return Response.json(null);
      }

      case "/rest/v1/rpc/consult_eve_approval_budget_policy": {
        consults.push(input.policyActionId);

        return Response.json({
          actionId: input.policyActionId,
          decision: "allow",
          reason: "operational_policy_allowed",
          trustZone: "engineering",
          writeClass: "operational",
        });
      }

      case "/rest/v1/eve_audit_events": {
        audit.push(auditRow.parse(await request.json()));

        return new Response(null, { status: 201 });
      }

      default: {
        throw new Error(`Unexpected database request ${pathname}`);
      }
    }
  }

  return { audit, consults, respond };
}
