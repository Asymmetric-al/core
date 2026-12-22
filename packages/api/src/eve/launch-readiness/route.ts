import { requestScopeOf } from "@asym/auth/context";
import { NextResponse } from "next/server";
import { z } from "zod";

import type { EveLaunchReadinessAnswer } from "./answer";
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
} from "../../shared/request-session-client";
import type { PlatformOperationContext } from "../../shared/with-operation";
import type { RequestSessionClient } from "../../shared/request-session-client";
import {
  withOperation,
  withPlatformOperation,
} from "../../shared/with-operation";
import { loadEveGovernanceSnapshot } from "../governance";

const safeReason = eveLaunchSafeTextSchema;

const canaryResultsSchema = z.record(
  z.enum(EVE_LAUNCH_CANARY_IDS),
  z.boolean(),
);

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
      manifestId: z.uuid(),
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
      launchId: z.uuid(),
      reason: safeReason,
      results: canaryResultsSchema,
      status: z.enum(["completed", "failed"]),
    })
    .strict(),
]);

async function adminView(input: {
  manifestPage?: number;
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
      manifestPage: input.manifestPage,
      profileId: input.profileId,
      runtimeTarget,
      sessionClient: input.sessionClient,
      tenantId: input.tenantId,
    })),
  };
}

export const GET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    const page = z
      .string()
      .regex(/^\d{1,8}$/u)
      .safeParse(request.nextUrl.searchParams.get("manifestPage") ?? "0");

    if (!page.success) {
      return NextResponse.json(
        { error: "Invalid launch manifest page.", requestId },
        { status: 400 },
      );
    }

    try {
      return NextResponse.json({
        ...(await adminView({
          manifestPage: Number(page.data),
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
  { tenantAdministrator: true, platformOperator: true },
);

async function applyEveLaunchChange({
  auth,
  request,
  requestId,
  supabaseAdmin,
  isPlatformOperator,
}: Pick<
  PlatformOperationContext,
  "auth" | "request" | "requestId" | "supabaseAdmin" | "isPlatformOperator"
>) {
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

    if (!(await isPlatformOperator())) {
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
        platformOperator: true,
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
      await (data.mode === "emergency_off"
        ? engageEveEmergencyOff({
            expectedStateVersion: data.expectedStateVersion,
            reason: data.reason,
            sessionClient,
          })
        : setEveReleaseControl({
            expectedStateVersion: data.expectedStateVersion,
            mode: data.mode,
            reason: data.reason,
            sessionClient,
          }));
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
}

export const POST = withPlatformOperation(applyEveLaunchChange, {
  tenantAdministrator: true,
  platformOperator: true,
});
