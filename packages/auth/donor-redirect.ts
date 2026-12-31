import type { NextRequest } from "next/server";

import { isDonorAccountZoneSet } from "./donor-account-zone";

export function donorRedirectSearch({ headers, nextUrl }: NextRequest): string {
  if (
    !headers.has("rsc") ||
    !nextUrl.searchParams.has("_rsc") ||
    !isDonorAccountZoneSet()
  ) {
    return nextUrl.search;
  }

  const target = nextUrl.clone();
  target.searchParams.delete("_rsc");

  return target.search;
}
