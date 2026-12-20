import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { assertAutomationPermission } from "./permissions";
import { automationRuleSchema } from "./schemas";
import {
  loadMissionControlAutomationDashboard,
  saveMissionControlAutomationRule,
} from "./store";
import { ensureJsonBody, toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

const automationPostBodySchema = z.union([
  z.object({ rule: automationRuleSchema }),
  automationRuleSchema,
]);

async function parseAutomationPostBody(request: NextRequest) {
  const parsed = automationPostBodySchema.parse(await ensureJsonBody(request));

  return "rule" in parsed ? parsed.rule : parsed;
}

export const GET = withOperation(
  async ({ auth, requestId, sessionClient }) => {
    try {
      assertAutomationPermission(auth);

      const dashboard = await loadMissionControlAutomationDashboard({
        client: sessionClient,
        tenantId: auth.tenantId,
      });

      return NextResponse.json({ ...dashboard, requestId });
    } catch (error) {
      return toErrorResponse(error, "Failed to list automations.", requestId);
    }
  },
  { tenantAdministrator: true },
);

export const POST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    try {
      assertAutomationPermission(auth);
      const rule = await parseAutomationPostBody(request);

      const automationRule = await saveMissionControlAutomationRule({
        client: sessionClient,
        tenantId: auth.tenantId,
        rule,
      });

      return NextResponse.json({ automationRule, requestId }, { status: 201 });
    } catch (error) {
      return toErrorResponse(error, "Failed to save automation.", requestId);
    }
  },
  { tenantAdministrator: true },
);
