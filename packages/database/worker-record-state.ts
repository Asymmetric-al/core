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

const answeredCodeSchema = z.object({ code: z.string() });

export function answeredCode(payload: unknown): string | undefined {
  const parsed = answeredCodeSchema.safeParse(payload);

  return parsed.success ? parsed.data.code : undefined;
}

export function isWorkerRecordNotSetUp(
  status: number | undefined,
  payload: unknown,
): boolean {
  return status === 409 && answeredCode(payload) === WORKER_RECORD_NOT_SET_UP;
}

interface WorkerRecordNotSetUpFailure {
  status: 409;
}

export function isWorkerRecordNotSetUpError(
  error: unknown,
): error is WorkerRecordNotSetUpFailure {
  if (
    typeof error !== "object" ||
    error === null ||
    !("status" in error) ||
    typeof error.status !== "number"
  ) {
    return false;
  }

  const code = "code" in error ? error.code : undefined;
  const payload = "payload" in error ? error.payload : undefined;

  return code === WORKER_RECORD_NOT_SET_UP
    ? error.status === 409
    : isWorkerRecordNotSetUp(error.status, payload);
}
