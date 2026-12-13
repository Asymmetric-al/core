export function isSupportQueryValidationError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const status =
    "status" in error ? (error as { status?: unknown }).status : undefined;

  return status === 400 || status === 422;
}

export function shouldRethrowSupportLoadError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const digest =
    "digest" in error ? (error as { digest?: unknown }).digest : undefined;

  if (
    typeof digest === "string" &&
    (digest.startsWith("NEXT_") || digest === "HANGING_PROMISE_REJECTION")
  ) {
    return true;
  }

  const status =
    "status" in error ? (error as { status?: unknown }).status : undefined;

  if (
    typeof status === "number" &&
    status >= 400 &&
    status < 500 &&
    status !== 408 &&
    status !== 429
  ) {
    return true;
  }

  if (error instanceof Error) {
    if (
      error.name === "ScopeRefusedError" ||
      error.message.includes("Unauthorized") ||
      error.message.includes("Forbidden")
    ) {
      return true;
    }
  }

  return false;
}
