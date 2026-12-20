import { NextResponse } from "next/server";
import { z } from "zod";

import { toApiErrorResponse } from "./route-helpers";
import { readMemberCarePersonDetail } from "../../reads/member-care";
import { withOperation } from "../../shared/with-operation";

const personnelIdSchema = z.guid();

export const GET = withOperation<{ params: Promise<{ id: string }> }>(
  async ({ auth, sessionClient }, context) => {
    const resolved = context ? await context.params : undefined;
    const id = personnelIdSchema.safeParse(resolved?.id);

    if (!id.success) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    try {
      const detail = await readMemberCarePersonDetail(
        sessionClient,
        auth.tenantId,
        id.data,
        auth.userId,
      );

      if (!detail.personnel) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }

      return NextResponse.json(detail);
    } catch (error) {
      return toApiErrorResponse(error, "Failed to load member care profile.");
    }
  },
  { capability: "care.access" },
);
