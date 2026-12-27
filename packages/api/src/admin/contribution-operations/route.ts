import { requestScopeOf } from "@asym/auth/context";
import type { AuthenticatedContext } from "@asym/auth/context";
import { after, NextResponse } from "next/server";
import { z } from "zod";

import {
  assertExpectedRevisionMatches,
  assertReasonAndConfirmation,
} from "./action-runtime";
import { directContributionCapabilityForAction } from "./action-capabilities";
import type { ContributionActionAnswer } from "./answers";
import {
  CORRECTED_RECEIPT_BOUNDARY_MESSAGE,
  RECEIPT_IN_PROGRESS_MESSAGE,
  RETURNED_GIFT_MESSAGE,
  RETURNED_GIFT_REFUSAL,
  UNPOSTED_LINE_BASED_RECEIPT_REASON,
  describePostingCommandRefusal,
  describeReceiptResendRefusal,
} from "./catalog";
import type { PostingCommandRefusalDescriptor } from "./catalog";
import { contributionPayloadSchema, parseContributionCommand } from "./command";
import type { ContributionDetail } from "./detail-read-model";
import { loadCorrectionApprovalPolicy } from "./operations";
import { resolveContributionCapabilities } from "./permissions";
import { getContributionActionPolicy } from "./policy";
import { loadContributionDetailFromSupabase } from "./store";
import { CONTRIBUTION_ACTION_TYPES } from "./types";
import type { ContributionCommand } from "./command";
import type { ContributionActionResult, ContributionActionType } from "./types";
import { projectContributionActionResultForViewer } from "./viewer-projection";
import {
  LIVE_SOURCE_SURFACES,
  approveStagedGiftArgs,
  closeReturnedGiftArgs,
  relinkStagedGiftDonorArgs,
  requestReceiptResendArgs,
} from "./session-command-args";
import type { LiveSourceSurface } from "./session-command-args";
import { staffRefusalError } from "../../identity/staff-refusal";
import { requireRefundProof } from "./refund-proof";
import { revalidateAdminContributionsCache } from "../../shared/cache-tags";
import {
  ApiHttpError,
  ensureJsonBody,
  toErrorResponse,
} from "../../shared/http-errors";
import { asString, isRecord, isText } from "../../shared/json-coerce";
import type { RequestSessionClient } from "../../shared/request-session-client";
import type { OperationContext } from "../../shared/with-operation";
import { withOperation } from "../../shared/with-operation";
import { dispatchWorkflowEvent } from "../../workflows/dispatch";
import { CONTRIBUTION_RECEIPT_RESEND_EVENT } from "../../workflows/events";

export { GET } from "./detail-get";

export { projectContributionActionResultForViewer } from "./viewer-projection";

const actionTypeSchema = z.enum(CONTRIBUTION_ACTION_TYPES);

const RECEIPT_REQUEST_KEY = /^[A-Za-z0-9:_./-]{16,200}$/;

const donorStatusSchema = z
  .string()
  .transform((value) => value.trim().toLowerCase());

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

function isLiveAction(actionType: ContributionActionType): boolean {
  return (
    actionType === "approve_staged_gift" ||
    actionType === "donor_relink" ||
    actionType === "resend_receipt"
  );
}

export const actionRequestSchema = z
  .object({
    contributionId: z.guid(),
    stagedGiftId: z.guid().nullable().optional(),
    actionType: actionTypeSchema,
    sourceSurface: z.string().max(64).optional(),
    reason: z.string().max(1000).nullable().optional(),
    confirmationToken: z.string().max(200).nullable().optional(),
    expectedRevision: z.string().max(200).nullable().optional(),
    expectedStagedGiftUpdatedAt: z.string().max(100).nullable().optional(),
    idempotencyKey: z.string().max(200).nullable().optional(),
    payload: contributionPayloadSchema.default({}),
    receiptEvidence: receiptEvidenceSchema.optional(),
  })
  .superRefine((body, ctx) => {
    if (
      isLiveAction(body.actionType) &&
      !LIVE_SOURCE_SURFACES.some((surface) => surface === body.sourceSurface)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["sourceSurface"],
        message: "Reload the page and start the action again.",
      });
    }

    if (
      body.actionType === "resend_receipt" &&
      !RECEIPT_REQUEST_KEY.test(body.idempotencyKey ?? "")
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["idempotencyKey"],
        message: "Reload the gift and confirm the receipt again.",
      });
    }

    if (
      body.receiptEvidence &&
      (body.actionType !== "resend_receipt" ||
        !body.stagedGiftId ||
        !z.guid().safeParse(body.idempotencyKey).success ||
        !z.guid().safeParse(body.payload.resendOf).success ||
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

type ActionRequest = z.infer<typeof actionRequestSchema>;

const RETIRED_LEGACY_REFUND_MESSAGE =
  "Legacy direct refunds are retired. Use the Posted gift requests panel on the contribution detail screen for posted-gift refunds.";

const RETIRED_LEGACY_CORRECTION_MESSAGE =
  "Legacy contribution corrections are retired. Use the Posted gift requests panel on the contribution detail screen for posted-gift corrections, or allocation review before posting.";

function refusalError(
  error: { code?: string; hint?: unknown },
  described: PostingCommandRefusalDescriptor,
): ApiHttpError {
  return (
    staffRefusalError({
      code: error.code,
      hint: isText(error.hint) ? error.hint : undefined,
    }) ?? new ApiHttpError(described.status, described.message)
  );
}

function sourceSurfaceOf(body: ActionRequest): LiveSourceSurface {
  const surface = LIVE_SOURCE_SURFACES.find(
    (candidate) => candidate === body.sourceSurface,
  );

  if (!surface) {
    throw new ApiHttpError(400, "Reload the page and start the action again.");
  }

  return surface;
}

function requireExpectedUpdatedAt(
  body: ActionRequest,
  missing: string,
): string {
  const expected = body.expectedStagedGiftUpdatedAt?.trim() ?? "";

  if (!expected) {
    throw new ApiHttpError(400, missing);
  }

  return expected;
}

interface ActionContext {
  body: ActionRequest;
  command: ContributionCommand;
  session: RequestSessionClient;
  auth: AuthenticatedContext;
  detail: ContributionDetail;
  stagedGiftId: string;
  surface: LiveSourceSurface;
}

interface ActionOutcome {
  result: Omit<ContributionActionResult, "canonicalContribution">;
  status: 200 | 202;
  replay: boolean;
  afterResponse?: () => Promise<void>;
}

interface CloseReturnedGiftOutcome {
  closed: boolean;
  changed: boolean;
}

async function closeReturnedGift(
  context: ActionContext,
): Promise<CloseReturnedGiftOutcome> {
  try {
    const { data, error } = await context.session.rpc(
      "close_returned_staged_gift",
      closeReturnedGiftArgs({
        tenantId: context.auth.tenantId,
        stagedGiftId: context.stagedGiftId,
      }),
    );

    if (error) {
      console.error("[contributions] returned_gift_close_failed", {
        code: error.code ?? null,
      });

      return { closed: false, changed: false };
    }

    const answer = isRecord(data) ? data : {};
    const status = asString(answer.status);

    return {
      closed: status === "refunded" || status === "voided",
      changed: answer.changed === true,
    };
  } catch {
    console.error("[contributions] returned_gift_close_failed", {
      code: null,
    });

    return { closed: false, changed: false };
  }
}

async function approve(context: ActionContext): Promise<ActionOutcome> {
  const expectedUpdatedAt = requireExpectedUpdatedAt(
    context.body,
    "Required approval details are missing. Reload the gift detail and try again.",
  );

  const { data, error } = await context.session.rpc(
    "approve_and_post_staged_gift",
    approveStagedGiftArgs({
      tenantId: context.auth.tenantId,
      stagedGiftId: context.stagedGiftId,
      expectedUpdatedAt,
      idempotencyKey: context.body.idempotencyKey,
      reason: context.body.reason,
    }),
  );

  if (error) {
    if (
      error.code === "23514" &&
      error.message.trim() === RETURNED_GIFT_REFUSAL
    ) {
      const settled = await closeReturnedGift(context);

      if (settled.changed) {
        revalidateAdminContributionsCache(context.auth.tenantId);
      }

      if (settled.closed) {
        throw refusalError(error, {
          status: 409,
          message: RETURNED_GIFT_MESSAGE,
          stale: true,
        });
      }
    }

    throw refusalError(
      error,
      describePostingCommandRefusal(
        error,
        "Failed to approve and post staged gift.",
      ),
    );
  }

  const answer = isRecord(data) ? data : {};
  const replay = answer.duplicate === true;

  return {
    status: 200,
    replay,
    result: {
      auditEventId: asString(answer.posted_gift_id) ?? "",
      idempotentReplay: replay,
      taskIds: [],
    },
  };
}

async function relink(context: ActionContext): Promise<ActionOutcome> {
  if (context.command.type !== "donor_relink" || !context.command.donorId) {
    throw new ApiHttpError(400, "donorId is required.");
  }

  const expectedUpdatedAt = requireExpectedUpdatedAt(
    context.body,
    "Required donor relink details are missing. Reload the gift detail and try again.",
  );

  const reason = context.body.reason?.trim() ?? "";

  if (reason.length < 3 || reason.length > 500) {
    throw new ApiHttpError(
      400,
      "Enter a relink reason between 3 and 500 characters before saving.",
    );
  }

  const donorRead = await context.session
    .from("donors")
    .select("status")
    .eq("tenant_id", context.auth.tenantId)
    .eq("id", context.command.donorId)
    .maybeSingle();

  if (donorRead.error) {
    throw refusalError(
      donorRead.error,
      describePostingCommandRefusal(
        donorRead.error,
        "Failed to read donor status.",
      ),
    );
  }

  const donorStatus = donorStatusSchema.safeParse(donorRead.data?.status);

  if (donorStatus.success && donorStatus.data === "archived") {
    throw new ApiHttpError(
      409,
      "That donor is archived. Choose another donor.",
    );
  }

  const { data, error } = await context.session.rpc(
    "relink_staged_gift_donor",
    relinkStagedGiftDonorArgs({
      tenantId: context.auth.tenantId,
      stagedGiftId: context.stagedGiftId,
      donorId: context.command.donorId,
      expectedUpdatedAt,
      reason,
      surface: context.surface,
    }),
  );

  if (error) {
    throw refusalError(
      error,
      describePostingCommandRefusal(
        error,
        "Failed to relink staged gift donor.",
      ),
    );
  }

  const correctionId = isRecord(data) ? asString(data.correction_id) : null;

  return {
    status: 200,
    replay: false,
    result: {
      auditEventId: correctionId ?? "",
      correctionId,
      taskIds: [],
    },
  };
}

async function resend(context: ActionContext): Promise<ActionOutcome> {
  if (context.command.type !== "resend_receipt") {
    throw new ApiHttpError(400, "Unsupported contribution action.");
  }

  const stagedStatus = context.detail.stagedGift?.status;

  if (
    context.command.expectedFactsVersion === undefined &&
    context.detail.isLineBasedGift &&
    stagedStatus !== "posted" &&
    stagedStatus !== "refunded"
  ) {
    throw new ApiHttpError(409, UNPOSTED_LINE_BASED_RECEIPT_REASON);
  }

  if (
    !context.detail.donor &&
    context.command.expectedFactsVersion === undefined
  ) {
    throw new ApiHttpError(409, "Cannot send a receipt without a donor.");
  }

  const requestKey = context.body.idempotencyKey ?? "";
  const resendOf = context.command.resendOf ?? null;
  const evidence = context.body.receiptEvidence ?? null;

  const { data, error } = await context.session.rpc(
    "request_receipt_resend",
    requestReceiptResendArgs({
      tenantId: context.auth.tenantId,
      donationId: context.body.contributionId,
      stagedGiftId: context.stagedGiftId,
      resendOf,
      requestKey,
      surface: context.surface,
      expectedFactsVersion: context.command.expectedFactsVersion,
      copy: context.command.copy,
      evidence,
      replayOnly: Boolean(
        context.body.expectedRevision &&
        context.detail.revision &&
        context.body.expectedRevision !== context.detail.revision,
      ),
    }),
  );

  if (error) {
    if (error.message === "receipt_email_unavailable") {
      throw new ApiHttpError(409, "Cannot send a receipt without donor email.");
    }

    throw refusalError(error, describeReceiptResendRefusal(error));
  }

  const answer = isRecord(data) ? data : {};

  if (answer.outcome === "not_due") {
    throw new ApiHttpError(409, "No receipt is due for this gift.");
  }

  if (answer.outcome === "in_progress") {
    throw new ApiHttpError(409, RECEIPT_IN_PROGRESS_MESSAGE);
  }

  const dispatchRequestId = asString(answer.dispatch_request_id);

  if (
    (answer.outcome !== "queued" && answer.outcome !== "replay") ||
    !dispatchRequestId
  ) {
    throw new ApiHttpError(
      503,
      "The receipt could not be queued. Retry with the same request.",
    );
  }

  const replay = answer.outcome === "replay";
  const current = isRecord(answer.current) ? answer.current : null;
  const requestedBy = requestScopeOf(context.auth)?.assignmentId ?? null;
  const tenantId = context.auth.tenantId;
  const stagedGiftId = context.stagedGiftId;
  const donationId = context.body.contributionId;

  return {
    status: 202,
    replay,
    result: {
      auditEventId: dispatchRequestId,
      ...(current && {
        receiptRequest: {
          state: asString(current.state),
          factsVersion:
            z.number().safeParse(current.facts_version).data ?? null,
        },
      }),
      idempotentReplay: replay,
      taskIds: [],
      providerOutcome: {
        provider: "resend",
        status: replay ? "recorded" : "queued",
        referenceId: dispatchRequestId,
      },
    },
    afterResponse: replay
      ? undefined
      : async () => {
          try {
            const handoff = await dispatchWorkflowEvent({
              name: CONTRIBUTION_RECEIPT_RESEND_EVENT,
              envelope: {
                tenantId,
                workflowName: CONTRIBUTION_RECEIPT_RESEND_EVENT,
                schemaVersion: 1,
                subject: { type: "staged_gift", id: stagedGiftId },
                dispatchRequestId,
                context: { donationId, resendOf, requestedBy },
              },
              dedupeId: `${CONTRIBUTION_RECEIPT_RESEND_EVENT}:${dispatchRequestId}`,
            });

            if (!handoff.dispatched) {
              console.error("[contributions] receipt_resend_handoff_failed");
            }
          } catch {
            console.error("[contributions] receipt_resend_handoff_failed");
          }
        },
  };
}

const LIVE_ACTIONS: Readonly<
  Record<
    "approve_staged_gift" | "donor_relink" | "resend_receipt",
    (context: ActionContext) => Promise<ActionOutcome>
  >
> = {
  approve_staged_gift: approve,
  donor_relink: relink,
  resend_receipt: resend,
};

function stagedGiftOf(
  body: ActionRequest,
  command: ContributionCommand,
  detail: ContributionDetail,
): string {
  const requested =
    body.stagedGiftId ??
    ("stagedGiftId" in command ? command.stagedGiftId : undefined) ??
    null;

  const current = detail.stagedGift?.id ?? null;

  if (
    !current ||
    (requested && requested.toLowerCase() !== current.toLowerCase())
  ) {
    throw new ApiHttpError(404, "Staged gift not found for contribution.");
  }

  return current;
}

export function contributionActionHandler(
  loadDetail: typeof loadContributionDetailFromSupabase,
) {
  return async ({
    request,
    sessionClient,
    auth,
    requestId,
  }: OperationContext) => {
    try {
      const body = actionRequestSchema.parse(await ensureJsonBody(request));

      const actionType = body.actionType;

      const proofRefusal = await requireRefundProof(
        actionType,
        request,
        auth,
        sessionClient,
      );

      if (proofRefusal) {
        return proofRefusal;
      }

      if (actionType === "refund") {
        throw new ApiHttpError(410, RETIRED_LEGACY_REFUND_MESSAGE);
      }

      if (
        actionType !== "approve_staged_gift" &&
        actionType !== "donor_relink" &&
        actionType !== "resend_receipt"
      ) {
        throw new ApiHttpError(410, RETIRED_LEGACY_CORRECTION_MESSAGE);
      }

      const run = LIVE_ACTIONS[actionType];

      const viewerCapabilities = resolveContributionCapabilities(auth);
      const capability = directContributionCapabilityForAction(actionType);

      if (!viewerCapabilities.includes(capability)) {
        throw new ApiHttpError(403, `Forbidden: requires ${capability}`);
      }

      const command = parseContributionCommand(actionType, body.payload);

      if (command.type === "resend_receipt" && command.currentReceipt) {
        throw new ApiHttpError(409, CORRECTED_RECEIPT_BOUNDARY_MESSAGE);
      }

      const surface = sourceSurfaceOf(body);

      assertReasonAndConfirmation(
        {
          reason: body.reason ?? null,
          confirmationToken: body.confirmationToken ?? null,
          command,
        },
        getContributionActionPolicy({ actionType }),
      );

      const readDetail = async () =>
        await loadDetail({
          sessionClient,
          tenantId: auth.tenantId,
          contributionId: body.contributionId,
        });

      const detail = await readDetail();
      const stagedGiftId = stagedGiftOf(body, command, detail);

      if (
        command.type !== "resend_receipt" ||
        command.expectedFactsVersion === undefined
      ) {
        assertExpectedRevisionMatches(
          { expectedRevision: body.expectedRevision ?? null },
          detail,
        );
      }

      const outcome = await run({
        body,
        command,
        session: sessionClient,
        auth,
        detail,
        stagedGiftId,
        surface,
      });

      if (outcome.afterResponse) {
        after(outcome.afterResponse);
      }

      if (!outcome.replay) {
        revalidateAdminContributionsCache(auth.tenantId);
      }

      const [canonicalContribution, approvalPolicy] = await Promise.all([
        readDetail(),
        loadCorrectionApprovalPolicy(sessionClient, auth.tenantId, "crm"),
      ]);

      const result = projectContributionActionResultForViewer(
        { ...outcome.result, canonicalContribution },
        viewerCapabilities,
        { approvalPolicy },
      );

      return NextResponse.json(
        { result, requestId } satisfies ContributionActionAnswer,
        { status: outcome.status },
      );
    } catch (error) {
      return toErrorResponse(
        error,
        "Failed to execute contribution action.",
        requestId,
      );
    }
  };
}

export const POST = withOperation(
  contributionActionHandler(loadContributionDetailFromSupabase),
  { capability: "admin.gifts.manage" },
);

export {
  postedPolicyGET,
  postedPolicyPUT,
  postedChangesGET,
  postedChangesPOST,
  postedChangesPATCH,
  postedSplitPreviewGET,
} from "./posted-change-routes";

export { parkedGET, parkedPOST } from "./parked";
