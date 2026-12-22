import type { AuthContextReader } from "@asym/auth/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  OUTCOMES,
  refusal,
} from "../../../../packages/api/src/admin/imports-migration/outcome-codes";
import { withImportsOperation } from "../../../../packages/api/src/admin/imports-migration/with-imports-operation";
import type { ImportsHandler } from "../../../../packages/api/src/admin/imports-migration/with-imports-operation";
import { runImportsStep } from "../../../../packages/api/src/admin/imports-migration/job-step";
import { identifier } from "../../../../packages/api/src/admin/imports-migration/telemetry";
import { ApiHttpError } from "../../../../packages/api/src/shared/http-errors";
import { parseWorkflowEnvelopeOrThrow } from "../../../../packages/api/src/workflows/envelope-guard";
import { offlineFetch } from "../../../../packages/api/tests/unit/offline-supabase";
import {
  CELL_VALUE,
  CONTENT,
  databaseError,
  FILE_NAME,
  IMPORT_ID,
  ok,
  recordedTelemetry,
  refusalBody,
  request,
  staff,
} from "./harness";

const readAuth = vi.fn<AuthContextReader["getAuthContext"]>();

const rawReporter =
  vi.fn<typeof import("@asym/lib/monitoring/sentry").captureError>();

let recorded: ReturnType<typeof recordedTelemetry>;

const answer = async (handler: ImportsHandler) =>
  await withImportsOperation(handler, undefined, {
    operation: { readAuth, captureError: rawReporter },
    telemetry: recorded.ports,
  })(request());

beforeEach(() => {
  offlineFetch(() => Response.json(null));
  readAuth.mockResolvedValue(staff);
  recorded = recordedTelemetry();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function expectNoContent(text: string) {
  for (const value of CONTENT) {
    expect(text).not.toContain(value);
  }
}

function databaseErrorWithoutCode() {
  return Object.assign(databaseError(), { code: undefined });
}

describe("#2545 Phase 30 route wrapper", () => {
  it("hands the handler its auth, request, request ID and safe audit only", async () => {
    const handler = vi.fn<ImportsHandler>(async () => ok());
    const response = await answer(handler);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });

    const [context] = handler.mock.calls[0] ?? [];
    expect(Object.keys(context ?? {}).sort()).toEqual([
      "audit",
      "auth",
      "request",
      "requestId",
    ]);
    expect(Object.keys(context?.audit ?? {})).toEqual(["record"]);
    expect(recorded.emitted).toEqual([]);
  });

  it("answers a thrown database error with a catalogue code and no content", async () => {
    const response = await answer(async () => {
      throw databaseError();
    });

    const text = await response.text();
    const body = refusalBody.parse(JSON.parse(text));
    expect(response.status).toBe(409);
    expect(body).toEqual({
      error: OUTCOMES.changed_elsewhere.reason,
      requestId: body.requestId,
      code: "changed_elsewhere",
      nextStep: OUTCOMES.changed_elsewhere.nextStep,
    });
    expectNoContent(text);
    expectNoContent(recorded.written());
    expect(recorded.lines()).toEqual([
      [
        "[imports-migration] operation_failed",
        {
          requestId: body.requestId,
          errorClass: "PostgrestError",
          outcome: "changed_elsewhere",
        },
      ],
    ]);
    expect(rawReporter).not.toHaveBeenCalled();
  });

  it.each([
    [new Error(CELL_VALUE), "unexpected_failure"],
    [CELL_VALUE, "unexpected_failure"],
    [new ApiHttpError(400, `Bad cell ${CELL_VALUE}`), "request_refused"],
    [new ApiHttpError(422, FILE_NAME), "request_refused"],
    [new Error(`Forbidden: ${CELL_VALUE}`), "access_refused"],
    [new Error("Unauthorized"), "sign_in_needed"],
    [new ApiHttpError(404, FILE_NAME), "import_not_found"],
    [new ApiHttpError(503, FILE_NAME), "temporarily_unavailable"],
    [new z.ZodError([]), "request_refused"],
    [refusal("import_not_found"), "import_not_found"],
    [
      new ApiHttpError(418, CELL_VALUE, undefined, undefined, {
        safeOutcome: { code: CELL_VALUE, nextStep: CELL_VALUE },
      }),
      "request_refused",
    ],
  ] as const)(
    "turns every thrown value into its catalogue code (%#)",
    async (thrown, code) => {
      const response = await answer(
        vi.fn<ImportsHandler>().mockRejectedValue(thrown),
      );

      const text = await response.text();
      expect(response.status).toBe(OUTCOMES[code].status);
      expect(refusalBody.parse(JSON.parse(text))).toMatchObject({
        code,
        error: OUTCOMES[code].reason,
        nextStep: OUTCOMES[code].nextStep,
      });
      expectNoContent(text);
      expectNoContent(recorded.written());
      expect(rawReporter).not.toHaveBeenCalled();
    },
  );

  it("sends only a server failure to the error tracker", async () => {
    await answer(async () => {
      throw refusal("import_not_found");
    });
    expect(recorded.ports.captureError).not.toHaveBeenCalled();

    await answer(async () => {
      throw databaseErrorWithoutCode();
    });
    expect(recorded.ports.captureError).toHaveBeenCalledOnce();
  });

  it("lets Next.js prerender control flow through", async () => {
    const interrupted = Object.assign(new Error("interrupted"), {
      digest: "NEXT_PRERENDER_INTERRUPTED",
    });

    await expect(
      answer(async () => {
        throw interrupted;
      }),
    ).rejects.toBe(interrupted);
    expect(recorded.emitted).toEqual([]);
  });

  it("keeps withOperation's own refusal of a signed-out request", async () => {
    readAuth.mockResolvedValue({ ...staff, isAuthenticated: false });
    const handler = vi.fn<ImportsHandler>(async () => ok());
    const response = await answer(handler);

    expect(response.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });
});

describe("#2545 job step", () => {
  const facts = { importId: identifier(IMPORT_ID) };

  const failure = async (thrown: unknown) => {
    try {
      await runImportsStep(
        facts,
        async () => {
          throw thrown;
        },
        recorded.ports,
      );
    } catch (error) {
      return error;
    }

    throw new Error("Expected the step to fail");
  };

  it("returns the step's result", async () => {
    await expect(
      runImportsStep(facts, async () => 7, recorded.ports),
    ).resolves.toBe(7);
    expect(recorded.emitted).toEqual([]);
  });

  it("reports the error class and safe code, and rethrows no content", async () => {
    const error = await failure(databaseError());

    expect(recorded.lines()).toEqual([
      [
        "[imports-migration] job_step_failed",
        {
          importId: IMPORT_ID,
          errorClass: "PostgrestError",
          outcome: "changed_elsewhere",
        },
      ],
    ]);
    expectNoContent(recorded.written());
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({
      name: "Error",
      message: "changed_elsewhere",
    });
    expect(error).not.toHaveProperty("cause");
  });

  it("keeps a failure that must not be retried", async () => {
    let refused: unknown;

    try {
      parseWorkflowEnvelopeOrThrow({ [CELL_VALUE]: FILE_NAME });
    } catch (error) {
      refused = error;
    }

    expect(refused).toMatchObject({ name: "NonRetriableError" });

    const rethrown = await failure(refused);
    expect(rethrown).toMatchObject({
      name: "NonRetriableError",
      message: "unexpected_failure",
    });
    expect(rethrown).not.toBe(refused);
    expectNoContent(recorded.written());
  });
});
