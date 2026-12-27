import { NextResponse } from "next/server";
import { z } from "zod";

import { toApiErrorResponse } from "./route-helpers";
import {
  historyPageSchema,
  readMemberCareProfile,
} from "../../reads/member-care";
import { withOperation } from "../../shared/with-operation";

const personnelIdSchema = z.guid();

export const GET = withOperation<{ params: Promise<{ id: string }> }>(
  async ({ auth, request, sessionClient }, context) => {
    const resolved = context ? await context.params : undefined;
    const id = personnelIdSchema.safeParse(resolved?.id);

    if (!id.success) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }

    try {
      const params = request.nextUrl.searchParams;

      const page = historyPageSchema
        .optional()
        .safeParse(
          params.has("section") || params.has("before") || params.has("id")
            ? Object.fromEntries(params)
            : undefined,
        );

      if (!page.success) {
        return NextResponse.json(
          { error: "Invalid history cursor" },
          { status: 400 },
        );
      }

      const detail = await readMemberCareProfile(
        sessionClient,
        auth.tenantId,
        id.data,
        auth.userId,
        page.data,
      );

      if (!detail) {
        return NextResponse.json({ error: "Not found" }, { status: 404 });
      }

      return NextResponse.json(detail);
    } catch (error) {
      return toApiErrorResponse(error, "Failed to load member care profile.");
    }
  },
  { capability: "care.access" },
);
