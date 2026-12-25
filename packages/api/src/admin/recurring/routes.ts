import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import { hasContextCapability } from "@asym/auth/context";
import { NextResponse } from "next/server";
import { z } from "zod";

import {
  adoptInvoiceCase,
  adoptLine,
  cancelCommitmentAsStaff,
  closeMonthlyFollowUp,
  COMMITMENT_STATUSES,
  listStaffCommitments,
  STAFF_COMMITMENT_LIMIT,
} from "./service";
import type { RecurringDispatchPort } from "../../donate/recurring-contract";
import { ensureJsonBody, toErrorResponse } from "../../shared/http-errors";
import { withOperation } from "../../shared/with-operation";
import { FOLLOW_UP_ANSWERS } from "../mission-control-tasks/read-model";

import type { OperationRouteContext } from "../../shared/with-operation";

const reason = z
  .string()
  .trim()
  .min(3, "A reason of 3 to 500 characters is required.")
  .max(500, "A reason of 3 to 500 characters is required.");

const listQuery = z.object({
  donorId: z.uuid().nullable(),
  status: z.enum(COMMITMENT_STATUSES).nullable(),
  after: z.uuid().nullable(),
});

const cancelBody = z.object({
  reason,
  revision: z.int().nonnegative(),
});

const adoptBody = z.object({
  lines: z.array(adoptLine).min(1).max(50),
  reason,
});

const followUpBody = z.object({
  lastSeenAt: z.iso.datetime({
    offset: true,
    error: "Reload the follow-ups and try again.",
  }),
  outcome: z.enum(FOLLOW_UP_ANSWERS, "Choose an answer."),
  reason,
});

const requestKey = z.uuid();

function badRequest(message: string, requestId: string) {
  return NextResponse.json({ error: message, requestId }, { status: 400 });
}

async function paramOf(
  routeContext: OperationRouteContext | undefined,
  name: string,
) {
  const params = await routeContext?.params;
  const value = params?.[name];

  return z.uuid().safeParse(value);
}

export function recurringRoutes(
  deps: { dispatch?: RecurringDispatchPort } = {},
) {
  const listGET = withOperation(
    async ({ auth, request, sessionClient, requestId }) => {
      const search = new URL(request.url).searchParams;

      const query = listQuery.safeParse({
        donorId: search.get("donorId"),
        status: search.get("status"),
        after: search.get("after"),
      });

      if (!query.success) {
        return badRequest("Invalid monthly gift filter.", requestId);
      }

      try {
        const commitments = await listStaffCommitments(
          sessionClient,
          auth.tenantId,
          { ...query.data, limit: STAFF_COMMITMENT_LIMIT + 1 },
        );

        return NextResponse.json(
          {
            commitments: commitments.slice(0, STAFF_COMMITMENT_LIMIT),
            nextCursor:
              commitments.length > STAFF_COMMITMENT_LIMIT
                ? commitments[STAFF_COMMITMENT_LIMIT - 1]?.group_id
                : undefined,
            canCancel: hasContextCapability(
              auth,
              "contributions.apply_corrections",
            ),
            canAdopt: hasContextCapability(
              auth,
              "contributions.use_provider_actions",
            ),
          },
          { headers: SESSION_CACHE_HEADERS },
        );
      } catch (error) {
        return toErrorResponse(
          error,
          "Failed to load monthly gifts.",
          requestId,
        );
      }
    },
    { capability: "contributions.view_detail" },
  );

  const cancelPOST = withOperation(
    async ({ auth, request, sessionClient, requestId, routeContext }) => {
      const group = await paramOf(routeContext, "groupId");

      if (!group.success) {
        return badRequest("Valid groupId is required.", requestId);
      }

      const key = requestKey.safeParse(request.headers.get("idempotency-key"));

      if (!key.success) {
        return badRequest("A request key is required.", requestId);
      }

      try {
        const body = cancelBody.safeParse(await ensureJsonBody(request));

        if (!body.success) {
          return badRequest(
            body.error.issues[0]?.message ?? "Invalid cancel request.",
            requestId,
          );
        }

        const result = await cancelCommitmentAsStaff(
          sessionClient,
          auth.tenantId,
          group.data,
          { ...body.data, key: key.data },
          deps.dispatch,
        );

        return NextResponse.json(
          { result, requestId },
          { headers: SESSION_CACHE_HEADERS },
        );
      } catch (error) {
        return toErrorResponse(
          error,
          "Failed to cancel the monthly gift.",
          requestId,
        );
      }
    },
    { capability: "contributions.apply_corrections" },
  );

  const adoptPOST = withOperation(
    async ({ auth, request, sessionClient, requestId, routeContext }) => {
      const invoiceCase = await paramOf(routeContext, "caseId");

      if (!invoiceCase.success) {
        return badRequest("Valid caseId is required.", requestId);
      }

      try {
        const body = adoptBody.safeParse(await ensureJsonBody(request));

        if (!body.success) {
          return badRequest(
            body.error.issues[0]?.message ?? "Invalid adoption request.",
            requestId,
          );
        }

        const result = await adoptInvoiceCase(
          sessionClient,
          auth.tenantId,
          invoiceCase.data,
          body.data,
        );

        if (result.outcome === "allocation_conflict") {
          return NextResponse.json(
            {
              error:
                "This payment was already adopted with a different allocation.",
              result,
              requestId,
            },
            { status: 409, headers: SESSION_CACHE_HEADERS },
          );
        }

        return NextResponse.json(
          { result, requestId },
          { headers: SESSION_CACHE_HEADERS },
        );
      } catch (error) {
        return toErrorResponse(
          error,
          "Failed to adopt the invoice.",
          requestId,
        );
      }
    },
    { capability: "contributions.use_provider_actions" },
  );

  const followUpClosePOST = withOperation(
    async ({ auth, request, sessionClient, requestId, routeContext }) => {
      const item = await paramOf(routeContext, "itemId");

      if (!item.success) {
        return badRequest("Valid itemId is required.", requestId);
      }

      try {
        const body = followUpBody.safeParse(await ensureJsonBody(request));

        if (!body.success) {
          return badRequest(
            body.error.issues[0]?.message ?? "Invalid follow-up request.",
            requestId,
          );
        }

        const result = await closeMonthlyFollowUp(
          sessionClient,
          auth.tenantId,
          item.data,
          body.data,
        );

        return NextResponse.json(
          { result, requestId },
          { headers: SESSION_CACHE_HEADERS },
        );
      } catch (error) {
        return toErrorResponse(
          error,
          "Failed to close the follow-up.",
          requestId,
        );
      }
    },
    { capability: "contributions.apply_corrections" },
  );

  return { listGET, cancelPOST, adoptPOST, followUpClosePOST };
}

export const {
  listGET: recurringCommitmentsGET,
  cancelPOST: recurringCancelPOST,
  adoptPOST: recurringCaseAdoptPOST,
  followUpClosePOST: recurringFollowUpClosePOST,
} = recurringRoutes();
