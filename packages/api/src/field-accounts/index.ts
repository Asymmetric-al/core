import { NextResponse } from "next/server";
import { z } from "zod";

import { databaseStaffRefusal } from "../identity/staff-refusal";
import { logApiError } from "../shared/http-errors";
import { withOperation } from "../shared/with-operation";
import { createFieldAccountOperationsService } from "./service";

import type { FieldAccountsDoorwayAnswer } from "./answer";

const NO_STORE = { "Cache-Control": "private, no-store" };

const databaseError = z.object({
  code: z.string().optional(),
  hint: z.string().nullish(),
});

const refuse = (status: number, code: string, error: string) =>
  NextResponse.json({ code, error }, { status, headers: NO_STORE });

function failed(cause: unknown) {
  const error = databaseError.safeParse(cause);
  const refusal = error.success ? databaseStaffRefusal(error.data) : null;

  if (refusal) {
    return refusal;
  }

  logApiError("admin.field_accounts.read", cause);

  return refuse(
    503,
    "unavailable",
    "Field Accounts couldn’t be read. Try again.",
  );
}

function scopeOf(search: URLSearchParams) {
  const names = [...search.keys()];

  return new Set(names).size === names.length
    ? Object.fromEntries(search)
    : null;
}

export const GET = withOperation(
  async ({ auth, request, sessionClient }) => {
    const service = createFieldAccountOperationsService(
      { tenantId: auth.tenantId },
      sessionClient,
    );

    const result = await service.getDoorway(
      scopeOf(request.nextUrl.searchParams),
    );

    if (result.outcome === "not_permitted_or_not_found") {
      return refuse(404, result.outcome, "Field Accounts weren’t found.");
    }

    if (result.outcome === "unavailable") {
      return failed(result.cause);
    }

    const answer: FieldAccountsDoorwayAnswer =
      result.outcome === "found"
        ? { state: "found", doorway: result.doorway }
        : { state: "blocked", reason: result.reason };

    return NextResponse.json(answer, { headers: NO_STORE });
  },
  { capability: "field_accounts.view", roleClasses: ["staff"] },
);
