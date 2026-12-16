import { clientEnv, serverEnv } from "@asym/env";
import { NextResponse } from "next/server";
import { z } from "zod";

import { createSetupAdapter, donorRecurring } from "./recurring";
import type { DonorRecurringRpc } from "./recurring";
import { commandClient } from "../posts/command-client";
import { ApiHttpError, ensureJsonBody } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";
import { createStripeClient } from "../stripe/client";
import { assertStripeTestModeKey } from "../stripe/test-mode-key";

function stripe() {
  return createSetupAdapter(
    createStripeClient(
      assertStripeTestModeKey(serverEnv.STRIPE_SECRET_KEY ?? ""),
      { maxNetworkRetries: 0 },
    ),
  );
}

function route(action: "list" | "amount" | "cancel" | "setup" | "confirm") {
  return withOperation(
    async ({ request, auth, sessionClient }, context) => {
      const client = commandClient(sessionClient);

      const after =
        action === "list"
          ? z.uuid().nullable().parse(request.nextUrl.searchParams.get("after"))
          : null;

      const rpc: DonorRecurringRpc = (name, args) => {
        const query = client.rpc(name as never, args as never);

        return after ? query.setHeader("x-asym-recurring-after", after) : query;
      };

      const portal = donorRecurring({
        tenantId: auth.tenantId,
        rpc,
        adapter: {
          createSetupIntent: (input) => stripe().createSetupIntent(input),
          retrieveSetupIntent: (input) => stripe().retrieveSetupIntent(input),
        },
      });

      if (action === "list") {
        const pageSize = 50;
        const rows = await portal.list(pageSize + 1);
        const commitments = rows.slice(0, pageSize);

        return NextResponse.json({
          commitments,
          nextCursor:
            rows.length > pageSize ? commitments.at(-1)?.group_id : null,
        });
      }

      const groupId = z.uuid().parse((await context?.params)?.groupId);
      const body = await ensureJsonBody(request);

      if (action === "setup") {
        const publishableKey =
          clientEnv.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY?.trim();

        if (!publishableKey || !/^pk_test_[A-Za-z0-9]+$/.test(publishableKey)) {
          throw new ApiHttpError(503, "Card setup unavailable.");
        }

        return NextResponse.json({
          ...(await portal.setup(groupId, body)),
          publishableKey,
        });
      }

      const result = await portal[action](groupId, body);

      return NextResponse.json(
        {
          revision: result.revision,
          status: result.status,
          effectiveDate: result.effective_date,
        },
        { status: 202 },
      );
    },
    { roleClasses: ["donor"] },
  );
}

export const getDonorRecurring = route("list");
export const changeRecurringAmount = route("amount");
export const cancelRecurring = route("cancel");
export const setupRecurringCard = route("setup");
export const confirmRecurringCard = route("confirm");
