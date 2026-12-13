import { ownApiFetch } from "@asym/database/own-api";

import { OPERATOR_MFA_MESSAGES } from "./operator-mfa";
import type {
  Enrolment,
  FactorState,
  OperatorMfaFailure,
  PlatformHistory,
} from "./operator-mfa";

const JSON_HEADERS = { "content-type": "application/json" };

function failure(): OperatorMfaFailure {
  return {
    ok: false,
    message: OPERATOR_MFA_MESSAGES.generic,
    reread: false,
    mismatch: false,
  };
}

async function answer(request: Promise<Response>): Promise<unknown> {
  try {
    const response = await request;

    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function post(path: string, body: unknown): Promise<Response> {
  return ownApiFetch(path, {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });
}

function outcome<T extends { ok: true }>(
  value: unknown,
): T | OperatorMfaFailure {
  if (!isRecord(value) || typeof value.ok !== "boolean") {
    return failure();
  }

  if (value.ok) {
    return value as T;
  }

  return typeof value.message === "string"
    ? (value as unknown as OperatorMfaFailure)
    : failure();
}

export async function readFactorState(): Promise<FactorState> {
  const value = await answer(
    ownApiFetch("/api/operator/mfa", { method: "GET" }),
  );

  return isRecord(value) && typeof value.kind === "string"
    ? (value as FactorState)
    : { kind: "failed", message: OPERATOR_MFA_MESSAGES.generic };
}

export async function startEnrolment(): Promise<
  Enrolment | OperatorMfaFailure
> {
  return outcome<Enrolment>(await answer(post("/api/operator/mfa/enrol", {})));
}

export async function verifyCode(
  factorId: string,
  code: string,
): Promise<{ ok: true } | OperatorMfaFailure> {
  return outcome<{ ok: true }>(
    await answer(post("/api/operator/mfa/verify", { factorId, code })),
  );
}

export async function removeFactor(
  factorId: string,
): Promise<{ ok: true } | OperatorMfaFailure> {
  return outcome<{ ok: true }>(
    await answer(post("/api/operator/mfa/remove", { factorId })),
  );
}

export async function readPlatformHistory(): Promise<PlatformHistory> {
  const value = await answer(
    ownApiFetch("/api/operator/history", { method: "GET" }),
  );

  return isRecord(value) &&
    (value.kind === "rows" ||
      value.kind === "refused" ||
      value.kind === "failed")
    ? (value as PlatformHistory)
    : { kind: "failed" };
}
