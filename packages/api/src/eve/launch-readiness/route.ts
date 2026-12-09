import { requestScopeOf } from "@asym/auth/context";
import { NextResponse } from "next/server";
import { z } from "zod";

import { type EveLaunchReadinessAnswer } from "./answer";
import {
  activateEveLaunchManifest,
  closeEveLaunchCanary,
  createEveLaunchManifest,
  engageEveEmergencyOff,
  grantEveLaunchPermission,
  reviewEveLaunchManifest,
  setEveReleaseControl,
} from "./control";
import { resolveEveLaunchRuntimeTarget } from "./runtime-target";
import {
  eveLaunchManifestDocumentSchema,
  eveLaunchPermissionMutationSchema,
  eveLaunchReviewSchema,
  eveLaunchSafeTextSchema,
} from "./schema";
import {
  loadActiveEveModelPolicyBinding,
  loadEveLaunchAdminView,
} from "./store";
import { EVE_LAUNCH_CANARY_IDS } from "./types";
import { readJsonBodyOrNull, toErrorResponse } from "../../shared/http-errors";
import {
  createRequestSessionClient,
  requestCarriesSupabaseSession,
  type RequestSessionClient,
} from "../../shared/request-session-client";
import {
  withOperation,
  withPlatformOperation,
} from "../../shared/with-operation";
import { loadEveGovernanceSnapshot } from "../governance";

const safeReason = eveLaunchSafeTextSchema;
const canaryResultsSchema = z
  .object(
    Object.fromEntries(
      EVE_LAUNCH_CANARY_IDS.map((id) => [id, z.boolean()]),
    ) as Record<(typeof EVE_LAUNCH_CANARY_IDS)[number], z.ZodBoolean>,
  )
  .strict();

const mutationSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("manifest"),
      document: eveLaunchManifestDocumentSchema,
    })
    .strict(),
  eveLaunchReviewSchema.extend({ kind: z.literal("review") }).strict(),
  eveLaunchPermissionMutationSchema
    .extend({ kind: z.literal("permission") })
    .strict(),
  z
    .object({
      expectedStateVersion: z.number().int().positive(),
      justification: safeReason,
      kind: z.literal("activate"),
      manifestId: z.string().uuid(),
    })
    .strict(),
  z
    .object({
      expectedStateVersion: z.number().int().positive(),
      kind: z.literal("safety_control"),
      mode: z.enum(["clear_emergency", "disable", "emergency_off"]),
      reason: safeReason,
    })
    .strict(),
  z
    .object({
      kind: z.literal("canary"),
      launchId: z.string().uuid(),
      reason: safeReason,
      results: canaryResultsSchema,
      status: z.enum(["completed", "failed"]),
    })
    .strict(),
]);

async function adminView(input: {
  profileId: string;
  sessionClient: RequestSessionClient;
  tenantId: string;
}) {
  const governance = await loadEveGovernanceSnapshot({
    sessionClient: input.sessionClient,
    tenantId: input.tenantId,
  });
  const activeModelPolicy = await loadActiveEveModelPolicyBinding({
    sessionClient: input.sessionClient,
    tenantId: input.tenantId,
  });
  const runtimeTarget = governance
    ? resolveEveLaunchRuntimeTarget({
        activeModelPolicy,
        governanceStateVersion: governance.stateVersion,
      })
    : undefined;
  return {
    governance,
    ...(await loadEveLaunchAdminView({
      profileId: input.profileId,
      runtimeTarget,
      sessionClient: input.sessionClient,
      tenantId: input.tenantId,
    })),
  };
}

export const GET = withOperation(
  async ({ auth, requestId, sessionClient }) => {
    try {
      return NextResponse.json({
        ...(await adminView({
          profileId: auth.profileId,
          sessionClient,
          tenantId: auth.tenantId,
        })),
        requestId,
      } satisfies EveLaunchReadinessAnswer);
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to load Eve launch readiness.",
        requestId,
      );
    }
  },
  { tenantAdministrator: true },
);

export const POST = withPlatformOperation(
  async ({ auth, request, requestId, supabaseAdmin, isPlatformOperator }) => {
    const parsed = mutationSchema.safeParse(await readJsonBodyOrNull(request));
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid Eve launch request.", requestId },
        { status: 400 },
      );
    }
    const scope = requestScopeOf(auth);
    if (!scope) {
      return NextResponse.json(
        { error: "Active assignment required", requestId },
        { status: 403 },
      );
    }
    if (!requestCarriesSupabaseSession(request)) {
      return NextResponse.json(
        {
          error: "A Supabase session is required.",
          code: "SESSION_REQUIRED",
          requestId,
        },
        { status: 401 },
      );
    }
    try {
      const data = parsed.data;
      const tenantAdministratorStep =
        data.kind === "manifest" ||
        (data.kind === "safety_control" && data.mode === "emergency_off");
      const platformOperator =
        !tenantAdministratorStep && (await isPlatformOperator());
      if (!tenantAdministratorStep && !platformOperator) {
        return NextResponse.json(
          { error: "A confirmed platform operator is required.", requestId },
          { status: 403 },
        );
      }
      const sessionClient = await createRequestSessionClient(request, scope);
      if (data.kind === "manifest") {
        await createEveLaunchManifest({
          document: data.document,
          sessionClient,
        });
      } else if (data.kind === "review") {
        await reviewEveLaunchManifest({
          auth,
          decision: data.decision,
          manifestId: data.manifestId,
          reviewerRole: data.reviewerRole,
          sessionClient,
          summary: data.summary,
        });
      } else if (data.kind === "permission") {
        await grantEveLaunchPermission({
          auth,
          enabled: data.enabled,
          permission: data.permission,
          platformOperator,
          profileId: data.profileId,
          reason: data.reason,
          sessionClient,
        });
      } else if (data.kind === "activate") {
        await activateEveLaunchManifest({
          attestationClient: supabaseAdmin,
          auth,
          expectedStateVersion: data.expectedStateVersion,
          justification: data.justification,
          manifestId: data.manifestId,
          sessionClient,
        });
      } else if (data.kind === "safety_control") {
        if (data.mode === "emergency_off") {
          await engageEveEmergencyOff({
            expectedStateVersion: data.expectedStateVersion,
            reason: data.reason,
            sessionClient,
          });
        } else {
          await setEveReleaseControl({
            expectedStateVersion: data.expectedStateVersion,
            mode: data.mode,
            reason: data.reason,
            sessionClient,
          });
        }
      } else {
        await closeEveLaunchCanary({
          auth,
          launchId: data.launchId,
          reason: data.reason,
          results: data.results,
          sessionClient,
          status: data.status,
        });
      }
      return NextResponse.json({
        ...(await adminView({
          profileId: auth.profileId,
          sessionClient,
          tenantId: auth.tenantId,
        })),
        requestId,
      } satisfies EveLaunchReadinessAnswer);
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to update Eve launch readiness.",
        requestId,
      );
    }
  },
  { tenantAdministrator: true },
);
