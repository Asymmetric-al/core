import { NextResponse } from "next/server";

import { toApiHttpError } from "../shared/http-errors";
import { missionaryScope } from "../shared/missionary-authority";
import { withOperation } from "../shared/with-operation";

interface DirectoryRow {
  id: string;
  linked_user_id: string | null;
  display_name: string | null;
}

export const GET = withOperation(
  async ({ auth, request, sessionClient }) => {
    missionaryScope(auth);

    const { searchParams } = new URL(request.url);
    const parsedLimit = Number.parseInt(searchParams.get("limit") || "20", 10);
    const parsedOffset = Number.parseInt(searchParams.get("offset") || "0", 10);
    const limit = Number.isFinite(parsedLimit) ? parsedLimit : 20;
    const offset = Number.isFinite(parsedOffset) ? parsedOffset : 0;

    const { data, error } = await sessionClient.rpc(
      "missionary_tenant_directory",
      {
        p_limit: limit,
        p_offset: offset,
      },
    );

    if (error) {
      throw toApiHttpError(error, "Failed to load missionaries.");
    }

    const rows = (Array.isArray(data) ? data : []) as unknown as DirectoryRow[];

    const missionaries = rows.map((row) => ({
      id: row.id,
      profile: row.linked_user_id ? { id: row.linked_user_id } : null,
    }));

    return NextResponse.json({ missionaries });
  },
  { roleClasses: ["missionary"] },
);
