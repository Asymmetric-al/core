import { requestCarriesSupabaseSession } from "@asym/api/shared/request-session-client";
import {
  CLIPBOARD_RESET_COOKIE,
  clipboardResetCookie,
} from "@asym/auth/clipboard-reset";

import type { MarkSessionChange } from "@asym/api/auth/callback";
import type { NextResponse } from "next/server";

export {
  CLIPBOARD_RESET_COOKIE,
  clipboardResetCookie,
} from "@asym/auth/clipboard-reset";

export function markClipboardReset<T extends NextResponse>(response: T): T {
  response.cookies.set(clipboardResetCookie());

  return response;
}

export function withClipboardReset<Args extends unknown[]>(
  handler: (...args: Args) => Promise<NextResponse>,
) {
  return async (...args: Args): Promise<NextResponse> => {
    const response = await handler(...args);

    return response.status < 400 ? markClipboardReset(response) : response;
  };
}

export function callbackWithClipboardReset(
  createHandler: (
    markSessionChange: MarkSessionChange,
  ) => (request: Request) => Promise<NextResponse>,
) {
  const handler = createHandler(markClipboardReset);

  return async (request: Request): Promise<NextResponse> => {
    const response = await handler(request);

    return response.cookies.has(CLIPBOARD_RESET_COOKIE) ||
      requestCarriesSupabaseSession(request)
      ? response
      : markClipboardReset(response);
  };
}
