import { getAuthContext } from "@asym/auth/context";
import { NextResponse } from "next/server";
import { z } from "zod";

import {
  loadEveNotificationAdminView,
  setEveNotificationRecipient,
  updateEveNotificationChannel,
} from "./store";
import { EVE_NOTIFICATION_CHANNELS } from "./types";
import { readJsonBodyOrNull, toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { EVE_ENGINEERING_FINDING_SEVERITIES } from "../engineering-monitors/types";
import { loadEveGovernanceSnapshot } from "../governance";

import type { EveNotificationsAnswer } from "./answer";
import type { RequestSessionClient } from "../../shared/request-session-client";

const mutationSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("channel"),
    channel: z.enum(EVE_NOTIFICATION_CHANNELS),
    enabled: z.boolean().optional(),
    paused: z.boolean().optional(),
    minimumSeverity: z.enum(EVE_ENGINEERING_FINDING_SEVERITIES).optional(),
    richDetailEnabled: z.boolean().optional(),
  }),
  z.object({
    kind: z.literal("recipient"),
    profileId: z.uuid(),
    enabled: z.boolean(),
    optedOut: z.boolean(),
  }),
]);

async function adminView(input: {
  sessionClient: RequestSessionClient;
  tenantId: string;
}) {
  const governance = await loadEveGovernanceSnapshot({
    sessionClient: input.sessionClient,
    tenantId: input.tenantId,
  });

  if (!governance) {
    throw new Error("Eve governance state is unavailable.");
  }

  return await loadEveNotificationAdminView({
    policyVersion: governance.stateVersion,
    sessionClient: input.sessionClient,
    tenantId: input.tenantId,
  });
}

export const GET = withOperation(
  async ({ auth, requestId, sessionClient }) => {
    try {
      return NextResponse.json({
        ...(await adminView({ sessionClient, tenantId: auth.tenantId })),
        requestId,
      } satisfies EveNotificationsAnswer);
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to load Eve notifications.",
        requestId,
      );
    }
  },
  { tenantAdministrator: true, platformOperator: true },
);

export function createEveNotificationPatch(readAuth: typeof getAuthContext) {
  return withOperation(
    async ({ auth, request, requestId, sessionClient }) => {
      const parsed = mutationSchema.safeParse(
        await readJsonBodyOrNull(request),
      );

      if (!parsed.success) {
        return NextResponse.json(
          { error: "Invalid Eve notification request.", requestId },
          { status: 400 },
        );
      }

      try {
        await (parsed.data.kind === "channel"
          ? updateEveNotificationChannel({
              ...parsed.data,
              requestId,
              sessionClient,
            })
          : setEveNotificationRecipient({
              ...parsed.data,
              requestId,
              sessionClient,
            }));

        return NextResponse.json({
          ...(await adminView({ sessionClient, tenantId: auth.tenantId })),
          requestId,
        } satisfies EveNotificationsAnswer);
      } catch (error) {
        return toErrorResponse(
          error,
          "Failed to update Eve notifications.",
          requestId,
        );
      }
    },
    { tenantAdministrator: true, platformOperator: true },
    { readAuth },
  );
}

export const PATCH = createEveNotificationPatch(getAuthContext);
