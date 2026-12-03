import { SESSION_CACHE_HEADERS } from "@asym/database/session-cookie";
import { NextResponse } from "next/server";

type StaffRefusal = "SESSION_EXPIRED" | "FRESH_PROOF_REQUIRED";

export function isStaffRefusal(code: unknown): code is StaffRefusal {
  return code === "SESSION_EXPIRED" || code === "FRESH_PROOF_REQUIRED";
}

export function staffRefusalResponse(code: StaffRefusal) {
  if (code === "SESSION_EXPIRED")
    return NextResponse.json(
      { code, error: "Sign in again." },
      { status: 401, headers: SESSION_CACHE_HEADERS },
    );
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
  )
    return null;
  return staffRefusalResponse(error.hint);
}
