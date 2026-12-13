import { z } from "zod";

export const WORKER_RECORD_NOT_SET_UP = "WORKER_RECORD_NOT_SET_UP";

export const routeRefusalBody = z.object({
  error: z.string().min(1).optional().catch(undefined),
  code: z.string().min(1).optional().catch(undefined),
});

export async function readRouteRefusal(
  response: Response,
  fallback: string,
): Promise<{ error: string; code: string | undefined }> {
  const parsed = routeRefusalBody.safeParse(
    await response.json().catch(() => null),
  );

  return {
    error: (parsed.success ? parsed.data.error : undefined) ?? fallback,
    code: parsed.success ? parsed.data.code : undefined,
  };
}

export const WORKER_RECORD_NOT_SET_UP_MESSAGE =
  "Your sign-in isn’t connected to a worker record in this organization yet. An administrator here can connect it by inviting you to your record.";

export const WORKER_RECORD_CHANGED = "WORKER_RECORD_CHANGED";

export const WORKER_RECORD_CHANGED_MESSAGE =
  "Your worker record changed while this was saving. Nothing was saved: reload and try again.";

export function isWorkerRecordNotSetUp(
  status: number | undefined,
  payload: unknown,
): boolean {
  return (
    status === 409 &&
    typeof payload === "object" &&
    payload !== null &&
    (payload as { code?: unknown }).code === WORKER_RECORD_NOT_SET_UP
  );
}

export function answeredCode(payload: unknown): string | undefined {
  if (typeof payload !== "object" || payload === null) {
    return undefined;
  }

  const code = (payload as { code?: unknown }).code;

  return typeof code === "string" ? code : undefined;
}

export function isWorkerRecordNotSetUpError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }

  const failure = error as {
    status?: unknown;
    code?: unknown;
    payload?: unknown;
  };

  if (typeof failure.status !== "number") {
    return false;
  }

  return failure.code === WORKER_RECORD_NOT_SET_UP
    ? failure.status === 409
    : isWorkerRecordNotSetUp(failure.status, failure.payload);
}
