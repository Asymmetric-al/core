import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  prepareEmail,
  preparedEmailSchema,
  sendPreparedEmail,
} from "../../../../packages/email/resend";

const KEY = "tenant-1/newsletter/copy-1";

const email = () =>
  prepareEmail({
    from: { email: "news@example.test", name: "Hope, Mission" },
    to: { email: "ana@example.test", name: "Ana <Lima>" },
    replyTo: { email: "worker@example.test" },
    subject: "News from the field",
    html: "<p>Hello</p>",
    text: "Hello",
    headers: { "In-Reply-To": "<first@example.test>" },
    tags: [{ name: "asym_record", value: "1" }],
  });

const requests =
  vi.fn<
    (url: string, init: RequestInit & { body: string }) => Promise<Response>
  >();

const answer = (status: number, body: Record<string, string | number>) =>
  Response.json(body, { status });

const refusal = (statusCode: number, name: string) =>
  answer(statusCode, { statusCode, name, message: "The provider said no." });

const send = () => sendPreparedEmail("re_fixture", email(), KEY);

beforeEach(() => {
  requests.mockReset();
  vi.stubGlobal("fetch", requests);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a finished provider request", () => {
  it("holds formatted addresses, so nothing is formatted again later", () => {
    expect(email()).toStrictEqual({
      from: '"Hope, Mission" <news@example.test>',
      to: "Ana Lima <ana@example.test>",
      replyTo: "worker@example.test",
      subject: "News from the field",
      html: "<p>Hello</p>",
      text: "Hello",
      headers: { "In-Reply-To": "<first@example.test>" },
      tags: [{ name: "asym_record", value: "1" }],
    });
  });

  it("survives storage as text without a change", () => {
    const stored = JSON.stringify(email());

    expect(JSON.stringify(preparedEmailSchema.parse(JSON.parse(stored)))).toBe(
      stored,
    );
  });

  it.each([
    ["a line break in the subject", { subject: "News\r\nBcc: x@example.test" }],
    ["an empty subject", { subject: " " }],
    [
      "a line break in a header",
      { headers: { References: "<a@example.test>\nBcc: x@example.test" } },
    ],
    ["an address that holds two mailboxes", { to: "a@example.test, b@x.test" }],
    [
      "a name that holds another mailbox",
      { to: "a@example.test, Foo <b@example.test>" },
    ],
    ["a header outside the four", { headers: { "X-Other": "1" } }],
    ["a field it does not know", { cc: "x@example.test" }],
  ])("refuses %s", (_name, change) => {
    expect(
      preparedEmailSchema.safeParse({ ...email(), ...change }).success,
    ).toBe(false);
  });
});

describe("one counted call", () => {
  it("sends the frozen request once under its key", async () => {
    requests.mockResolvedValueOnce(answer(200, { id: "msg_1" }));

    await expect(send()).resolves.toStrictEqual({
      answer: "accepted",
      messageId: "msg_1",
    });
    expect(requests).toHaveBeenCalledOnce();

    const [url, init] = requests.mock.lastCall ?? [];

    expect(url).toBe("https://api.resend.com/emails");
    expect(new Headers(init?.headers).get("Idempotency-Key")).toBe(KEY);
    expect(JSON.parse(init?.body ?? "")).toStrictEqual({
      from: '"Hope, Mission" <news@example.test>',
      to: "Ana Lima <ana@example.test>",
      reply_to: "worker@example.test",
      subject: "News from the field",
      html: "<p>Hello</p>",
      text: "Hello",
      headers: { "In-Reply-To": "<first@example.test>" },
      tags: [{ name: "asym_record", value: "1" }],
    });
  });

  it("sends the same bytes on a repeat", async () => {
    requests.mockImplementation(async () => answer(200, { id: "msg_1" }));
    await send();
    await send();

    const bodies = requests.mock.calls.map(([, init]) => init.body);

    expect(bodies[0]).toBe(bodies[1]);
  });

  it.each([
    [500, "application_error", "no_answer", "provider_5xx"],
    [500, "internal_server_error", "no_answer", "provider_5xx"],
    [
      409,
      "concurrent_idempotent_requests",
      "no_answer",
      "concurrent_idempotent_request",
    ],
    [
      409,
      "invalid_idempotent_request",
      "unclear",
      "idempotency_payload_conflict",
    ],
    [429, "rate_limit_exceeded", "held_back", "rate_limited"],
    [429, "daily_quota_exceeded", "held_back", "daily_quota_exceeded"],
    [429, "monthly_quota_exceeded", "held_back", "monthly_quota_exceeded"],
    [422, "validation_error", "refused", "validation_error"],
    [403, "invalid_api_key", "refused", "invalid_api_key"],
    [403, "invalid_from_address", "refused", "invalid_from_address"],
    [451, "security_error", "refused", "security_error"],
    [503, "application_error", "unclear", "provider_answer_unclear"],
    [500, "validation_error", "unclear", "provider_answer_unclear"],
    [429, "something_new", "unclear", "provider_answer_unclear"],
    [400, "rate_limit_exceeded", "unclear", "provider_answer_unclear"],
  ])("reads %i %s as %s", async (status, name, kind, code) => {
    requests.mockResolvedValueOnce(refusal(status, name));

    await expect(send()).resolves.toStrictEqual({
      answer: kind,
      code,
      message: "The provider said no.",
    });
    expect(requests).toHaveBeenCalledOnce();
  });

  it("does not repeat a broken connection by itself", async () => {
    requests.mockRejectedValueOnce(new TypeError("fetch failed"));

    await expect(send()).resolves.toMatchObject({
      answer: "no_answer",
      code: "network_or_timeout",
    });
    expect(requests).toHaveBeenCalledOnce();
  });

  it("reads a timeout as no answer", async () => {
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(AbortSignal.abort());
    requests.mockImplementationOnce(async (_url, init) => {
      init.signal?.throwIfAborted();

      return answer(200, { id: "never" });
    });

    await expect(send()).resolves.toMatchObject({
      answer: "no_answer",
      code: "network_or_timeout",
    });
  });

  it("does not call an answer without a message id accepted", async () => {
    requests.mockResolvedValueOnce(answer(200, {}));

    await expect(send()).resolves.toStrictEqual({
      answer: "unclear",
      code: "accepted_without_id",
      message: null,
    });
  });
});
