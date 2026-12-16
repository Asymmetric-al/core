import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sendEmail } from "../../../../packages/email/resend";

const resend = vi.hoisted(() => vi.fn());

// oxlint-disable-next-line anti-slop/no-module-mocking -- AL-2728: The first case forces constructor failure before the submission callback. A transport stub would already be past that point and could not model it.
vi.mock(
  "../../../../packages/email/node_modules/resend/dist/index.mjs",
  () => ({
    Resend: class {
      readonly key: string;

      constructor(key: string) {
        this.key = key;
        Object.assign(this, resend(key));
      }
    },
  }),
);

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockRejectedValue(new Error("Unexpected Resend network access")),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const BASE_SEND = {
  to: { email: "to@example.com" },
  from: { email: "from@example.com" },
  subject: "Hello",
  html: "<p>Hi</p>",
  idempotencyKey: "tenant-1/unanswered",
};

const refusal = (statusCode: number) => ({
  data: null,
  error: { name: "validation_error", message: "Refused.", statusCode },
});

describe("AL-2681 P3 F3: the transport reports the attempts for a key that ended without an answer", () => {
  beforeEach(() => {
    resend.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("marks provider submission only when the prepared message reaches the transport", async () => {
    const onProviderCall = vi.fn<() => void>();
    resend.mockImplementationOnce(() => {
      throw new Error("client unavailable");
    });
    await expect(
      sendEmail("re_test_key", BASE_SEND, onProviderCall),
    ).rejects.toThrow("client unavailable");
    expect(onProviderCall).not.toHaveBeenCalled();

    const send = vi.fn(async () => {
      expect(onProviderCall).toHaveBeenCalledOnce();

      return { data: { id: "fixture-message" }, error: null };
    });

    resend.mockReturnValue({ emails: { send } });
    await expect(
      sendEmail("re_test_key", BASE_SEND, onProviderCall),
    ).resolves.toMatchObject({ success: true });
    expect(send).toHaveBeenCalledOnce();
  });

  it("a timeout, then a 401: the refusal reports the attempt that had no answer", async () => {
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(AbortSignal.abort());

    const send = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error("This operation was aborted"), {
          headers: { "retry-after": "0" },
        }),
      )
      .mockResolvedValueOnce(refusal(401));

    resend.mockReturnValue({ emails: { send } });

    const result = await sendEmail("re_test_key", BASE_SEND);

    expect(send).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({
      success: false,
      providerStatus: 401,
      retryCount: 1,
      unansweredAttempts: 1,
    });
  });

  it("a network failure and a 503, then a 422: both earlier attempts are reported", async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error("fetch failed"), {
          headers: { "retry-after": "0" },
        }),
      )
      .mockResolvedValueOnce({
        data: null,
        error: {
          name: "internal_server_error",
          message: "Unavailable.",
          statusCode: 503,
          retryAfter: 0,
        },
      })
      .mockResolvedValueOnce(refusal(422));

    resend.mockReturnValue({ emails: { send } });

    const result = await sendEmail("re_test_key", BASE_SEND);

    expect(send).toHaveBeenCalledTimes(3);
    expect(result).toMatchObject({
      success: false,
      providerStatus: 422,
      retryCount: 2,
      unansweredAttempts: 2,
    });
  });

  it("a 429, then a 422: the provider answered every attempt, so none is reported", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        data: null,
        error: {
          name: "rate_limit_exceeded",
          message: "Slow down.",
          statusCode: 429,
          retryAfter: 0,
        },
      })
      .mockResolvedValueOnce(refusal(422));

    resend.mockReturnValue({ emails: { send } });

    const result = await sendEmail("re_test_key", BASE_SEND);

    expect(send).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({
      success: false,
      providerStatus: 422,
      retryCount: 1,
      unansweredAttempts: 0,
    });
  });

  it("a 408, then a 422: the provider did not answer the 408 in time, so it is reported", async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce({
        data: null,
        error: {
          name: "request_timeout",
          message: "The request timed out.",
          statusCode: 408,
          retryAfter: 0,
        },
      })
      .mockResolvedValueOnce(refusal(422));

    resend.mockReturnValue({ emails: { send } });

    const result = await sendEmail("re_test_key", BASE_SEND);

    expect(send).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({
      success: false,
      providerStatus: 422,
      retryCount: 1,
      unansweredAttempts: 1,
    });
  });

  it("a 422 on the first attempt reports none", async () => {
    const send = vi.fn().mockResolvedValueOnce(refusal(422));
    resend.mockReturnValue({ emails: { send } });

    const result = await sendEmail("re_test_key", BASE_SEND);

    expect(result).toMatchObject({
      success: false,
      providerStatus: 422,
      retryCount: 0,
      unansweredAttempts: 0,
    });
  });
});
