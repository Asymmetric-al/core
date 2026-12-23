import { POST as signOutSession } from "@asym/api/auth/signout";

import { clipboardResetCookie } from "@/src/cms/clipboard-reset";
import { clearedWebStudioTenantCookie } from "@/src/cms/web-studio-tenant-cookie";
import type { NextResponse } from "next/server";

export function clearAdminCookies(response: NextResponse): NextResponse {
  response.cookies.set(clearedWebStudioTenantCookie());
  response.cookies.set(clipboardResetCookie());

  return response;
}

/**
 * The admin app's sign-out: the shared server sign-out, which clears the
 * Supabase session, and with it the Web Studio tenant cookie (plan 5.2;
 * AL-2675), which the shared handler does not know about. The cookie is
 * scoped to `/web-studio` and never reaches this route, so it is cleared by
 * name and path.
 */
export async function POST(request: Request) {
  const response = await signOutSession(request);

  return response.ok ? clearAdminCookies(response) : response;
}
