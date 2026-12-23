import { describe, expect, it } from "vitest";

import { getQueryClient } from "../../../../packages/database/providers/query-client";

type FailureFields = {
  status?: number | string;
  response?: { status: number | string };
  code?: string;
  error?: FailureFields | string;
  cause?: FailureFields;
  payload?: { code: string };
};

function failed(fields: FailureFields): Error {
  return Object.assign(new Error("failed"), fields);
}

type RetryOption = NonNullable<
  ReturnType<ReturnType<typeof getQueryClient>["getDefaultOptions"]>["queries"]
>["retry"];

type RetryPolicy = (failureCount: number, error: Error) => boolean;

function isRetryPolicy(retry: RetryOption): retry is RetryPolicy {
  return typeof retry === "function";
}

function retryPolicy(): RetryPolicy {
  const retry = getQueryClient().getDefaultOptions().queries?.retry;

  if (!isRetryPolicy(retry)) {
    throw new TypeError("The query client has no retry policy.");
  }

  return retry;
}

describe("the shared query client's retry policy", () => {
  it("retries an unclassified failure up to three times", () => {
    const retry = retryPolicy();

    expect(retry(0, failed({}))).toBe(true);
    expect(retry(2, failed({ status: 500 }))).toBe(true);
    expect(retry(3, failed({ status: 500 }))).toBe(false);
  });

  it("never retries a refused sign-in or permission, wherever the status is carried", () => {
    const retry = retryPolicy();

    expect(retry(0, failed({ status: 401 }))).toBe(false);
    expect(retry(0, failed({ status: 403 }))).toBe(false);
    expect(retry(0, failed({ response: { status: 403 } }))).toBe(false);
    expect(retry(0, failed({ status: 200, response: { status: 401 } }))).toBe(
      false,
    );
    expect(retry(0, failed({ error: { status: 403 } }))).toBe(false);
    expect(retry(0, failed({ cause: { status: 401 } }))).toBe(false);
    expect(retry(0, failed({ error: "denied", cause: { status: 403 } }))).toBe(
      false,
    );
  });

  it("never repeats a request the server read and could not carry out", () => {
    expect(retryPolicy()(0, failed({ status: 422 }))).toBe(false);
  });

  it("takes a status from the nested error before the cause", () => {
    const retry = retryPolicy();

    expect(
      retry(0, failed({ error: { status: 500 }, cause: { status: 403 } })),
    ).toBe(true);
    expect(
      retry(0, failed({ error: { code: "1" }, cause: { status: 403 } })),
    ).toBe(false);
  });

  it("reads Postgres and PostgREST auth codes, and stops at the first code it finds", () => {
    const retry = retryPolicy();

    expect(retry(0, failed({ code: "42501" }))).toBe(false);
    expect(retry(0, failed({ code: "PGRST301" }))).toBe(false);
    expect(retry(0, failed({ code: "PGRST303" }))).toBe(false);
    expect(retry(0, failed({ code: "23505" }))).toBe(true);
    expect(retry(0, failed({ code: "constructor" }))).toBe(true);
    expect(retry(0, failed({ code: "23505", cause: { status: 401 } }))).toBe(
      true,
    );
    expect(retry(0, failed({ status: 401.5, code: "42501" }))).toBe(false);
  });

  it("ignores a status outside the HTTP error range", () => {
    const retry = retryPolicy();

    expect(retry(0, failed({ status: 399, cause: { status: 401 } }))).toBe(
      false,
    );
    expect(retry(0, failed({ status: 600 }))).toBe(true);
    expect(retry(0, failed({ status: "401" }))).toBe(true);
    expect(retry(0, failed({ response: { status: "403" } }))).toBe(true);
  });

  it("stops at a failure that names itself as its own error or cause", () => {
    const retry = retryPolicy();
    const failure = failed({ status: 500 });
    const looped = failed({});
    Object.assign(failure, { cause: failure });
    Object.assign(looped, { error: looped, cause: looped });

    expect(retry(0, failure)).toBe(true);
    expect(retry(0, looped)).toBe(true);
  });

  it("never retries a worker record that is not set up", () => {
    const retry = retryPolicy();

    expect(
      retry(0, failed({ status: 409, code: "WORKER_RECORD_NOT_SET_UP" })),
    ).toBe(false);
    expect(
      retry(
        0,
        failed({ status: 409, payload: { code: "WORKER_RECORD_NOT_SET_UP" } }),
      ),
    ).toBe(false);
    expect(retry(0, failed({ status: 409, code: "OTHER" }))).toBe(true);
  });
});
