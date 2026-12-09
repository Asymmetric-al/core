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
  if (status === 401 || status === 403) {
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
