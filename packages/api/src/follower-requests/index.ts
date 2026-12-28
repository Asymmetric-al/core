import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { donorOfRequest, requesterOf } from "./requester";
import type { FollowerRequestRow } from "./requester";
import { ANONYMOUS_DONOR_LABEL } from "../missionary-portal/redaction";
import { toApiHttpError } from "../shared/http-errors";
import { missionaryScope } from "../shared/missionary-authority";
import { readAllAfterId } from "../shared/read-all-pages";
import type { RequestSessionClient } from "../shared/request-session-client";
import { withOperation } from "../shared/with-operation";

function getInitials(name: string): string {
  return name
    .split(" ")
    .map((word) => word[0])
    .join("")
    .toUpperCase()
    .slice(0, 2);
}

const DATA_API_MAX_ROWS = 1000;

function byNewestFirst(left: FollowerRequestRow, right: FollowerRequestRow) {
  if (left.created_at === right.created_at) {
    return left.id.localeCompare(right.id);
  }

  if (left.created_at === null || right.created_at === null) {
    return left.created_at === null ? -1 : 1;
  }

  const byCreated = Date.parse(right.created_at) - Date.parse(left.created_at);

  return byCreated || (left.created_at < right.created_at ? 1 : -1);
}

async function readFollowerRequests(
  sessionClient: RequestSessionClient,
  status: string,
): Promise<FollowerRequestRow[]> {
  let complete = false;

  const rows = await readAllAfterId<FollowerRequestRow>(
    async (afterId, pageSize) => {
      if (complete) {
        return { data: [], error: null };
      }

      let query = sessionClient
        .rpc("missionary_own_follower_requests", undefined, { count: "exact" })
        .select(
          "id, donor_id, status, access_level, created_at, updated_at, donor_name, donor_avatar_url, donor_total_given, donor_named_to_worker",
        )
        .eq("status", status)
        .order("id", { ascending: true })
        .limit(pageSize);

      if (afterId) {
        query = query.gt("id", afterId);
      }

      const { data, error, count } = await query;

      if (error) {
        throw toApiHttpError(error, "Failed to load follower requests.");
      }

      const page = data ?? [];
      complete = count !== null && page.length >= count;

      return { data: page, error: null };
    },
    DATA_API_MAX_ROWS,
  );

  return rows.sort(byNewestFirst);
}

export const GET = withOperation(
  async ({ auth, request, sessionClient }) => {
    missionaryScope(auth);

    const { searchParams } = new URL(request.url);
    const status = searchParams.get("status") || "pending";

    const requestRows = await readFollowerRequests(sessionClient, status);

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
        is_donor: (requester.donor?.total_given ?? 0) > 0,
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
