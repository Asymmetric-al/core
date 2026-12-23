import { getAuthContext } from "@asym/auth/context";
import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import { clientEnv, serverEnv } from "@asym/env";
import { NextResponse } from "next/server";
import { z } from "zod";

import { createSetupAdapter, donorRecurring } from "./recurring";
import { ApiHttpError, ensureJsonBody } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";
import { createStripeClient } from "../stripe/client";
import { assertStripeTestModeKey } from "../stripe/test-mode-key";
import { recurringDispatch } from "../workflows/functions/money-schedule";

function readCursor(value: string | null) {
  if (value === null) {
    return null;
  }

  const separator = value.indexOf(":");
  const id = z.uuid().parse(value.slice(separator + 1));

  if (separator === -1) {
    return { id, current: null };
  }

  const bucket = z
    .enum(["current", "history"])
    .parse(value.slice(0, separator));

  return { id, current: bucket === "current" };
}

function stripe() {
  return createSetupAdapter(
    createStripeClient(
      assertStripeTestModeKey(serverEnv.STRIPE_SECRET_KEY ?? ""),
      { maxNetworkRetries: 0 },
    ),
  );
}

type Action =
  | "list"
  | "live"
  | "amount"
  | "cancel"
  | "skip"
  | "pause"
  | "resume"
  | "review-pause"
  | "review-resume"
  | "setup"
  | "confirm";

const SUSPENDED_DONOR = {
  readAuth: async (request?: Request) =>
    await getAuthContext(request, {
      roleClass: "donor",
      tenantStatus: "suspended",
    }),
};

function route(action: Action, ports?: typeof SUSPENDED_DONOR) {
  return withOperation(
    async ({ request, auth, sessionClient }, context) => {
      const after =
        action === "list" || action === "live"
          ? readCursor(request.nextUrl.searchParams.get("after"))
          : null;

      const portal = donorRecurring({
        tenantId: auth.tenantId,
        rpc: (name, args) => {
          const query = sessionClient.rpc(name, args);

          if (!after) {
            return query;
          }

          const page = query.setHeader("x-asym-recurring-after", after.id);

          return after.current === null
            ? page
            : page.setHeader("x-asym-recurring-current", String(after.current));
        },
        adapter: {
          createSetupIntent: (input) => stripe().createSetupIntent(input),
          retrieveSetupIntent: (input) => stripe().retrieveSetupIntent(input),
        },
        dispatch: recurringDispatch,
      });

      if (action === "list" || action === "live") {
        const pageSize = 50;

        const rows =
          action === "live"
            ? await portal.listLive(pageSize + 1)
            : await portal.list(pageSize + 1);

        const commitments = rows.slice(0, pageSize);
        const last = commitments.at(-1);
        let nextCursor = null;

        if (rows.length > pageSize && last) {
          const current = ["active", "past_due", "stop_pending"].includes(
            last.status,
          );

          nextCursor = `${current ? "current" : "history"}:${last.group_id}`;
        }

        return NextResponse.json(
          { commitments, nextCursor },
          { headers: SESSION_CACHE_HEADERS },
        );
      }

      const groupId = z.uuid().parse((await context?.params)?.groupId);

      if (action === "review-pause" || action === "review-resume") {
        return NextResponse.json(
          action === "review-pause"
            ? await portal.preview(
                groupId,
                "pause",
                request.nextUrl.searchParams.get("resumesOn"),
              )
            : await portal.preview(groupId, "resume", null),
          { headers: SESSION_CACHE_HEADERS },
        );
      }

      const body = await ensureJsonBody(request);

      if (action === "setup") {
        const publishableKey =
          clientEnv.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.trim();

        if (!publishableKey || !/^pk_test_[A-Za-z0-9]+$/.test(publishableKey)) {
          throw new ApiHttpError(503, "Card setup unavailable.");
        }

        return NextResponse.json(
          {
            ...(await portal.setup(groupId, body)),
            publishableKey,
          },
          { headers: SESSION_CACHE_HEADERS },
        );
      }

      const result = await portal[action](groupId, body);

      return NextResponse.json(
        {
          revision: result.revision,
          status: result.status,
          outcome:
            action === "cancel" &&
            result.outcome === "parked" &&
            result.status === "stop_pending"
              ? result.outcome
              : undefined,
          effectiveDate: result.effective_date,
        },
        { status: 202, headers: SESSION_CACHE_HEADERS },
      );
    },
    { roleClasses: ["donor"] },
    ports,
  );
}

export const getDonorRecurring = route("list");
export const changeRecurringAmount = route("amount");
export const cancelRecurring = route("cancel");
export const skipRecurringGift = route("skip");
export const pauseRecurringGift = route("pause");
export const previewRecurringPause = route("review-pause");
export const resumeRecurringGift = route("resume");
export const previewRecurringResume = route("review-resume");
export const setupRecurringCard = route("setup");
export const confirmRecurringCard = route("confirm");
export const getSuspendedDonorRecurring = route("live", SUSPENDED_DONOR);
export const cancelSuspendedDonorRecurring = route("cancel", SUSPENDED_DONOR);
