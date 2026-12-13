import { requestScopeOf } from "@asym/auth/context";
import type { AuthenticatedContext } from "@asym/auth/context";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { RETIRED_CRM_POSTING_REASON } from "./action-availability";
import { executeContributionAction } from "./actions";
import type {
  ContributionActionAnswer,
  ContributionDetailAnswer,
  CorrectionDecisionAnswer,
} from "./answers";
import { recordCorrectionApprovalOutcome } from "./approval-notifications";
import { parseContributionCommand } from "./command";
import {
  DONOR_RELINK_DECISION_UNSUPPORTED_MESSAGE,
  decideContributionCorrectionRequest,
  loadContributionCorrectionRequest,
  loadCorrectionApprovalPolicy,
} from "./correction-requests";
import { createContributionActionDependencies } from "./dependencies";
import {
  currentLegacyReceiptEligible,
  loadReceiptDeliveryContext,
} from "./operations";
import {
  hasContributionPermission,
  resolveContributionCapabilities,
} from "./permissions";
import { holdsReceiptSnapshotPdfCapability } from "./receipt-delivery";
import { requireRefundProof } from "./refund-proof";
import { loadContributionDetailFromSupabase } from "./store";
import {
  CONTRIBUTION_ACTION_TYPES,
  CONTRIBUTION_SOURCE_SURFACES,
} from "./types";
import type { ContributionPermission } from "./types";
import {
  projectContributionActionResultForViewer,
  projectContributionDetailForViewer,
  projectCorrectionRequestsForViewer,
} from "./viewer-projection";
import {
  isLinkedReceiptReplay,
  readGiftReceiptAttempt,
} from "../../giving/receipt-attempt";
import { receiptWithheld, sendStagedGiftReceipt } from "../../giving/receipts";
import type { LinkedReceiptAuthorization } from "../../giving/receipts";
import { staffRefusalError } from "../../identity/staff-refusal";
import { needsCorrectedReceiptFile } from "../../receipt-files/mail-attachment";
import { revalidateAdminContributionsCache } from "../../shared/cache-tags";
import {
  ApiHttpError,
  ApiOperatorRefusal,
  ensureJsonBody,
  toErrorResponse,
} from "../../shared/http-errors";
import { isRecord } from "../../shared/json-coerce";
import {
  createRequestSessionClient,
  requestCarriesSupabaseSession,
} from "../../shared/request-session-client";
import type { RequestSessionClient } from "../../shared/request-session-client";
import { withPlatformOperation } from "../../shared/with-operation";
import type { OperationRouteContext } from "../../shared/with-operation";

export { projectContributionActionResultForViewer } from "./viewer-projection";

const actionTypeSchema = z.enum(CONTRIBUTION_ACTION_TYPES);

function assertContributionRouteActionSupported(actionType: string): void {
  if (actionType === "retry_staged_gift" || actionType === "crm_repost") {
    throw new ApiHttpError(501, RETIRED_CRM_POSTING_REASON);
  }

  if (actionType === "metadata_update") {
    throw new ApiHttpError(
      501,
      "metadata_update is not supported by this route yet.",
    );
  }
}

const sourceSurfaceSchema = z.enum(CONTRIBUTION_SOURCE_SURFACES);

const receiptEvidenceSchema = z
  .object({
    kind: z.enum(["provider_case", "provider_event"]),
    identifier: z.string().trim().min(1).max(256),
    reference: z
      .string()
      .regex(
        /^[A-Za-z0-9][A-Za-z0-9_./:-]{1,159}$/,
        "Enter the provider case or event reference.",
      ),
  })
  .strict();

function isValidCurrentReceiptEmailSelection(value: unknown): boolean {
  return (
    isRecord(value) &&
    z.guid().safeParse(value.adjustmentId).success &&
    value.choice === "email"
  );
}

export const actionRequestSchema = z
  .object({
    // GUID shape, not strict RFC UUIDs: seeded and imported gifts use ids
    // outside the RFC version range, and the detail overlay opens them.
    contributionId: z.guid(),
    stagedGiftId: z.guid().nullable().optional(),
    actionType: actionTypeSchema,
    sourceSurface: sourceSurfaceSchema.default("api"),
    reason: z.string().max(1000).nullable().optional(),
    confirmationToken: z.string().max(200).nullable().optional(),
    expectedRevision: z.string().max(200).nullable().optional(),
    expectedStagedGiftUpdatedAt: z.string().max(100).nullable().optional(),
    idempotencyKey: z.string().max(200).nullable().optional(),
    payload: z.record(z.string(), z.unknown()).default({}),
    receiptEvidence: receiptEvidenceSchema.optional(),
  })
  .superRefine((body, ctx) => {
    if (
      body.receiptEvidence &&
      (body.actionType !== "resend_receipt" ||
        !body.stagedGiftId ||
        !z.guid().safeParse(body.idempotencyKey).success ||
        !z.guid().safeParse(body.payload.resendOf).success ||
        (body.payload.currentReceipt !== undefined &&
          !isValidCurrentReceiptEmailSelection(body.payload.currentReceipt)))
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Review the receipt delivery before authorizing a resend.",
      });
    }
  })
  .transform((body) =>
    body.actionType === "resend_receipt" &&
    typeof body.payload.resendOf === "string"
      ? {
          ...body,
          payload: {
            ...body.payload,
            resendOf: body.payload.resendOf.trim().toLowerCase(),
          },
        }
      : body,
  );

async function getRouteParam(
  routeContext: OperationRouteContext | undefined,
  paramName: string,
  missingMessage: string,
): Promise<string> {
  const params = await routeContext?.params;
  const value = params?.[paramName];
  const resolved = Array.isArray(value) ? value[0] : value;

  if (!resolved) {
    throw new ApiHttpError(400, missingMessage);
  }

  return resolved;
}

function actorPermissionsFromAuth(
  auth: AuthenticatedContext,
): ContributionPermission[] {
  return hasContributionPermission(auth, "finance:manage_contributions")
    ? ["finance:manage_contributions"]
    : [];
}

export const GET = withPlatformOperation(
  async ({ supabaseAdmin, auth, request, requestId, routeContext }) => {
    try {
      const contributionId = await getRouteParam(
        routeContext,
        "contributionId",
        "Missing contribution id.",
      );

      const scope = requestScopeOf(auth);

      const postedClient =
        scope && requestCarriesSupabaseSession(request)
          ? await createRequestSessionClient(request, scope)
          : undefined;

      // The approval policy shapes which correction/replay request entries
      // the viewer projection appends (#270), mirroring CRM inline actions,
      // so it is loaded alongside the detail read on every request.
      const [detail, approvalPolicy] = await Promise.all([
        loadContributionDetailFromSupabase({
          supabaseAdmin,
          tenantId: auth.tenantId,
          contributionId,
          postedClient,
        }),
        loadCorrectionApprovalPolicy(supabaseAdmin, auth.tenantId),
      ]);

      const viewerCapabilities = resolveContributionCapabilities(auth);

      const projected = projectContributionDetailForViewer(
        detail,
        viewerCapabilities,
        { approvalPolicy },
      );

      // The same tenant policy also drives correction-request decidability
      // (#263) for viewers on gifts that have pending requests.
      const correctionRequests =
        projected.correctionRequests.length > 0
          ? projectCorrectionRequestsForViewer(projected.correctionRequests, {
              policy: approvalPolicy,
              viewerProfileId: auth.profileId,
              viewerCapabilities,
            })
          : [];

      const receiptContext = await loadReceiptDeliveryContext({
        supabaseAdmin,
        tenantId: auth.tenantId,
        donorId: null,
      });

      const attempt =
        detail.stagedGift &&
        viewerCapabilities.includes("contributions.manage_receipts")
          ? await readGiftReceiptAttempt(
              supabaseAdmin,
              auth.tenantId,
              detail.stagedGift.id,
            )
          : null;

      const refusal =
        attempt?.status === "not_sent" &&
        attempt.recipient_id === detail.donor?.id &&
        (attempt.error_code === "corrected_receipt_file_unavailable" ||
          attempt.error_code === "receipt_delivery_requires_review")
          ? attempt.error_code
          : undefined;

      const pdfVisible = holdsReceiptSnapshotPdfCapability({
        policy: receiptContext.policy,
        viewerCapabilities,
      });

      const manages = viewerCapabilities.includes(
        "contributions.manage_receipts",
      );

      const eligible = currentLegacyReceiptEligible(detail);

      const mayReview =
        attempt?.status === "unknown" &&
        !!detail.donor &&
        attempt.recipient_id === detail.donor.id &&
        manages &&
        eligible;

      const needsCorrectedFile = needsCorrectedReceiptFile(detail.adjustments);

      const postedFileUnlinked =
        mayReview &&
        detail.isLineBasedGift &&
        (attempt.purpose === "updated_receipt" || needsCorrectedFile);

      const reconciliation =
        !mayReview || postedFileUnlinked
          ? undefined
          : attempt.purpose === "receipt" &&
              !needsCorrectedFile &&
              detail.stagedGift &&
              receiptWithheld({
                intakeFormat: detail.isLineBasedGift ? "line_based" : null,
                status: detail.stagedGift.status ?? "received",
                correctedPaymentStatus: detail.effective.paymentStatus,
              }) === null
            ? { kind: "ordinary" as const }
            : undefined;

      const contribution = {
        ...projected,
        canReviewPostedChanges:
          detail.isPostedLineBasedGift &&
          viewerCapabilities.some(
            (cap) =>
              cap === "contributions.request_corrections" ||
              cap === "contributions.approve_corrections",
          ),
        canResolveHolds:
          Boolean(detail.stagedGift) &&
          viewerCapabilities.includes("contributions.apply_corrections"),
        correctionRequests,
        receiptDelivery: null,
        correctedReceiptPending: detail.isLineBasedGift && needsCorrectedFile,
        receiptAttempt: attempt
          ? {
              id: attempt.id,
              status: attempt.status,
              refusal,
              reconciliation,
              ...(postedFileUnlinked ? { postedFileUnlinked: true } : {}),
            }
          : null,
        receiptFileVisible: pdfVisible,
      };

      return NextResponse.json({
        contribution,
        requestId,
      } satisfies ContributionDetailAnswer);
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to load contribution operation detail.",
        requestId,
      );
    }
  },
  { capability: "admin.gifts.manage" },
);

function actionRequiresCallerSession(actionType: string): boolean {
  return actionType === "approve_staged_gift" || actionType === "donor_relink";
}

async function resolveCallerSessionForAction(input: {
  actionType: string;
  reconcile?: boolean;
  request: NextRequest;
  auth: AuthenticatedContext;
}): Promise<
  | { ok: true; sessionClient: RequestSessionClient | undefined }
  | { ok: false; response: NextResponse }
> {
  if (!input.reconcile && !actionRequiresCallerSession(input.actionType)) {
    return { ok: true, sessionClient: undefined };
  }

  const scope = requestScopeOf(input.auth);

  if (!scope) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "Active assignment required" },
        { status: 403 },
      ),
    };
  }

  if (!requestCarriesSupabaseSession(input.request)) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: "A Supabase session is required.", code: "SESSION_REQUIRED" },
        { status: 401 },
      ),
    };
  }

  const sessionClient = await createRequestSessionClient(input.request, scope);

  return { ok: true, sessionClient };
}

function receiptAuthorizationError(code: string, hint?: unknown) {
  const refusal = staffRefusalError({
    code,
    hint: typeof hint === "string" ? hint : undefined,
  });

  if (refusal) {
    return refusal;
  }

  switch (code) {
    case "40001": {
      return new ApiHttpError(
        409,
        "The delivery changed. Reload the gift and review its current delivery.",
      );
    }

    case "42501": {
      return new ApiHttpError(
        403,
        "Your active assignment cannot authorize this receipt resend.",
      );
    }

    case "P0002": {
      return new ApiHttpError(
        404,
        "No unknown receipt delivery matches this gift and provider identifier.",
      );
    }

    case "22023": {
      return new ApiHttpError(
        400,
        "The provider evidence does not establish non-delivery for this receipt.",
      );
    }

    default: {
      return new ApiHttpError(
        503,
        "Receipt authorization could not be checked. Retry with the same request.",
      );
    }
  }
}

export const POST = withPlatformOperation(
  async ({ request, supabaseAdmin, auth, requestId }) => {
    let evidenceCommand = false;

    try {
      const body = actionRequestSchema.parse(await ensureJsonBody(request));

      const retiredCurrentReceipt =
        body.actionType === "resend_receipt" &&
        body.payload.currentReceipt !== undefined;

      const linkedEvidenceResend =
        Boolean(body.receiptEvidence) && !retiredCurrentReceipt;

      evidenceCommand = linkedEvidenceResend;
      const refusal = await requireRefundProof(body.actionType, request, auth);

      if (refusal) {
        return refusal;
      }

      const callerSession = await resolveCallerSessionForAction({
        actionType: body.actionType,
        reconcile: linkedEvidenceResend,
        request,
        auth,
      });

      if (!callerSession.ok) {
        return callerSession.response;
      }

      const viewerCapabilities = resolveContributionCapabilities(auth);

      const approvalPolicy = await loadCorrectionApprovalPolicy(
        supabaseAdmin,
        auth.tenantId,
      );

      const dependencies = createContributionActionDependencies(supabaseAdmin, {
        sessionClient: callerSession.sessionClient,
      });

      let replayed = false;
      let expectedRevision = body.expectedRevision ?? null;

      if (linkedEvidenceResend) {
        const evidence = body.receiptEvidence!;
        const session = callerSession.sessionClient;

        if (
          !session ||
          !viewerCapabilities.includes("contributions.manage_receipts")
        ) {
          throw new ApiHttpError(
            403,
            "An active receipt manager assignment is required.",
          );
        }

        const requestKey = body.idempotencyKey!;
        const parentId = String(body.payload.resendOf).trim().toLowerCase();

        if (
          expectedRevision &&
          isLinkedReceiptReplay(
            await readGiftReceiptAttempt(
              supabaseAdmin,
              auth.tenantId,
              body.stagedGiftId!,
            ),
            parentId,
            requestKey,
          )
        ) {
          expectedRevision = null;
        }

        const appendAudit = dependencies.appendAuditEvent!;
        dependencies.appendAuditEvent = async (event) => {
          if (replayed) {
            const previous = await supabaseAdmin
              .from("contribution_operation_audit_events")
              .select("id")
              .eq("tenant_id", auth.tenantId)
              .eq("donation_id", body.contributionId)
              .eq("staged_gift_id", body.stagedGiftId!)
              .eq("operation", "resend_receipt")
              .eq("downstream_effects->>linkedReceiptRequestKey", requestKey)
              .eq("downstream_effects->>reviewedDeliveryId", parentId)
              .order("created_at", { ascending: true })
              .limit(1)
              .maybeSingle();

            if (previous.error) {
              throw new ApiHttpError(
                503,
                "Could not read the recorded resend. Retry the same request.",
              );
            }

            if (previous.data?.id) {
              return previous.data.id;
            }
          }

          return await appendAudit({
            ...event,
            downstreamEffects: {
              ...event.downstreamEffects,
              linkedReceiptRequestKey: requestKey,
              reviewedDeliveryId: parentId,
            },
          });
        };

        const authorization: LinkedReceiptAuthorization = {
          requestKey,
          onReplay: () => {
            replayed = true;
          },
          async authorize(tenantId, parentId) {
            const { data, error } = await session.rpc(
              "authorize_receipt_resend",
              {
                p_tenant_id: tenantId,
                p_delivery_id: parentId,
                p_identifier: evidence.identifier,
                p_kind: evidence.kind,
                p_reference: evidence.reference,
              },
            );

            if (error) {
              throw receiptAuthorizationError(error.code, error.hint);
            }

            if (data !== true) {
              throw new ApiHttpError(
                409,
                "The resend was not authorized. Reload the gift.",
              );
            }
          },
        };

        dependencies.sendReceipt = (args) =>
          sendStagedGiftReceipt({ ...args, supabaseAdmin, authorization });
      }

      const result = await executeContributionAction({
        tenantId: auth.tenantId,
        actorProfileId: auth.profileId,
        actorPermissions: actorPermissionsFromAuth(auth),
        actorCapabilities: viewerCapabilities,
        approvalPolicy,
        sourceSurface: body.sourceSurface,
        contributionId: body.contributionId,
        stagedGiftId: body.stagedGiftId ?? null,
        command: parseContributionCommand(body.actionType, body.payload),
        reason: body.reason ?? null,
        confirmationToken: body.confirmationToken ?? null,
        expectedRevision,
        expectedStagedGiftUpdatedAt: body.expectedStagedGiftUpdatedAt ?? null,
        idempotencyKey: body.idempotencyKey ?? null,
        dependencies,
      });

      if (replayed) {
        result.idempotentReplay = true;
      }

      if (result.approvalStatus === "applied" && !result.idempotentReplay) {
        revalidateAdminContributionsCache(auth.tenantId);
      }

      const projectedResult = projectContributionActionResultForViewer(
        result,
        viewerCapabilities,
        { approvalPolicy },
      );

      return NextResponse.json({
        result: projectedResult,
        requestId,
      } satisfies ContributionActionAnswer);
    } catch (error) {
      if (
        evidenceCommand &&
        isRecord(error) &&
        typeof error.code === "string" &&
        ["40001", "42501", "P0002", "22023"].includes(error.code) &&
        !(error instanceof ApiHttpError)
      ) {
        return toErrorResponse(
          receiptAuthorizationError(error.code, error.hint),
          "Receipt resend refused.",
          requestId,
        );
      }

      return toErrorResponse(
        error,
        "Failed to execute contribution action.",
        requestId,
      );
    }
  },
  { capability: "admin.gifts.manage" },
);

export const decisionRequestSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  reason: z.string().max(1000).nullable().optional(),
  expectedRevision: z.string().max(200).nullable().optional(),
  expectedStagedGiftUpdatedAt: z.string().max(100).nullable().optional(),
});

export const POST_CORRECTION_REQUEST_DECISION = withPlatformOperation(
  async ({ request, supabaseAdmin, auth, requestId, routeContext }) => {
    try {
      const correctionRequestId = await getRouteParam(
        routeContext,
        "requestId",
        "Missing correction request id.",
      );

      const body = decisionRequestSchema.parse(await ensureJsonBody(request));
      let sessionClient: RequestSessionClient | undefined;

      if (body.decision === "approve") {
        const correctionRequest = await loadContributionCorrectionRequest({
          supabaseAdmin,
          tenantId: auth.tenantId,
          requestId: correctionRequestId,
        });

        const refusal = await requireRefundProof(
          correctionRequest.actionType,
          request,
          auth,
        );

        if (refusal) {
          return refusal;
        }

        assertContributionRouteActionSupported(correctionRequest.actionType);

        if (correctionRequest.actionType === "donor_relink") {
          throw new ApiOperatorRefusal(
            501,
            DONOR_RELINK_DECISION_UNSUPPORTED_MESSAGE,
          );
        }

        const callerSession = await resolveCallerSessionForAction({
          actionType: correctionRequest.actionType,
          request,
          auth,
        });

        if (!callerSession.ok) {
          return callerSession.response;
        }

        sessionClient = callerSession.sessionClient;
      }

      const viewerCapabilities = resolveContributionCapabilities(auth);

      // The decision service intentionally checks for an idempotent replay
      // before lazily loading tenant policy. Do not pre-load policy here.
      const outcome = await decideContributionCorrectionRequest({
        supabaseAdmin,
        tenantId: auth.tenantId,
        requestId: correctionRequestId,
        decision: body.decision,
        reason: body.reason ?? null,
        expectedRevision: body.expectedRevision ?? null,
        expectedStagedGiftUpdatedAt: body.expectedStagedGiftUpdatedAt ?? null,
        deciderProfileId: auth.profileId,
        deciderCapabilities: viewerCapabilities,
        dependencies: createContributionActionDependencies(supabaseAdmin, {
          sessionClient,
        }),
        recordOutcome: recordCorrectionApprovalOutcome,
      });

      if (
        outcome.result?.approvalStatus === "applied" &&
        !outcome.idempotentReplay &&
        !outcome.result.idempotentReplay
      ) {
        revalidateAdminContributionsCache(auth.tenantId);
      }

      // Consistency with GET / POST actions: project provider identifiers for
      // the viewer. Not a leak today (deciders already hold
      // contributions.use_provider_actions) but kept defense-in-depth.
      const projectedResult = outcome.result
        ? projectContributionActionResultForViewer(
            outcome.result,
            viewerCapabilities,
            {
              approvalPolicy: outcome.approvalPolicy,
            },
          )
        : null;

      return NextResponse.json({
        request: outcome.request,
        result: projectedResult,
        idempotentReplay: outcome.idempotentReplay ?? false,
        requestId,
      } satisfies CorrectionDecisionAnswer);
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to decide correction request.",
        requestId,
      );
    }
  },
  { capability: "admin.gifts.manage" },
);

export {
  postedPolicyPUT,
  postedChangesGET,
  postedChangesPOST,
  postedChangesPATCH,
} from "./posted-change-routes";

export { parkedGET, parkedPOST } from "./parked";
