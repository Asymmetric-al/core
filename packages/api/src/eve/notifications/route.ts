import { requestScopeOf } from "@asym/auth/context";
import { NextResponse } from "next/server";
import { z } from "zod";

import {
  loadEveNotificationAdminView,
  setEveNotificationRecipient,
  updateEveNotificationChannel,
} from "./store";
import { EVE_NOTIFICATION_CHANNELS } from "./types";
import { readJsonBodyOrNull, toErrorResponse } from "../../shared/http-errors";
import {
  createRequestSessionClient,
  requestCarriesSupabaseSession,
} from "../../shared/request-session-client";
import { withPlatformOperation } from "../../shared/with-operation";
import { EVE_ENGINEERING_FINDING_SEVERITIES } from "../engineering-monitors/types";
import { loadEveGovernanceSnapshot } from "../governance";

import type { EveNotificationsAnswer } from "./answer";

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
    profileId: z.string().uuid(),
    enabled: z.boolean(),
    optedOut: z.boolean(),
  }),
]);

async function adminView(input: {
  supabaseAdmin: Parameters<
    typeof loadEveGovernanceSnapshot
  >[0]["supabaseAdmin"];
  tenantId: string;
}) {
  const governance = await loadEveGovernanceSnapshot({
    supabaseAdmin: input.supabaseAdmin,
  });
  if (!governance) throw new Error("Eve governance state is unavailable.");
  return loadEveNotificationAdminView({
    policyVersion: governance.stateVersion,
    supabaseAdmin: input.supabaseAdmin,
    tenantId: input.tenantId,
  });
}

export const GET = withPlatformOperation(
  async ({ auth, requestId, supabaseAdmin }) => {
    try {
      return NextResponse.json({
        ...(await adminView({ supabaseAdmin, tenantId: auth.tenantId })),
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
  { tenantAdministrator: true },
);

export const PATCH = withPlatformOperation(
  async ({ auth, request, requestId, supabaseAdmin }) => {
    const parsed = mutationSchema.safeParse(await readJsonBodyOrNull(request));
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid Eve notification request.", requestId },
        { status: 400 },
      );
    }
    const scope = requestScopeOf(auth);
    if (!scope)
      return NextResponse.json(
        { error: "Active assignment required", requestId },
        { status: 403 },
      );
    if (!requestCarriesSupabaseSession(request))
      return NextResponse.json(
        {
          error: "A Supabase session is required.",
          code: "SESSION_REQUIRED",
          requestId,
        },
        { status: 401 },
      );
    try {
      const sessionClient = await createRequestSessionClient(request, scope);
      if (parsed.data.kind === "channel") {
        await updateEveNotificationChannel({
          ...parsed.data,
          requestId,
          sessionClient,
        });
      } else {
        await setEveNotificationRecipient({
          ...parsed.data,
          requestId,
          sessionClient,
        });
      }
      return NextResponse.json({
        ...(await adminView({ supabaseAdmin, tenantId: auth.tenantId })),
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
);
