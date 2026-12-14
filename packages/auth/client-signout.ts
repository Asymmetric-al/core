import { ownApiFetch } from "@asym/database/own-api";

import { isObjectValue, isText } from "./guards";

export interface ServerSignOutResult {
  ok: boolean;
  message?: string;
}

type SignOutAnswer = { readonly error?: unknown };

function isSignOutAnswer(value: unknown): value is SignOutAnswer {
  return isObjectValue(value);
}

function normalizeSignOutMessage(payload: SignOutAnswer | null) {
  if (payload !== null && isText(payload.error)) {
    return payload.error;
  }

  return "Unable to sign out. Please try again.";
}

export async function signOutOnServer(): Promise<ServerSignOutResult> {
  try {
    const response = await ownApiFetch("/api/auth/signout", { method: "POST" });

    if (!response.ok) {
      const payload: unknown = await response.json().catch(() => null);

      const message = normalizeSignOutMessage(
        isSignOutAnswer(payload) ? payload : null,
      );

      console.error("[auth] server signout failed", {
        status: response.status,
        message,
      });

      return { ok: false, message };
    }

    return { ok: true };
  } catch (error) {
    console.error("[auth] server signout request failed", error);

    return { ok: false, message: "Unable to sign out. Please try again." };
  }
}
