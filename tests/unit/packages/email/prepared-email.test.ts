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

const answer = (status: number, body: unknown) =>
  Response.json(body, { status });

const refusal = (statusCode: number, name: string) =>
  answer(statusCode, { statusCode, name, message: "The provider said no." });

const send = () => sendPreparedEmail("re_fixture", email(), KEY);

const EXACT_ANSWERS = [
  [400, "invalid_idempotency_key", "refused", "invalid_idempotency_key"],
  [401, "missing_api_key", "refused", "missing_api_key"],
  [403, "invalid_api_key", "refused", "invalid_api_key"],
  [404, "not_found", "refused", "not_found"],
  [405, "method_not_allowed", "refused", "method_not_allowed"],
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
  [422, "invalid_attachment", "refused", "invalid_attachment"],
  [422, "invalid_from_address", "refused", "invalid_from_address"],
  [422, "missing_required_field", "refused", "missing_required_field"],
  [429, "daily_quota_exceeded", "held_back", "daily_quota_exceeded"],
  [429, "monthly_quota_exceeded", "held_back", "monthly_quota_exceeded"],
  [429, "rate_limit_exceeded", "held_back", "rate_limited"],
  [451, "security_error", "refused", "security_error"],
  [500, "application_error", "no_answer", "provider_5xx"],
  [500, "internal_server_error", "no_answer", "provider_5xx"],
] as const;

const STATUSES = [
  400, 401, 403, 404, 405, 409, 413, 422, 429, 451, 500, 502, 503,
];

const DRIFT = {
  answer: "unclear",
  code: "provider_contract_drift",
  message: "The provider said no.",
};

const answersAt = async (statuses: number[], name: string) => {
  for (const status of statuses) {
    requests.mockResolvedValueOnce(refusal(status, name));
  }

  return await Promise.all(statuses.map(async () => await send()));
};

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

  it.each(EXACT_ANSWERS)(
    "reads %i %s as %s",
    async (status, name, kind, code) => {
      requests.mockResolvedValueOnce(refusal(status, name));

      await expect(send()).resolves.toStrictEqual({
        answer: kind,
        code,
        message: "The provider said no.",
      });
      expect(requests).toHaveBeenCalledOnce();
    },
  );

  it.each(EXACT_ANSWERS)(
    "takes %i as the only status for %s",
    async (exact, name) => {
      const others = STATUSES.filter((status) => status !== exact);
      const answers = await answersAt(others, name);

      expect(answers).toStrictEqual(others.map(() => DRIFT));
    },
  );

  it.each([
    "invalid_access",
    "invalid_parameter",
    "invalid_region",
    "restricted_api_key",
    "validation_error",
  ])("does not take %s for a refusal at any status", async (name) => {
    const answers = await answersAt(STATUSES, name);

    expect(answers).toStrictEqual(STATUSES.map(() => DRIFT));
  });

  it.each(["something_new", "constructor"])(
    "does not guess what the unknown type %s means",
    async (name) => {
      const answers = await answersAt(STATUSES, name);

      expect(answers).toStrictEqual(
        STATUSES.map(() => ({ ...DRIFT, code: "unknown_provider_code" })),
      );
    },
  );

  it.each([
    ["no type", { statusCode: 422, message: "The provider said no." }],
    ["an empty type", { statusCode: 422, name: "" }],
    ["a type that is not text", { statusCode: 422, name: 422 }],
    ["a list", [{ statusCode: 422, name: "missing_required_field" }]],
    ["nothing", null],
  ])("does not believe an error that holds %s", async (_case, body) => {
    requests.mockResolvedValueOnce(answer(422, body));

    await expect(send()).resolves.toMatchObject({
      answer: "unclear",
      code: "malformed_or_missing_provider_code",
    });
  });

  it("does not believe a status that is written as text", async () => {
    requests.mockResolvedValueOnce(
      answer(422, {
        statusCode: "422",
        name: "missing_required_field",
        message: "The provider said no.",
      }),
    );

    await expect(send()).resolves.toStrictEqual(DRIFT);
  });

  it("does not take an error without a status for a broken connection", async () => {
    requests.mockResolvedValueOnce(
      answer(422, {
        name: "application_error",
        message: "The provider said no.",
      }),
    );

    await expect(send()).resolves.toStrictEqual(DRIFT);
  });

  it("reads a typed error that does not say it is JSON", async () => {
    requests.mockResolvedValueOnce(
      Response.json(
        {
          statusCode: 429,
          name: "rate_limit_exceeded",
          message: "The provider said no.",
        },
        { status: 429, headers: { "Content-Type": "text/plain" } },
      ),
    );

    await expect(send()).resolves.toStrictEqual({
      answer: "held_back",
      code: "rate_limited",
      message: "The provider said no.",
    });
  });

  it.each([500, 502])(
    "does not repeat after a %i page that is not the provider's own answer",
    async (status) => {
      requests.mockResolvedValueOnce(
        new Response("<h1>Server error</h1>", {
          status,
          headers: { "Content-Type": "text/html" },
        }),
      );

      await expect(send()).resolves.toMatchObject({
        answer: "unclear",
        code: "malformed_or_missing_provider_code",
      });
    },
  );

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

  it.each([
    ["no message id", {}],
    ["a blank message id", { id: " " }],
    ["a message id that is not text", { id: 7 }],
    ["nothing", null],
  ])("does not call an answer with %s accepted", async (_case, body) => {
    requests.mockResolvedValueOnce(answer(200, body));

    await expect(send()).resolves.toStrictEqual({
      answer: "unclear",
      code: "malformed_or_missing_provider_code",
      message: null,
    });
  });
});
