import { ownApiFetch } from "@asym/database/own-api";

import { isObjectValue, isText, isTextList, isTruthValue } from "./guards";
import { OPERATOR_MFA_MESSAGES } from "./operator-mfa";
import type {
  Enrolment,
  FactorState,
  OperatorMfaFailure,
  PlatformHistory,
  PlatformHistoryRow,
  VerifiedFactor,
} from "./operator-mfa";

const JSON_HEADERS = { "content-type": "application/json" };

interface OperatorMfaRequest {
  factorId?: string;
  code?: string;
}

interface RouteSuccess {
  ok: true;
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

function isEnrolment(value: unknown): value is Enrolment {
  return (
    isRouteSuccess(value) &&
    "factorId" in value &&
    isText(value.factorId) &&
    "qrCode" in value &&
    isText(value.qrCode) &&
    "secret" in value &&
    isText(value.secret)
  );
}

function isOperatorMfaFailure(value: unknown): value is OperatorMfaFailure {
  return (
    isObjectValue(value) &&
    "ok" in value &&
    value.ok === false &&
    "message" in value &&
    isText(value.message) &&
    "reread" in value &&
    isTruthValue(value.reread) &&
    "mismatch" in value &&
    isTruthValue(value.mismatch)
  );
}

function isVerifiedFactor(value: unknown): value is VerifiedFactor {
  return (
    isObjectValue(value) &&
    "id" in value &&
    isText(value.id) &&
    "friendlyName" in value &&
    isText(value.friendlyName) &&
    "createdAt" in value &&
    isText(value.createdAt)
  );
}

function isFactorState(value: unknown): value is FactorState {
  if (!isObjectValue(value) || !("kind" in value)) {
    return false;
  }

  switch (value.kind) {
    case "enrol":
    case "refused": {
      return true;
    }

    case "challenge": {
      return "factorIds" in value && isTextList(value.factorIds);
    }

    case "area": {
      return (
        "factors" in value &&
        Array.isArray(value.factors) &&
        value.factors.every(isVerifiedFactor)
      );
    }

    case "failed": {
      return "message" in value && isText(value.message);
    }

    default: {
      return false;
    }
  }
}

function isPlatformHistoryRow(value: unknown): value is PlatformHistoryRow {
  return (
    isObjectValue(value) &&
    "id" in value &&
    isText(value.id) &&
    "createdAt" in value &&
    isText(value.createdAt) &&
    "action" in value &&
    isText(value.action) &&
    "result" in value &&
    isText(value.result) &&
    "identityMode" in value &&
    isText(value.identityMode) &&
    "actorId" in value &&
    isText(value.actorId) &&
    "policyId" in value &&
    isText(value.policyId) &&
    "changeSummary" in value &&
    isText(value.changeSummary) &&
    "decisionSummary" in value &&
    isText(value.decisionSummary)
  );
}

function isPlatformHistory(value: unknown): value is PlatformHistory {
  if (!isObjectValue(value) || !("kind" in value)) {
    return false;
  }

  if (value.kind === "rows") {
    return (
      "rows" in value &&
      Array.isArray(value.rows) &&
      value.rows.every(isPlatformHistoryRow)
    );
  }

  return value.kind === "refused" || value.kind === "failed";
}

async function settle<T extends RouteSuccess>(
  request: Promise<Response>,
  succeeded: (value: unknown) => value is T,
): Promise<T | OperatorMfaFailure> {
  const outcome = await answer(
    request,
    (value: unknown): value is T | OperatorMfaFailure =>
      succeeded(value) || isOperatorMfaFailure(value),
  );

  return outcome ?? failure();
}

export async function readFactorState(): Promise<FactorState> {
  const state = await answer(
    ownApiFetch("/api/operator/mfa", { method: "GET" }),
    isFactorState,
  );

  return state ?? { kind: "failed", message: OPERATOR_MFA_MESSAGES.generic };
}

export async function startEnrolment(): Promise<
  Enrolment | OperatorMfaFailure
> {
  return await settle(post("/api/operator/mfa/enrol", {}), isEnrolment);
}

export async function verifyCode(
  factorId: string,
  code: string,
): Promise<RouteSuccess | OperatorMfaFailure> {
  return await settle(
    post("/api/operator/mfa/verify", { factorId, code }),
    isRouteSuccess,
  );
}

export async function removeFactor(
  factorId: string,
): Promise<RouteSuccess | OperatorMfaFailure> {
  return await settle(
    post("/api/operator/mfa/remove", { factorId }),
    isRouteSuccess,
  );
}

export async function readPlatformHistory(): Promise<PlatformHistory> {
  const history = await answer(
    ownApiFetch("/api/operator/history", { method: "GET" }),
    isPlatformHistory,
  );

  return history ?? { kind: "failed" };
}
