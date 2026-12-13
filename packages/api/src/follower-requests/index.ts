import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { donorOfRequest, requesterOf } from "./requester";
import type { FollowerRequestRow } from "./requester";
import { ANONYMOUS_DONOR_LABEL } from "../missionary-portal/redaction";
import { toApiHttpError } from "../shared/http-errors";
import { missionaryScope } from "../shared/missionary-authority";
import { withOperation } from "../shared/with-operation";

export const GET = withOperation(
  async ({ auth, request, sessionClient }) => {
    missionaryScope(auth);

    const { searchParams } = new URL(request.url);
    const status = searchParams.get("status") || "pending";

    const { data: requests, error } = await sessionClient
      .rpc("missionary_own_follower_requests")
      .select(
        "id, donor_id, status, access_level, created_at, updated_at, donor_name, donor_avatar_url, donor_total_given, donor_named_to_worker",
      )
      .eq("status", status)
      .order("created_at", { ascending: false });

    if (error) {
      throw toApiHttpError(error, "Failed to load follower requests.");
    }

    const requestRows = (requests || []) as unknown as FollowerRequestRow[];

    const formattedRequests = requestRows.map((req) => {
      const requester = requesterOf(donorOfRequest(req));

      const donorName = requester.shown
        ? requester.donor?.name || "Unknown Donor"
        : ANONYMOUS_DONOR_LABEL;

      return {
        id: req.id,
        donor_id: requester.shown ? req.donor_id : null,
        name: donorName,
        avatar_url: requester.shown ? requester.donor?.avatar_url : null,
        is_donor: (requester.donor?.total_given || 0) > 0,
        access_level: req.access_level,
        status: req.status,
        created_at: req.created_at,
        initials: getInitials(donorName),
      };
    });

    return NextResponse.json({ requests: formattedRequests });
  },
  { roleClasses: ["missionary"] },
);

export async function POST(_request: NextRequest) {
  return NextResponse.json({ error: "Read-only demo" }, { status: 403 });
}

function getInitials(name: string): string {
  return name
    .split(" ")
    .map((word) => word[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);
}
