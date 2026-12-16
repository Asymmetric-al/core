export function isNextPrerenderControlFlowError(
  error: unknown,
): error is
  | (Error & { message: `${string}bail out of prerendering${string}` })
  | { digest: "NEXT_PRERENDER_INTERRUPTED" | "HANGING_PROMISE_REJECTION" } {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const digest = "digest" in error ? error.digest : undefined;

  if (
    digest === "NEXT_PRERENDER_INTERRUPTED" ||
    digest === "HANGING_PROMISE_REJECTION"
  ) {
    return true;
  }

  return (
    error instanceof Error && error.message.includes("bail out of prerendering")
  );
}
