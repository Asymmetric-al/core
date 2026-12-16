import { describe, expect, it } from "vitest";

import {
  isWorkerRecordNotSetUpError,
  WORKER_RECORD_CHANGED,
  WORKER_RECORD_NOT_SET_UP,
} from "../../../../packages/database/worker-record-state";

describe("a worker record that is not set up", () => {
  it("leaves a different error's payload unread", () => {
    const payload = {
      get code(): string {
        throw new Error("A different status has no worker code");
      },
    };

    expect(isWorkerRecordNotSetUpError({ status: 403, payload })).toBe(false);
  });

  it.each([
    [
      "a payload code",
      { status: 409, payload: { code: WORKER_RECORD_NOT_SET_UP } },
    ],
    ["a top-level code", { status: 409, code: WORKER_RECORD_NOT_SET_UP }],
    [
      "a payload code beside another top-level code",
      {
        status: 409,
        code: WORKER_RECORD_CHANGED,
        payload: { code: WORKER_RECORD_NOT_SET_UP },
      },
    ],
    [
      "a top-level code beside another payload code",
      {
        status: 409,
        code: WORKER_RECORD_NOT_SET_UP,
        payload: { code: WORKER_RECORD_CHANGED },
      },
    ],
    [
      "a thrown error carrying the status and code",
      Object.assign(new Error("Conflict"), {
        status: 409,
        code: WORKER_RECORD_NOT_SET_UP,
      }),
    ],
  ])("is recognized from %s", (_label, error) => {
    expect(isWorkerRecordNotSetUpError(error)).toBe(true);
  });

  it.each([
    ["missing status", { code: WORKER_RECORD_NOT_SET_UP }],
    ["wrong code", { status: 409, code: WORKER_RECORD_CHANGED }],
    ["empty code", { status: 409, code: "" }],
    ["undefined code", { status: 409, code: undefined }],
    [
      "another status with a payload code",
      { status: 403, payload: { code: WORKER_RECORD_NOT_SET_UP } },
    ],
    [
      "another status with a top-level code",
      { status: 403, code: WORKER_RECORD_NOT_SET_UP },
    ],
    [
      "another payload code",
      { status: 409, payload: { code: WORKER_RECORD_CHANGED } },
    ],
    [
      "a payload code that is not text",
      { status: 409, payload: { code: 409 } },
    ],
    [
      "a payload that is the bare code",
      { status: 409, payload: WORKER_RECORD_NOT_SET_UP },
    ],
    ["a null payload", { status: 409, payload: null }],
    ["no code at all", { status: 409 }],
    [
      "a status that is not a number",
      { status: "409", code: WORKER_RECORD_NOT_SET_UP },
    ],
    ["null", null],
    ["text", WORKER_RECORD_NOT_SET_UP],
    ["a plain error", new Error("Conflict")],
  ])("is not recognized from %s", (_label, error) => {
    expect(isWorkerRecordNotSetUpError(error)).toBe(false);
  });
});
