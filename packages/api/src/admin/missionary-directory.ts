import { NextResponse } from "next/server";
import { z } from "zod";

import { toErrorResponse } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";

const directoryRowSchema = z.object({
  id: z.string(),
  tenant_id: z.string(),
  location: z.string().nullable(),
  mission_field: z.string().nullable(),
  full_name: z.string().nullable(),
  display_name: z.string().nullable(),
  has_profile: z.boolean(),
});

const directoryRowsSchema = z.array(directoryRowSchema);

export const GET = withOperation(
  async ({ sessionClient, request }) => {
    const { searchParams } = new URL(request.url);
    const limitParam = Number.parseInt(searchParams.get("limit") || "50", 10);
    const offsetParam = Number.parseInt(searchParams.get("offset") || "0", 10);

    const limit = Number.isNaN(limitParam)
      ? 50
      : Math.min(Math.max(limitParam, 1), 200);

    const offset = Number.isNaN(offsetParam) ? 0 : Math.max(offsetParam, 0);

    const { data, error } = await sessionClient.rpc(
      "admin_missionary_directory_rows",
      { p_limit: limit, p_offset: offset },
    );

    if (error) {
      return toErrorResponse(error, "Failed to load missionary directory.");
    }

    const parsed = directoryRowsSchema.safeParse(data ?? []);

    if (!parsed.success) {
      return NextResponse.json(
        { error: "Invalid missionary directory response." },
        { status: 500 },
      );
    }

    const missionaries = parsed.data.map((row) => ({
      id: row.id,
      location: row.location,
      missionField: row.mission_field,
      tenant_id: row.tenant_id,
      profile:
        row.has_profile || row.full_name || row.display_name
          ? { full_name: row.full_name, display_name: row.display_name }
          : null,
    }));

    return NextResponse.json({ missionaries });
  },
  { capability: "admin.dashboard.access" },
);
