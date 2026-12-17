import { requestScopeOf } from "@asym/auth/context";
import type { AuthenticatedContext } from "@asym/auth/context";
import { mutationMediaType } from "@asym/auth/request-headers";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { executeContributionAction } from "./actions";
import type { ContributionActionAnswer } from "./answers";
import { contributionPayloadSchema, parseContributionCommand } from "./command";
import { createContributionActionDependencies } from "./dependencies";
import { loadCorrectionApprovalPolicy } from "./operations";
import {
  hasContributionPermission,
  resolveContributionCapabilities,
} from "./permissions";
import { requireRefundProof } from "./refund-proof";
import {
  CONTRIBUTION_ACTION_TYPES,
  CONTRIBUTION_SOURCE_SURFACES,
} from "./types";
import type { ContributionPermission } from "./types";
import { projectContributionActionResultForViewer } from "./viewer-projection";
import {
  isLinkedReceiptReplay,
  readGiftReceiptAttempt,
} from "../../giving/receipt-attempt";
import { sendStagedGiftReceipt } from "../../giving/receipts";
import type { LinkedReceiptAuthorization } from "../../giving/receipts";
import { staffRefusalError } from "../../identity/staff-refusal";
import { revalidateAdminContributionsCache } from "../../shared/cache-tags";
import {
  ApiHttpError,
  ensureJsonBody,
  toErrorResponse,
} from "../../shared/http-errors";
import { isRecord, isText } from "../../shared/json-coerce";
import {
  createRequestSessionClient,
  requestCarriesSupabaseSession,
} from "../../shared/request-session-client";
import type { RequestSessionClient } from "../../shared/request-session-client";
import { withPlatformOperation } from "../../shared/with-operation";
import type { OperationRouteContext } from "../../shared/with-operation";
import { sessionActionPOST } from "./session-actions";

export { GET } from "./detail-get";

export { projectContributionActionResultForViewer } from "./viewer-projection";

export { sessionActionRequestSchema } from "./session-actions";

const actionTypeSchema = z.enum(CONTRIBUTION_ACTION_TYPES);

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

const currentReceiptEmailSelection = z.object({
  adjustmentId: z.guid(),
  choice: z.literal("email"),
});

const actionRequestFields = z.object({
  contributionId: z.guid(),
  stagedGiftId: z.guid().nullable().optional(),
  actionType: actionTypeSchema,
  sourceSurface: sourceSurfaceSchema.default("api"),
  reason: z.string().max(1000).nullable().optional(),
  confirmationToken: z.string().max(200).nullable().optional(),
  expectedRevision: z.string().max(200).nullable().optional(),
  expectedStagedGiftUpdatedAt: z.string().max(100).nullable().optional(),
  idempotencyKey: z.string().max(200).nullable().optional(),
  payload: contributionPayloadSchema.default({}),
  receiptEvidence: receiptEvidenceSchema.optional(),
});

type ActionRequest = z.infer<typeof actionRequestFields>;

function hasReceiptLink(body: ActionRequest): body is ActionRequest & {
  receiptEvidence: z.infer<typeof receiptEvidenceSchema>;
  stagedGiftId: string;
  idempotencyKey: string;
  payload: { resendOf: string };
} {
  return (
    body.receiptEvidence !== undefined &&
    body.actionType === "resend_receipt" &&
    isText(body.stagedGiftId) &&
    body.stagedGiftId.length > 0 &&
    z.guid().safeParse(body.idempotencyKey).success &&
    z.guid().safeParse(body.payload.resendOf).success
  );
}

export const actionRequestSchema = actionRequestFields
  .superRefine((body, ctx) => {
    if (
      body.receiptEvidence &&
      (!hasReceiptLink(body) ||
        (body.payload.currentReceipt !== undefined &&
          !currentReceiptEmailSelection.safeParse(body.payload.currentReceipt)
            .success))
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Review the receipt delivery before authorizing a resend.",
      });
    }
  })
  .transform((body) =>
    body.actionType === "resend_receipt" && isText(body.payload.resendOf)
      ? {
          ...body,
          payload: {
            ...body.payload,
            resendOf: body.payload.resendOf.trim().toLowerCase(),
          },
        }
      : body,
  );

function actorPermissionsFromAuth(
  auth: AuthenticatedContext,
): ContributionPermission[] {
  return hasContributionPermission(auth, "finance:manage_contributions")
    ? ["finance:manage_contributions"]
    : [];
}

async function resolveCallerSessionForAction(input: {
  reconcile: boolean;
  request: NextRequest;
  auth: AuthenticatedContext;
}): Promise<
  | { ok: true; sessionClient: RequestSessionClient | undefined }
  | { ok: false; response: NextResponse }
> {
  if (!input.reconcile) {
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

function receiptAuthorizationError(code: string, hint?: string) {
  const refusal = staffRefusalError({ code, hint });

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

export const receiptResendPOST = withPlatformOperation(
  async ({ request, supabaseAdmin, auth, requestId }) => {
    let evidenceCommand = false;

    try {
      const body = actionRequestSchema.parse(await ensureJsonBody(request));

      const retiredCurrentReceipt =
        body.actionType === "resend_receipt" &&
        body.payload.currentReceipt !== undefined;

      const linkedEvidenceResend =
        !retiredCurrentReceipt && hasReceiptLink(body);

      evidenceCommand = linkedEvidenceResend;
      const refusal = await requireRefundProof(body.actionType, request, auth);

      if (refusal) {
        return refusal;
      }

      const callerSession = await resolveCallerSessionForAction({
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

      const dependencies = createContributionActionDependencies(supabaseAdmin);

      let replayed = false;
      let expectedRevision = body.expectedRevision ?? null;

      if (linkedEvidenceResend) {
        const evidence = body.receiptEvidence;
        const { stagedGiftId } = body;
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

        const requestKey = body.idempotencyKey;
        const parentId = body.payload.resendOf;

        if (
          expectedRevision &&
          isLinkedReceiptReplay(
            await readGiftReceiptAttempt(
              supabaseAdmin,
              auth.tenantId,
              stagedGiftId,
            ),
            parentId,
            requestKey,
          )
        ) {
          expectedRevision = null;
        }

        const appendAudit = dependencies.appendAuditEvent;
        dependencies.appendAuditEvent = async (event) => {
          if (replayed) {
            const previous = await supabaseAdmin
              .from("contribution_operation_audit_events")
              .select("id")
              .eq("tenant_id", auth.tenantId)
              .eq("donation_id", body.contributionId)
              .eq("staged_gift_id", stagedGiftId)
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
          async authorize(tenantId, deliveryId) {
            const { data, error } = await session.rpc(
              "authorize_receipt_resend",
              {
                p_tenant_id: tenantId,
                p_delivery_id: deliveryId,
                p_identifier: evidence.identifier,
                p_kind: evidence.kind,
                p_reference: evidence.reference,
              },
            );

            if (error) {
              throw receiptAuthorizationError(error.code, error.hint);
            }

            if (!z.literal(true).safeParse(data).success) {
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
        isText(error.code) &&
        ["40001", "42501", "P0002", "22023"].includes(error.code) &&
        !(error instanceof ApiHttpError)
      ) {
        return toErrorResponse(
          receiptAuthorizationError(
            error.code,
            isText(error.hint) ? error.hint : undefined,
          ),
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

async function namesReceiptResend(request: NextRequest): Promise<boolean> {
  if (mutationMediaType(request) !== "application/json") {
    return false;
  }

  try {
    const body = await ensureJsonBody(request.clone());

    return isRecord(body) && body.actionType === "resend_receipt";
  } catch {
    return false;
  }
}

export async function POST(
  request: NextRequest,
  routeContext?: OperationRouteContext,
) {
  return (await namesReceiptResend(request))
    ? await receiptResendPOST(request, routeContext)
    : await sessionActionPOST(request, routeContext);
}

export {
  postedPolicyPUT,
  postedChangesGET,
  postedChangesPOST,
  postedChangesPATCH,
} from "./posted-change-routes";

export { parkedGET, parkedPOST } from "./parked";
