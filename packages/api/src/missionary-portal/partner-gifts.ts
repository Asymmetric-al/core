import { PartnerGift } from "@asym/database/partner-gift";
import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import { NextResponse } from "next/server";
import { z } from "zod";

import { loadPortalFieldPolicy, projectPortalRow } from "../projection/portal";
import type { PortalAssignment } from "../projection/portal";
import { ApiHttpError } from "../shared/api-http-error";
import { toApiHttpError } from "../shared/http-errors";
import { requireRouteUuid } from "../shared/route-uuid";
import { withOperation } from "../shared/with-operation";
import type { RequestSessionClient } from "../shared/request-session-client";

const GIFT_FIELDS = [
  "first_gift_date",
  "gift_count",
  "last_gift_amount",
  "last_gift_date",
  "total_given",
] as const;

async function giftsAreShown(
  sessionClient: RequestSessionClient,
  assignment: PortalAssignment,
  donorId: string,
) {
  const shown = projectPortalRow({
    surface: "missionary",
    recordType: "donors",
    purpose: "missionary.partners.gifts",
    policies: await loadPortalFieldPolicy(
      sessionClient,
      "missionary",
      "donors",
    ),
    assignment,
    readableFields: GIFT_FIELDS,
    row: {
      id: donorId,
      ...Object.fromEntries(GIFT_FIELDS.map((field) => [field, true])),
    },
  });

  return GIFT_FIELDS.every((field) => Object.hasOwn(shown, field));
}

export const GET = withOperation<{ params: Promise<{ donorId: string }> }>(
  async ({ auth, sessionClient }, routeContext) => {
    const params = await routeContext?.params;
    const donorId = requireRouteUuid(params?.donorId ?? "");

    if (!auth.assignment) {
      throw new ApiHttpError(403, "Active assignment required");
    }

    const [shown, { data, error }] = await Promise.all([
      giftsAreShown(sessionClient, auth.assignment, donorId),
      sessionClient.rpc("missionary_supporter_gifts", { p_donor_id: donorId }),
    ]);

    if (error) {
      throw toApiHttpError(error, "Unable to load gifts");
    }

    const gifts = z.array(PartnerGift).safeParse(data);

    if (!gifts.success) {
      throw new ApiHttpError(500, "Unable to load gifts");
    }

    return NextResponse.json(
      { gifts: shown ? gifts.data : [] },
      { headers: SESSION_CACHE_HEADERS },
    );
  },
  { roleClasses: ["missionary"] },
);
