import { NextResponse } from "next/server";

import { toApiErrorResponse } from "./route-helpers";
import {
  historyPageSchema,
  readMemberCareProfile,
} from "../../reads/member-care";
import { withOperation } from "../../shared/with-operation";

export const GET = withOperation<{ params: Promise<{ id: string }> }>(
  async ({ auth, request, sessionClient }, context) => {
    const resolved = context ? await context.params : undefined;
    const id = resolved?.id;

    if (!id) {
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
        id,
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
