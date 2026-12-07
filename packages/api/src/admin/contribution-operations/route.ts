import { requestScopeOf, type AuthenticatedContext } from "@asym/auth/context";
import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";

import { executeContributionAction } from "./actions";
import {
  type ContributionActionAnswer,
  type ContributionDetailAnswer,
  type CorrectionDecisionAnswer,
} from "./answers";
import { recordCorrectionApprovalOutcome } from "./approval-notifications";
import {
  correctionReplacesReceipt,
  giftTakesCorrectedReceipt,
} from "./catalog";
import { parseContributionCommand } from "./command";
import {
  DONOR_RELINK_DECISION_UNSUPPORTED_MESSAGE,
  decideContributionCorrectionRequest,
  loadContributionCorrectionRequest,
  loadCorrectionApprovalPolicy,
} from "./correction-requests";
import { createContributionActionDependencies } from "./dependencies";
import {
  currentLegacyReceiptAdjustment,
  currentLegacyReceiptEligible,
  loadReceiptDeliveryContext,
} from "./operations";
import {
  hasContributionPermission,
  resolveContributionCapabilities,
} from "./permissions";
import { resolveViewerProviderDashboardMode } from "./provider-dashboard";
import {
  assertReceiptSnapshotPdfCapability,
  holdsReceiptSnapshotPdfCapability,
  renderContributionReceiptSnapshotPdf,
} from "./receipt-pdf";
import { requireRefundProof } from "./refund-proof";
import {
  assertContributionRouteActionSupported,
  isContributionRouteActionSupported,
  unsupportedContributionRouteActionMessage,
} from "./route-action-support";
import { loadContributionDetailFromSupabase } from "./store";
import {
  CONTRIBUTION_ACTION_TYPES,
  CONTRIBUTION_SOURCE_SURFACES,
  type ContributionPermission,
} from "./types";
import {
  buildContributionReceiptDeliveryView,
  projectContributionActionResultForViewer,
  projectContributionDetailForViewer,
  projectCorrectionRequestsForViewer,
} from "./viewer-projection";
import { readGiftReceiptAttempt } from "../../giving/receipt-attempt";
import { needsCorrectedReceiptFile } from "../../receipt-files/mail-attachment";
import { revalidateAdminContributionsCache } from "../../shared/cache-tags";
import {
  ApiHttpError,
  ApiOperatorRefusal,
  ensureJsonBody,
  toErrorResponse,
} from "../../shared/http-errors";
import {
  createRequestSessionClient,
  requestCarriesSupabaseSession,
  type RequestSessionClient,
} from "../../shared/request-session-client";
import {
  withPlatformOperation,
  type OperationRouteContext,
} from "../../shared/with-operation";

import type { ContributionReceiptDeliveryView } from "./viewer-projection";

export { projectContributionActionResultForViewer };
export {
  assertContributionRouteActionSupported,
  isContributionRouteActionSupported,
} from "./route-action-support";

const actionTypeSchema = z
  .enum(CONTRIBUTION_ACTION_TYPES)
  .superRefine((actionType, ctx) => {
    if (isContributionRouteActionSupported(actionType)) {
      return;
    }

    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: unsupportedContributionRouteActionMessage(actionType),
    });
  });

const sourceSurfaceSchema = z.enum(CONTRIBUTION_SOURCE_SURFACES);

export const actionRequestSchema = z.object({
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
});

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
  async ({ supabaseAdmin, auth, requestId, routeContext }) => {
    try {
      const contributionId = await getRouteParam(
        routeContext,
        "contributionId",
        "Missing contribution id.",
      );

      // The approval policy shapes which correction/replay request entries
      // the viewer projection appends (#270), mirroring CRM inline actions,
      // so it is loaded alongside the detail read on every request.
      const [detail, approvalPolicy] = await Promise.all([
        loadContributionDetailFromSupabase({
          supabaseAdmin,
          tenantId: auth.tenantId,
          contributionId,
        }),
        loadCorrectionApprovalPolicy(supabaseAdmin, auth.tenantId),
      ]);
      const viewerCapabilities = resolveContributionCapabilities(auth);
      // Mode-aware dashboard proof links: the tenant Stripe key is resolved
      // only for provider-capable viewers, and only its mode reaches the
      // projection.
      const providerDashboardMode = await resolveViewerProviderDashboardMode({
        supabaseAdmin,
        tenantId: auth.tenantId,
        viewerCapabilities,
      });
      const projected = projectContributionDetailForViewer(
        detail,
        viewerCapabilities,
        { approvalPolicy, providerDashboardMode },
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

      // Delivery context matters once a receipt was sent or is still due: a
      // correction replaces it, and no receipt due means none to replace.
      const takesReceiptDelivery =
        correctionReplacesReceipt(detail.shared.receiptStatus) &&
        giftTakesCorrectedReceipt(detail);
      const receiptContext = await loadReceiptDeliveryContext({
        supabaseAdmin,
        tenantId: auth.tenantId,
        donorId: takesReceiptDelivery ? (detail.donor?.id ?? null) : null,
      });
      const receiptDelivery: ContributionReceiptDeliveryView | null =
        takesReceiptDelivery
          ? buildContributionReceiptDeliveryView({
              policy: receiptContext.policy,
              donor: receiptContext.donor,
              viewerCapabilities,
              receiptStatus: detail.shared.receiptStatus,
              approvalPolicy,
            })
          : null;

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
      const legacy = currentLegacyReceiptAdjustment(detail);
      const pdfVisible = holdsReceiptSnapshotPdfCapability({
        policy: receiptContext.policy,
        viewerCapabilities,
      });
      const manages = viewerCapabilities.includes(
        "contributions.manage_receipts",
      );
      const canEmail =
        manages &&
        viewerCapabilities.some(
          (cap) => cap === receiptContext.policy.emailCapability,
        );
      const snapshots =
        legacy && (pdfVisible || manages)
          ? await supabaseAdmin
              .from("contribution_receipt_snapshots")
              .select("id,kind")
              .eq("tenant_id", auth.tenantId)
              .eq("donation_id", contributionId)
              .eq("adjustment_id", legacy.id)
              .in("kind", ["email", "pdf"])
              .order("created_at", { ascending: false })
              .limit(2)
          : null;
      if (snapshots?.error)
        throw new Error("Could not read the current receipt snapshots.");
      const currentSnapshots = snapshots?.data ?? [];
      const eligible = currentLegacyReceiptEligible(detail);
      const contribution = {
        ...projected,
        correctionRequests,
        receiptDelivery,
        correctedReceiptPending:
          detail.isLineBasedGift &&
          needsCorrectedReceiptFile(detail.adjustments),
        legacyReceipt:
          legacy && (pdfVisible || canEmail)
            ? {
                adjustmentId: legacy.id,
                snapshotId: pdfVisible
                  ? ((
                      currentSnapshots.find((s) => s.kind === "pdf") ??
                      currentSnapshots[0]
                    )?.id ?? null)
                  : null,
                hasCurrentDelivery: manages
                  ? Boolean(
                      attempt?.purpose === "updated_receipt" &&
                      currentSnapshots.some((s) => s.id === attempt.source_id),
                    )
                  : undefined,
                emailAllowed: eligible && canEmail,
                canPreparePdf: eligible && manages && pdfVisible,
              }
            : null,
        receiptAttempt: attempt
          ? { id: attempt.id, status: attempt.status, refusal }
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
  request: NextRequest;
  auth: AuthenticatedContext;
}): Promise<
  | { ok: true; sessionClient: RequestSessionClient | undefined }
  | { ok: false; response: NextResponse }
> {
  if (!actionRequiresCallerSession(input.actionType)) {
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

export const POST = withPlatformOperation(
  async ({ request, supabaseAdmin, auth, requestId }) => {
    try {
      const body = actionRequestSchema.parse(await ensureJsonBody(request));
      const refusal = await requireRefundProof(body.actionType, request, auth);
      if (refusal) return refusal;
      const callerSession = await resolveCallerSessionForAction({
        actionType: body.actionType,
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
        expectedRevision: body.expectedRevision ?? null,
        expectedStagedGiftUpdatedAt: body.expectedStagedGiftUpdatedAt ?? null,
        idempotencyKey: body.idempotencyKey ?? null,
        dependencies: createContributionActionDependencies(supabaseAdmin, {
          sessionClient: callerSession.sessionClient,
        }),
      });

      if (result.approvalStatus === "applied" && !result.idempotentReplay) {
        revalidateAdminContributionsCache(auth.tenantId);
      }

      // Same mode-aware dashboard links as GET so the canonical detail an
      // action returns never disagrees with the detail endpoint.
      const providerDashboardMode = await resolveViewerProviderDashboardMode({
        supabaseAdmin,
        tenantId: auth.tenantId,
        viewerCapabilities,
      });
      const projectedResult = projectContributionActionResultForViewer(
        result,
        viewerCapabilities,
        { approvalPolicy, providerDashboardMode },
      );

      return NextResponse.json({
        result: projectedResult,
        requestId,
      } satisfies ContributionActionAnswer);
    } catch (error) {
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
  receiptDelivery: z
    .object({
      choice: z.enum(["email", "pdf", "defer"]),
      deferReason: z.string().max(1000).nullable().optional(),
    })
    .nullable()
    .optional(),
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
        if (refusal) return refusal;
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
        receiptDelivery: body.receiptDelivery ?? null,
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
      const providerDashboardMode = outcome.result
        ? await resolveViewerProviderDashboardMode({
            supabaseAdmin,
            tenantId: auth.tenantId,
            viewerCapabilities,
          })
        : null;
      const projectedResult = outcome.result
        ? projectContributionActionResultForViewer(
            outcome.result,
            viewerCapabilities,
            {
              approvalPolicy: outcome.approvalPolicy,
              providerDashboardMode,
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

/**
 * Streams the durable updated-receipt PDF for a stored snapshot (#263).
 * Binary responses pass through `withPlatformOperation` untouched — its error
 * normalization only rewrites non-OK `application/json` bodies.
 */
export const GET_RECEIPT_SNAPSHOT_PDF = withPlatformOperation(
  async ({ supabaseAdmin, auth, requestId, routeContext }) => {
    try {
      const snapshotId = await getRouteParam(
        routeContext,
        "snapshotId",
        "Missing receipt snapshot id.",
      );

      // Tenant policy names the capability required to generate updated
      // receipt PDFs; enforce it before touching the snapshot (ADR-CD-024).
      const receiptContext = await loadReceiptDeliveryContext({
        supabaseAdmin,
        tenantId: auth.tenantId,
        donorId: null,
      });
      assertReceiptSnapshotPdfCapability({
        policy: receiptContext.policy,
        viewerCapabilities: resolveContributionCapabilities(auth),
      });

      const snapshot = await supabaseAdmin
        .from("contribution_receipt_snapshots")
        .select("donation_id")
        .eq("tenant_id", auth.tenantId)
        .eq("id", snapshotId)
        .maybeSingle();
      if (snapshot.error)
        throw new Error("Could not check the receipt snapshot.");
      if (!snapshot.data?.donation_id)
        throw new ApiHttpError(404, "Receipt snapshot not found.");
      const posted = await supabaseAdmin
        .from("posted_gifts")
        .select("id")
        .eq("tenant_id", auth.tenantId)
        .eq("donation_id", snapshot.data.donation_id)
        .maybeSingle();
      if (posted.error) throw new Error("Could not check the posted gift.");
      if (posted.data) {
        const facts = await supabaseAdmin
          .from("gift_receipt_facts")
          .select("id")
          .eq("tenant_id", auth.tenantId)
          .eq("posted_gift_id", posted.data.id)
          .limit(1)
          .maybeSingle();
        if (facts.error) throw new Error("Could not check the posted receipt.");
        if (facts.data)
          return new NextResponse(null, {
            status: 307,
            headers: {
              location: `/api/admin/contributions/${encodeURIComponent(snapshot.data.donation_id)}/receipt-file/pdf`,
              "cache-control": "private, no-store",
            },
          });
      }

      const rendered = await renderContributionReceiptSnapshotPdf({
        supabaseAdmin,
        tenantId: auth.tenantId,
        snapshotId,
      });

      // Sanitize the filename to safe token characters. Snapshot ids are
      // DB-generated UUIDs today, but a stray quote or control character would
      // otherwise produce a malformed Content-Disposition header value.
      const safeFilename = rendered.filename.replace(/[^\w.-]/g, "_");

      return new NextResponse(Buffer.from(rendered.pdf), {
        headers: {
          "cache-control": "no-store",
          "content-disposition": `attachment; filename="${safeFilename}"`,
          "content-type": rendered.contentType,
        },
      });
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to render the updated receipt PDF.",
        requestId,
      );
    }
  },
  { capability: "admin.gifts.manage" },
);
