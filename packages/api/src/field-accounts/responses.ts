import { NextResponse } from "next/server";
import { z } from "zod";

import { databaseStaffRefusal } from "../identity/staff-refusal";
import { logApiError } from "../shared/http-errors";

export const NO_STORE = { "Cache-Control": "private, no-store" };

const databaseError = z.object({
  code: z.string().optional(),
  hint: z.string().nullish(),
});

export const refuse = (status: number, code: string, error: string) =>
  NextResponse.json({ code, error }, { status, headers: NO_STORE });

export const notFound = (error = "Field Accounts weren’t found.") =>
  refuse(404, "not_permitted_or_not_found", error);

export function failed(operation: string, cause: unknown, message: string) {
  const error = databaseError.safeParse(cause);
  const refusal = error.success ? databaseStaffRefusal(error.data) : null;

  if (refusal) {
    return refusal;
  }

  logApiError(operation, cause);

  return refuse(503, "unavailable", message);
}

export function scopeOf(search: URLSearchParams) {
  const names = [...search.keys()];

  return new Set(names).size === names.length
    ? Object.fromEntries(search)
    : null;
}
