import { ownApiFetch } from "@asym/database/own-api";

import { isObjectValue, isText } from "./guards";
import { OPERATOR_MFA_MESSAGES } from "./operator-mfa";
import type {
  Enrolment,
  FactorState,
  OperatorMfaFailure,
  PlatformHistory,
} from "./operator-mfa";

const JSON_HEADERS = { "content-type": "application/json" };

interface OperatorMfaRequest {
  factorId?: string;
  code?: string;
}

interface RouteRefusal {
  ok: false;
  message: string;
}

interface RouteSuccess {
  ok: true;
}

interface RouteKind {
  kind: string;
}

interface HistoryKind {
  kind: PlatformHistory["kind"];
}

function failure(): OperatorMfaFailure {
  return {
    ok: false,
    message: OPERATOR_MFA_MESSAGES.generic,
    reread: false,
    mismatch: false,
  };
}

async function answer<T>(
  request: Promise<Response>,
  accepts: (value: unknown) => value is T,
): Promise<T | null> {
  try {
    const response = await request;
    const body: unknown = await response.json();

    return accepts(body) ? body : null;
  } catch {
    return null;
  }
}

function post(path: string, body: OperatorMfaRequest): Promise<Response> {
  return ownApiFetch(path, {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });
}

function isRouteSuccess(value: unknown): value is RouteSuccess {
  return isObjectValue(value) && "ok" in value && value.ok === true;
}

function isRouteRefusal(value: unknown): value is RouteRefusal {
  return (
    isObjectValue(value) &&
    "ok" in value &&
    value.ok === false &&
    "message" in value &&
    isText(value.message)
  );
}

function isRouteOutcome(value: unknown): value is RouteSuccess | RouteRefusal {
  return isRouteSuccess(value) || isRouteRefusal(value);
}

function hasRouteKind(value: unknown): value is RouteKind {
  return isObjectValue(value) && "kind" in value && isText(value.kind);
}

function hasHistoryKind(value: unknown): value is HistoryKind {
  return (
    isObjectValue(value) &&
    "kind" in value &&
    (value.kind === "rows" ||
      value.kind === "refused" ||
      value.kind === "failed")
  );
}

async function settle(
  request: Promise<Response>,
): Promise<RouteSuccess | OperatorMfaFailure> {
  const outcome = await answer(request, isRouteOutcome);

  if (outcome === null) {
    return failure();
  }

  return outcome.ok ? outcome : (outcome as OperatorMfaFailure);
}

export async function readFactorState(): Promise<FactorState> {
  const state = await answer(
    ownApiFetch("/api/operator/mfa", { method: "GET" }),
    hasRouteKind,
  );

  return state === null
    ? { kind: "failed", message: OPERATOR_MFA_MESSAGES.generic }
    : (state as FactorState);
}

export async function startEnrolment(): Promise<
  Enrolment | OperatorMfaFailure
> {
  const outcome = await settle(post("/api/operator/mfa/enrol", {}));

  return outcome.ok ? (outcome as Enrolment) : outcome;
}

export async function verifyCode(
  factorId: string,
  code: string,
): Promise<RouteSuccess | OperatorMfaFailure> {
  return await settle(post("/api/operator/mfa/verify", { factorId, code }));
}

export async function removeFactor(
  factorId: string,
): Promise<RouteSuccess | OperatorMfaFailure> {
  return await settle(post("/api/operator/mfa/remove", { factorId }));
}

export async function readPlatformHistory(): Promise<PlatformHistory> {
  const history = await answer(
    ownApiFetch("/api/operator/history", { method: "GET" }),
    hasHistoryKind,
  );

  return history === null ? { kind: "failed" } : (history as PlatformHistory);
}
