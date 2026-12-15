import {
  isProtectedDeployment,
  resolveDeploymentEnvironment,
} from "@asym/env/target-env";

import { isObjectValue, isText } from "./guards";

const DIAGNOSTICS = {
  no_role_class: { stage: "surface", outcome: "no_role_class" },
  membership_query_failed: {
    stage: "membership_read",
    outcome: "query_failed",
  },
  no_assignment: { stage: "membership_read", outcome: "no_assignment" },
  resolver_exception: { stage: "resolver", outcome: "exception" },
  role_denied: { stage: "role_gate", outcome: "role_denied" },
} as const;

const SAFE_ERROR_CODES = [
  "42501",
  "42P01",
  "42883",
  "PGRST106",
  "PGRST116",
  "PGRST202",
  "PGRST301",
] as const;

function safeErrorCode(cause: unknown) {
  try {
    const code =
      isObjectValue(cause) && "code" in cause ? cause.code : undefined;

    return SAFE_ERROR_CODES.find((allowed) => allowed === code) ?? "other";
  } catch {
    return "other";
  }
}

type ReadFailureClass =
  | "connection"
  | "schema_cache"
  | "timeout"
  | "permission"
  | "jwt"
  | "missing_object"
  | "result"
  | "other";

const READ_FAILURE_CLASSES = new Map<string, ReadFailureClass>([
  ["PGRST000", "connection"],
  ["PGRST001", "connection"],
  ["PGRST003", "connection"],
  ["08000", "connection"],
  ["08001", "connection"],
  ["08003", "connection"],
  ["08004", "connection"],
  ["08006", "connection"],
  ["53300", "connection"],
  ["57P01", "connection"],
  ["57P03", "connection"],
  ["PGRST002", "schema_cache"],
  ["PGRST106", "schema_cache"],
  ["PGRST202", "schema_cache"],
  ["57014", "timeout"],
  ["42501", "permission"],
  ["PGRST300", "jwt"],
  ["PGRST301", "jwt"],
  ["PGRST302", "jwt"],
  ["PGRST303", "jwt"],
  ["42P01", "missing_object"],
  ["42883", "missing_object"],
  ["PGRST116", "result"],
]);

function uncodedFailureClass(cause: unknown): ReadFailureClass {
  if (!isObjectValue(cause)) {
    return "other";
  }

  const name = "name" in cause ? cause.name : undefined;
  const message = "message" in cause ? cause.message : undefined;

  if (name === "AbortError" || name === "TimeoutError") {
    return "timeout";
  }

  if (name === "TypeError" && message === "fetch failed") {
    return "connection";
  }

  if (!isText(message)) {
    return "other";
  }

  if (
    message.startsWith("AbortError: ") ||
    message.startsWith("TimeoutError: ")
  ) {
    return "timeout";
  }

  return message === "TypeError: fetch failed" ? "connection" : "other";
}

function reportMembershipReadFailure(cause: unknown): boolean {
  let code: string | null = "other";
  let errorClass: ReadFailureClass = "other";

  try {
    const raw =
      isObjectValue(cause) && "code" in cause ? cause.code : undefined;

    if (raw === undefined || raw === null || raw === "") {
      code = null;
      errorClass = uncodedFailureClass(cause);
    } else if (isText(raw)) {
      const codedClass = READ_FAILURE_CLASSES.get(raw);

      if (codedClass !== undefined) {
        code = raw;
        errorClass = codedClass;
      }
    }
  } catch {
    code = "other";
    errorClass = "other";
  }

  try {
    console.error({
      event: "auth_membership_read_failed",
      reason: "membership_query_failed",
      code,
      class: errorClass,
    });

    return true;
  } catch {
    return false;
  }
}

function warnPreviewDiagnostic(
  kind: keyof typeof DIAGNOSTICS,
  cause: unknown,
): boolean {
  try {
    const environment = {
      VERCEL_ENV: process.env.VERCEL_ENV,
      VERCEL_TARGET_ENV: process.env.VERCEL_TARGET_ENV,
    };

    if (
      resolveDeploymentEnvironment(environment) !== "preview" ||
      isProtectedDeployment(environment) ||
      !Object.hasOwn(DIAGNOSTICS, kind)
    ) {
      return false;
    }

    const diagnostic = DIAGNOSTICS[kind];
    console.warn({
      event: "auth_access_diagnostic",
      stage: diagnostic.stage,
      outcome: diagnostic.outcome,
      code:
        diagnostic.outcome === "query_failed" ||
        diagnostic.outcome === "exception"
          ? safeErrorCode(cause)
          : null,
    });

    return true;
  } catch {
    return false;
  }
}

export function reportAccessDiagnostic(
  kind: keyof typeof DIAGNOSTICS,
  cause?: unknown,
): void {
  if (kind === "membership_query_failed") {
    reportMembershipReadFailure(cause);
  }

  warnPreviewDiagnostic(kind, cause);
}
