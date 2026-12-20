import { isServeUnderPathsEnabled } from "@asym/database/document-reload";

import type { NextResponse } from "next/server";

export const CLIPBOARD_RESET_COOKIE = "asym_clipboard_reset";

export function clipboardResetCookie() {
  return {
    name: CLIPBOARD_RESET_COOKIE,
    value: "1",
    path: "/",
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
  };
}

export function markSharedOriginSessionChange<T extends NextResponse>(
  response: T,
): T {
  if (isServeUnderPathsEnabled()) {
    response.cookies.set(clipboardResetCookie());
  }

  return response;
}

export function markSharedBrowserSessionChange() {
  if (!isServeUnderPathsEnabled() || typeof document === "undefined") {
    return;
  }

  const secure = location.protocol === "https:" ? "; Secure" : "";
  // oxlint-disable-next-line unicorn/no-document-cookie -- Next.js supports Safari 16.4 and Firefox 111, which have no Cookie Store API, and the marker must be set before navigation (AL-2728)
  document.cookie = `${CLIPBOARD_RESET_COOKIE}=1; Path=/; SameSite=Lax${secure}`;
}
