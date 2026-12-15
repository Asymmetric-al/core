import type { AuthenticatedContext } from "@asym/auth/context";
import { NextResponse } from "next/server";
import { z } from "zod";

import {
  assertExpectedRevisionMatches,
  assertReasonAndConfirmation,
} from "./action-runtime";
import { directContributionCapabilityForAction } from "./action-capabilities";
import type { ContributionActionAnswer } from "./answers";
import {
  RETURNED_GIFT_REFUSAL,
  describePostingCommandRefusal,
} from "./catalog";
import type { PostingCommandRefusalDescriptor } from "./catalog";
import { parseContributionCommand } from "./command";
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
import { asString, isRecord } from "../../shared/json-coerce";
import type { RequestSessionClient } from "../../shared/request-session-client";
import { withOperation } from "../../shared/with-operation";

const actionTypeSchema = z.enum(CONTRIBUTION_ACTION_TYPES);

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

function isLiveAction(actionType: ContributionActionType): boolean {
  return actionType === "approve_staged_gift" || actionType === "donor_relink";
}

export const sessionActionRequestSchema = z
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
    payload: z.record(z.string(), z.unknown()).default({}),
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

type ActionRequest = z.infer<typeof sessionActionRequestSchema>;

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
      hint: typeof error.hint === "string" ? error.hint : undefined,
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
  replay: boolean;
}

async function closeReturnedGift(context: ActionContext): Promise<void> {
  try {
    const { error } = await context.session.rpc(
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
    }
  } catch {
    console.error("[contributions] returned_gift_close_failed", {
      code: null,
    });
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
      await closeReturnedGift(context);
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
    replay: false,
    result: {
      auditEventId: correctionId ?? "",
      correctionId,
      taskIds: [],
    },
  };
}

const LIVE_ACTIONS: Readonly<
  Record<
    "approve_staged_gift" | "donor_relink",
    (context: ActionContext) => Promise<ActionOutcome>
  >
> = {
  approve_staged_gift: approve,
  donor_relink: relink,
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

export const sessionActionPOST = withOperation(
  async ({ request, sessionClient, auth, requestId }) => {
    try {
      const body = sessionActionRequestSchema.parse(
        await ensureJsonBody(request),
      );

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
        actionType !== "donor_relink"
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
        await loadContributionDetailFromSupabase({
          sessionClient,
          tenantId: auth.tenantId,
          contributionId: body.contributionId,
        });

      const detail = await readDetail();
      const stagedGiftId = stagedGiftOf(body, command, detail);

      assertExpectedRevisionMatches(
        { expectedRevision: body.expectedRevision ?? null },
        detail,
      );

      const outcome = await run({
        body,
        command,
        session: sessionClient,
        auth,
        detail,
        stagedGiftId,
        surface,
      });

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

      return NextResponse.json({
        result,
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
