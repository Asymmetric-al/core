import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import { NextResponse } from "next/server";

import { ApiHttpError } from "../shared/api-http-error";

import type { StaffRefusal } from "./staff-refusal-codes";

export function isStaffRefusal(code: unknown): code is StaffRefusal {
  return code === "SESSION_EXPIRED" || code === "FRESH_PROOF_REQUIRED";
}

export function staffRefusalError(error: {
  code?: string;
  hint?: string;
}): ApiHttpError | null {
  if (error.code !== "42501" || !isStaffRefusal(error.hint)) {
    return null;
  }

  if (error.hint === "SESSION_EXPIRED") {
    return new ApiHttpError(
      401,
      "Sign in again.",
      SESSION_CACHE_HEADERS,
      error.hint,
    );
  }

  return new ApiHttpError(
    403,
    "Confirm your identity to continue.",
    { ...SESSION_CACHE_HEADERS, "x-asym-fresh-proof": "required" },
    error.hint,
  );
}

export function staffRefusalResponse(code: StaffRefusal) {
  if (code === "SESSION_EXPIRED") {
    return NextResponse.json(
      { code, error: "Sign in again." },
      { status: 401, headers: SESSION_CACHE_HEADERS },
    );
  }

  return NextResponse.json(
    { code, error: "Confirm your identity to continue." },
    {
      status: 403,
      headers: { ...SESSION_CACHE_HEADERS, "x-asym-fresh-proof": "required" },
    },
  );
}

export function databaseStaffRefusal(error: { code?: unknown } | null) {
  if (
    error?.code !== "42501" ||
    !("hint" in error) ||
    !isStaffRefusal(error.hint)
  ) {
    return null;
  }

  return staffRefusalResponse(error.hint);
}
