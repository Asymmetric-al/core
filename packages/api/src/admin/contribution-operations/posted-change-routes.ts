import type { AuthenticatedContext, Capability } from "@asym/auth/context";
import { hasContextCapability, requireCapability } from "@asym/auth/context";
import { toJsonObject } from "@asym/database/types";
import type { Json } from "@asym/database/types";
import { NextResponse } from "next/server";
import { z } from "zod";

import {
  APPROVAL_OWNERSHIP_MODES,
  secondApproverAmountSchema,
} from "./approval-policy-answer";
import { onlinePaymentSchema, onlinePaymentText } from "./online-payment";
import { donorChangeEffect } from "./posted-change-effect";
import { postedChangeCommand } from "./types";
import type { PostedChangeAction } from "./types";
import { databaseStaffRefusal } from "../../identity/staff-refusal";
import {
  ApiHttpError,
  ensureJsonBody,
  toErrorResponse,
} from "../../shared/http-errors";
import type { OperationContext } from "../../shared/with-operation";
import { withOperation } from "../../shared/with-operation";

const confirmation = { reason: z.string(), confirmed: z.boolean() };

const reviewedVersion = z.string().min(1).optional();

const REVIEW_CHANGED =
  "What the donor will see has changed. Read it again, then confirm.";

const policy = z.strictObject({
  ownershipMode: z.enum(APPROVAL_OWNERSHIP_MODES),
  stronger: z.array(z.string()),
  suppressed: z.array(z.string()),
  ...confirmation,
});

const reviewedPolicy = policy.extend({
  secondApproverAmountCents: secondApproverAmountSchema,
  revision: z.string(),
});

const POLICY_CHANGED =
  "The approval policy changed while you were reviewing it. Nothing was saved. Read the policy again before you save.";

const changeCommand = postedChangeCommand({
  giftId: z.guid(),
  key: z.guid(),
  direct: z.boolean().default(false),
  execute: z.boolean().default(false),
  revision: z.number().int().nonnegative(),
  reviewedVersion,
  ...confirmation,
});

type ChangeMode = "status" | "execute" | "request";

function changeMode(flags: { direct: boolean; execute: boolean }): ChangeMode {
  if (flags.direct) {
    return "status";
  }

  return flags.execute ? "execute" : "request";
}

const change = changeCommand
  .refine(({ direct, execute }) => !(direct && execute), {
    message: "Ask for the status of a change or carry it out, not both.",
  })
  .transform((body) => ({ ...body, mode: changeMode(body) }));

const decision = z.strictObject({
  requestId: z.guid(),
  decision: z.enum(["approve", "reject"]),
  reviewedVersion,
  ...confirmation,
});

const wholeNumber = z.string().regex(/^\d+$/).transform(Number);

const splitPreview = z.strictObject({
  giftId: z.guid(),
  action: z.enum(["refund", "amount_correction"]),
  amountCents: wholeNumber.pipe(z.number().int().positive()),
  revision: wholeNumber.pipe(z.int32().nonnegative()),
});

const effectQuestion = z.union([
  postedChangeCommand({
    giftId: z.guid(),
    revision: z.int32().nonnegative(),
  }),
  z.strictObject({
    giftId: z.guid(),
    revision: z.int32().nonnegative(),
    requestId: z.guid(),
  }),
]);

function requireProposalCapability(
  auth: AuthenticatedContext,
  action: PostedChangeAction,
) {
  if (action === "refund") {
    requireCapability(auth, "contributions.run_refunds");
  } else if (!hasContextCapability(auth, "contributions.apply_corrections")) {
    requireCapability(auth, "contributions.request_corrections");
  }
}

function onlinePaymentRefusal(details?: string | null) {
  const fallback =
    "This amount is higher than the online payment left for this gift.";

  try {
    const payment = onlinePaymentSchema.parse(JSON.parse(details ?? "null"));

    return onlinePaymentText(payment)?.refusal ?? fallback;
  } catch {
    return fallback;
  }
}

function result(
  data: Json,
  error: { code: string; message: string; details?: string | null } | null,
  conflict = "The gift or request changed. Refresh it before continuing.",
) {
  if (error) {
    const staffRefusal = databaseStaffRefusal(error);

    if (staffRefusal) {
      return staffRefusal;
    }

    if (error.code === "P2671") {
      throw new ApiHttpError(400, onlinePaymentRefusal(error.details));
    }

    if (error.code === "42501" || error.code === "22004") {
      throw new ApiHttpError(
        403,
        "You do not have permission for this request.",
      );
    }

    if (error.code === "P0002") {
      throw new ApiHttpError(404, "Gift or request not found.");
    }

    if (error.code === "22023" || error.code === "22P02") {
      throw new ApiHttpError(
        400,
        error.code === "22023" ? error.message : "Invalid identifier.",
      );
    }

    if (
      error.code === "40001" ||
      error.code === "55000" ||
      error.code === "55P03"
    ) {
      throw new ApiHttpError(
        409,
        error.message === REVIEW_CHANGED ? REVIEW_CHANGED : conflict,
      );
    }

    if (error.code === "23505") {
      throw new ApiHttpError(
        409,
        "This request key belongs to another proposal.",
      );
    }

    throw new ApiHttpError(500, "Could not load or record the approval.");
  }

  return NextResponse.json(data, {
    headers: { "Cache-Control": "private, no-store" },
  });
}

export const postedPolicyGET = withOperation(
  async ({ requestId, sessionClient }) => {
    try {
      const { data, error } = await sessionClient.rpc(
        "read_contribution_approval_policy",
        {},
      );

      return result(data, error);
    } catch (error) {
      return toErrorResponse(
        error,
        "Could not load the approval policy.",
        requestId,
      );
    }
  },
  { capability: "contributions.manage_settings" },
);

export const postedPolicyPUT = withOperation(
  async ({ request, requestId, sessionClient }) => {
    try {
      const body = z
        .union([reviewedPolicy, policy])
        .parse(await ensureJsonBody(request));

      const command = {
        p_mode: body.ownershipMode,
        p_stronger: body.stronger,
        p_suppressed: body.suppressed,
        p_reason: body.reason,
        p_confirmed: body.confirmed,
      };

      const { data, error } = await sessionClient.rpc(
        "set_contribution_approval_policy",
        "revision" in body
          ? {
              ...command,
              p_second_approver_amount_cents: body.secondApproverAmountCents,
              p_revision: body.revision,
            }
          : command,
      );

      return result(data, error, POLICY_CHANGED);
    } catch (error) {
      return toErrorResponse(
        error,
        "Could not set the approval policy.",
        requestId,
      );
    }
  },
  { capability: "contributions.manage_settings" },
);

export function postedChangesHandler(
  requireChangeCapability: (
    auth: AuthenticatedContext,
    capability: Capability,
  ) => void,
) {
  return async ({
    auth,
    request,
    requestId,
    sessionClient,
  }: OperationContext) => {
    try {
      const body = change.parse(await ensureJsonBody(request));

      if (body.mode === "execute") {
        requireChangeCapability(
          auth,
          body.action === "refund"
            ? "contributions.run_refunds"
            : "contributions.apply_corrections",
        );

        const { data, error } = await sessionClient.rpc(
          "apply_reviewed_gift_item",
          {
            p_gift_id: body.giftId,
            p_command: body.key,
            p_action: body.action,
            p_proposal: toJsonObject(body.proposal),
            p_revision: body.revision,
            p_reason: body.reason,
            p_confirmed: body.confirmed,
            p_reviewed_version: body.reviewedVersion ?? null,
          },
        );

        return result(data, error);
      }

      requireChangeCapability(auth, "contributions.request_corrections");

      const { data, error } =
        body.mode === "status"
          ? await sessionClient.rpc("request_contribution_change", {
              p_gift_id: body.giftId,
              p_action: body.action,
              p_proposal: toJsonObject({
                ...body.proposal,
                reviewedRevision: body.revision,
              }),
              p_reason: body.reason,
              p_confirmed: body.confirmed,
              p_key: body.key,
              p_direct: true,
            })
          : await sessionClient.rpc("request_reviewed_gift_change", {
              p_gift_id: body.giftId,
              p_command: body.key,
              p_action: body.action,
              p_proposal: toJsonObject(body.proposal),
              p_revision: body.revision,
              p_reason: body.reason,
              p_confirmed: body.confirmed,
              p_reviewed_version: body.reviewedVersion ?? null,
            });

      return result(data, error);
    } catch (error) {
      return toErrorResponse(error, "Could not request a change.", requestId);
    }
  };
}

export const postedChangesPOST = withOperation(
  postedChangesHandler(requireCapability),
  { capability: "admin.gifts.manage" },
);

export const postedChangesPATCH = withOperation(
  async ({ request, requestId, sessionClient }) => {
    try {
      const body = decision.parse(await ensureJsonBody(request));

      const { data, error } = await sessionClient.rpc(
        "decide_reviewed_gift_change",
        {
          p_request_id: body.requestId,
          p_decision: body.decision,
          p_reason: body.reason,
          p_confirmed: body.confirmed,
          p_reviewed_version: body.reviewedVersion ?? null,
        },
      );

      return result(data, error);
    } catch (error) {
      return toErrorResponse(
        error,
        "Could not decide this request.",
        requestId,
      );
    }
  },
  { capability: "contributions.approve_corrections" },
);

export const postedChangesGET = withOperation(
  async ({ request, requestId, sessionClient }) => {
    try {
      const params = new URL(request.url).searchParams;

      const args = z
        .union([
          z.strictObject({ donationId: z.guid() }),
          z.strictObject({ giftId: z.guid() }),
        ])
        .parse(Object.fromEntries(params));

      const { data, error } = await sessionClient.rpc(
        "read_contribution_change_approvals",
        {
          p_gift_id: "donationId" in args ? args.donationId : args.giftId,
          p_by_donation: "donationId" in args,
        },
      );

      return result(data, error);
    } catch (error) {
      return toErrorResponse(error, "Could not load gift requests.", requestId);
    }
  },
  { capability: "admin.gifts.manage" },
);

export const postedSplitPreviewGET = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    try {
      const params = new URL(request.url).searchParams;
      const proposed = splitPreview.parse(Object.fromEntries(params));

      requireProposalCapability(auth, proposed.action);

      const { data, error } = await sessionClient.rpc(
        "preview_posted_gift_split",
        {
          p_gift_id: proposed.giftId,
          p_revision: proposed.revision,
          p_action: proposed.action,
          p_amount_cents: proposed.amountCents,
        },
      );

      return result(data, error);
    } catch (error) {
      return toErrorResponse(error, "Could not preview a change.", requestId);
    }
  },
  { capability: "admin.gifts.manage" },
);

export const postedChangeEffectPOST = withOperation(
  async ({ auth, request, requestId, sessionClient }) => {
    try {
      const asked = effectQuestion.parse(await ensureJsonBody(request));

      if ("action" in asked) {
        requireProposalCapability(auth, asked.action);
      }

      const { data, error } = await sessionClient.rpc(
        "preview_posted_gift_change",
        {
          p_gift_id: asked.giftId,
          p_revision: asked.revision,
          p_action: "action" in asked ? asked.action : null,
          p_proposal: "action" in asked ? toJsonObject(asked.proposal) : null,
          p_request_id: "requestId" in asked ? asked.requestId : null,
        },
      );

      return result(error ? null : donorChangeEffect(data), error);
    } catch (error) {
      return toErrorResponse(error, "Could not preview a change.", requestId);
    }
  },
  { capability: "admin.gifts.manage" },
);
