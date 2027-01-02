import { NextResponse } from "next/server";
import { z } from "zod";

import {
  SUPPORT_RESOURCE_NAMES,
  supportEndOutcomeSchema,
  supportVisitStateSchema,
} from "./contract";
import type { supportAccessEndedSchema, SupportVisit } from "./contract";
import { runCommand } from "../../shared/command-rpc";
import { ApiHttpError, toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";

const NO_STORE = { "Cache-Control": "private, no-store" };
const UNREAD = "Support access couldn't be read.";
const NOT_ENDED = "Support access couldn't be ended.";

const visitRowsSchema = z.array(
  z.object({
    grant_id: z.guid(),
    operator_name: z.string().nullable(),
    reason: z.string().min(1),
    state: supportVisitStateSchema,
    opened_at: z.string().min(1),
    expires_at: z.string().min(1),
    ended_at: z.string().min(1).nullable(),
  }),
);

const endedRowSchema = z.object({
  grant_id: z.guid(),
  outcome: supportEndOutcomeSchema,
  ended_at: z.string().min(1),
});

export const tenantSupportAccessGET = withOperation(
  async ({ auth, requestId, sessionClient }) => {
    try {
      const rows = visitRowsSchema.parse(
        await runCommand(
          sessionClient.rpc("tenant_support_access", {
            p_tenant_id: auth.tenantId,
          }),
          { fallback: UNREAD },
        ),
      );

      return NextResponse.json(
        {
          scope: SUPPORT_RESOURCE_NAMES,
          visits: rows.map((row): SupportVisit => ({
            grantId: row.grant_id,
            operatorName: row.operator_name,
            reason: row.reason,
            state: row.state,
            openedAt: row.opened_at,
            expiresAt: row.expires_at,
            endedAt: row.ended_at,
          })),
          requestId,
        },
        { headers: NO_STORE },
      );
    } catch (error) {
      return toErrorResponse(error, UNREAD, requestId);
    }
  },
  { tenantAdministrator: true },
);

export const tenantSupportAccessEndPOST = withOperation(
  async ({ auth, requestId, routeContext, sessionClient }) => {
    try {
      const grantId = z
        .guid()
        .toLowerCase()
        .safeParse((await routeContext?.params)?.grantId);

      if (!grantId.success) {
        throw new ApiHttpError(400, "Invalid support access request.");
      }

      const ended = endedRowSchema.parse(
        await runCommand(
          sessionClient.rpc("end_tenant_support_access", {
            p_tenant_id: auth.tenantId,
            p_grant_id: grantId.data,
          }),
          {
            notFound: "This support access wasn't found.",
            fallback: NOT_ENDED,
          },
        ),
      );

      const answer: z.infer<typeof supportAccessEndedSchema> = {
        grantId: ended.grant_id,
        outcome: ended.outcome,
        endedAt: ended.ended_at,
      };

      return NextResponse.json({ ...answer, requestId }, { headers: NO_STORE });
    } catch (error) {
      return toErrorResponse(error, NOT_ENDED, requestId);
    }
  },
  { tenantAdministrator: true },
);
