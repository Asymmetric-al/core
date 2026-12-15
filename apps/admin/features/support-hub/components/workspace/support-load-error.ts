import { z } from "zod";

const statusFailure = z.looseObject({ status: z.number() });
const digestFailure = z.looseObject({ digest: z.string() });

export function isSupportQueryValidationError(cause: unknown): boolean {
  const failure = statusFailure.safeParse(cause);

  return (
    failure.success &&
    (failure.data.status === 400 || failure.data.status === 422)
  );
}

export function shouldRethrowSupportLoadError(cause: unknown): boolean {
  const digest = digestFailure.safeParse(cause);

  if (
    digest.success &&
    (digest.data.digest.startsWith("NEXT_") ||
      digest.data.digest === "HANGING_PROMISE_REJECTION")
  ) {
    return true;
  }

  const failure = statusFailure.safeParse(cause);

  if (
    failure.success &&
    failure.data.status >= 400 &&
    failure.data.status < 500 &&
    failure.data.status !== 408 &&
    failure.data.status !== 429
  ) {
    return true;
  }

  return (
    cause instanceof Error &&
    (cause.name === "ScopeRefusedError" ||
      cause.message.includes("Unauthorized") ||
      cause.message.includes("Forbidden"))
  );
}
