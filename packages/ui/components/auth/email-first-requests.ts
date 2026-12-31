import { ownApiFetch } from "@asym/database/own-api";
import { readJsonBody } from "@asym/lib/http/fetch-result";

import { hasCodeText, isOkBody } from "../../lib/api-body";
import { isObjectValue, isText } from "../../lib/guards";

export type SignInAnswer =
  | { ok: true; to: string | null }
  | { ok: false; code: string | null };

function hasDestination(body: unknown): body is { to: string } {
  return isObjectValue(body) && "to" in body && isText(body.to);
}

async function post(
  path: string,
  values: Record<string, string>,
): Promise<SignInAnswer> {
  try {
    const response = await ownApiFetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(values),
    });

    const { ok, body } = await readJsonBody(response);

    if (ok && isOkBody(body)) {
      return { ok: true, to: hasDestination(body) ? body.to : null };
    }

    return { ok: false, code: hasCodeText(body) ? body.code : null };
  } catch {
    return { ok: false, code: null };
  }
}

export const askForSignInMail = (email: string, nextPath: string | null) =>
  post("/api/auth/sign-in-link", {
    email,
    ...(nextPath !== null && { next: nextPath }),
  });

export const signInWithCode = (code: string) =>
  post("/api/auth/sign-in-code", { code: code.replaceAll(/[\s-]/g, "") });

export const signInWithPassword = (email: string, password: string) =>
  post("/api/auth/sign-in", { email, password });
