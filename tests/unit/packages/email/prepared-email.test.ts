import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  prepareEmail,
  preparedEmailSchema,
  sendPreparedEmail,
} from "../../../../packages/email/resend";

const KEY = "tenant-1/newsletter/copy-1";
const GENERATED = `${"a".repeat(32)}@donor-login.invalid`;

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

const refusal = (statusCode: number, name: string, status = statusCode) =>
  answer(status, { statusCode, name, message: "The provider said no." });

const page = (status: number, body: string | null, type: string) =>
  new Response(body, { status, headers: { "Content-Type": type } });

const brokenOff = (status: number) =>
  new Response(
    new ReadableStream({
      pull: (controller) => {
        controller.error(new TypeError("terminated"));
      },
    }),
    { status },
  );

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

const unclear =
  (code: string) =>
  (status: number, said = "") => ({
    answer: "unclear",
    code,
    message: `HTTP ${status}${said}`,
  });

const contradictory = unclear("contradictory_provider_evidence");
const drift = unclear("provider_contract_drift");
const malformed = unclear("malformed_or_missing_provider_code");
const unknown = unclear("unknown_provider_code");

const typed = (name: string) => `: ${name}: The provider said no.`;

const answersTo = async (replies: Response[]) => {
  for (const reply of replies) {
    requests.mockResolvedValueOnce(reply);
  }

  const answers = await Promise.all(replies.map(async () => await send()));

  expect(requests).toHaveBeenCalledTimes(replies.length);

  return answers;
};

const answersAt = async (statuses: number[], name: string) =>
  await answersTo(statuses.map((status) => refusal(status, name)));

beforeEach(() => {
  requests.mockReset();
  vi.stubGlobal("fetch", requests);
});

afterEach(() => {
  vi.unstubAllEnvs();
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
    ["a header it does not know", { headers: { "X-Other": "1" } }],
    [
      "another word for an automatic message",
      { headers: { "Auto-Submitted": "auto-replied" } },
    ],
    ["a field it does not know", { cc: "x@example.test" }],
  ])("refuses %s", (_name, change) => {
    expect(
      preparedEmailSchema.safeParse({ ...email(), ...change }).success,
    ).toBe(false);
  });
});

describe("one counted call", () => {
  it.each([
    ["the recipient", { to: GENERATED }],
    ["a named recipient", { to: `Ana Lima <${GENERATED}>` }],
    ["the reply address", { replyTo: GENERATED }],
  ])(
    "never sends to the generated address of a donor login (%s), and names no address (AL-2671)",
    async (_name, change) => {
      requests.mockResolvedValue(answer(200, { id: "msg_1" }));

      const refused = await sendPreparedEmail(
        "re_fixture",
        { ...email(), ...change },
        KEY,
      );

      expect(requests).not.toHaveBeenCalled();
      expect(refused).toMatchObject({
        answer: "refused",
        code: "validation_error",
      });
      expect(JSON.stringify(refused)).not.toContain("donor-login");
    },
  );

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

      expect(answers).toStrictEqual(
        others.map((status) => drift(status, typed(name))),
      );
    },
  );

  it.each(EXACT_ANSWERS)(
    "does not believe %i %s when the HTTP status and the answer disagree",
    async (exact, name) => {
      const others = [200, ...STATUSES].filter((status) => status !== exact);

      const answers = await answersTo(
        others.flatMap((other) => [
          refusal(exact, name, other),
          refusal(other, name, exact),
        ]),
      );

      expect(answers).toStrictEqual(
        others.flatMap((other) => [
          contradictory(other, typed(name)),
          contradictory(exact, typed(name)),
        ]),
      );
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

    expect(answers).toStrictEqual(
      STATUSES.map((status) => drift(status, typed(name))),
    );
  });

  it.each(["something_new", "constructor"])(
    "does not guess what the unknown type %s means",
    async (name) => {
      const answers = await answersAt(STATUSES, name);

      expect(answers).toStrictEqual(
        STATUSES.map((status) => unknown(status, typed(name))),
      );
    },
  );

  it.each([
    ["no type", { statusCode: 422 }],
    ["an empty type", { statusCode: 422, name: "" }],
    ["a type that is not text", { statusCode: 422, name: 422 }],
    ["a list", [{ statusCode: 422, name: "missing_required_field" }]],
    ["nothing", null],
  ])("does not believe an error that holds %s", async (_case, body) => {
    requests.mockResolvedValueOnce(answer(422, body));

    await expect(send()).resolves.toStrictEqual(malformed(422));
  });

  it("does not believe a status that is written as text", async () => {
    requests.mockResolvedValueOnce(
      answer(422, {
        statusCode: "422",
        name: "missing_required_field",
        message: "The provider said no.",
      }),
    );

    await expect(send()).resolves.toStrictEqual(malformed(422));
  });

  it.each([
    ["missing", undefined],
    ["null", null],
    ["not text", { text: "The provider said no." }],
  ])(
    "believes an exact refusal whose explanation is %s",
    async (_case, message) => {
      requests.mockResolvedValueOnce(
        answer(422, {
          statusCode: 422,
          name: "missing_required_field",
          message,
        }),
      );

      await expect(send()).resolves.toStrictEqual({
        answer: "refused",
        code: "missing_required_field",
        message: null,
      });
    },
  );

  it.each([
    [422, "missing_required_field"],
    [429, "rate_limit_exceeded"],
    [500, "application_error"],
  ])(
    "does not believe a %i %s that gives no status of its own",
    async (status, name) => {
      const message = "The provider said no.";

      const bodies = [
        { name, message },
        { statusCode: null, name, message },
      ];

      await expect(
        answersTo(bodies.map((body) => answer(status, body))),
      ).resolves.toStrictEqual(bodies.map(() => drift(status, typed(name))));
    },
  );

  it.each([
    "application/json; charset=utf-8",
    "APPLICATION/JSON",
    "text/plain",
    null,
  ])("reads a typed error under the content type %s", async (type) => {
    const replies = [
      refusal(422, "missing_required_field"),
      refusal(429, "rate_limit_exceeded"),
      refusal(500, "application_error"),
    ];

    for (const { headers } of replies) {
      headers.delete("Content-Type");

      if (type) {
        headers.set("Content-Type", type);
      }
    }

    await expect(answersTo(replies)).resolves.toMatchObject([
      { answer: "refused", code: "missing_required_field" },
      { answer: "held_back", code: "rate_limited" },
      { answer: "no_answer", code: "provider_5xx" },
    ]);
  });

  it.each([200, 422, 500, 502])(
    "does not repeat or believe a %i answer that is not JSON, whatever it says it is",
    async (status) => {
      const replies = ["application/json", "text/html"].flatMap((type) =>
        [
          "<h1>Server error</h1>",
          "",
          '{"id":"msg_1","statusCode":500,"name":"application_error"',
        ].map((body) => page(status, body, type)),
      );

      await expect(answersTo(replies)).resolves.toStrictEqual(
        replies.map(() => malformed(status)),
      );
    },
  );

  it("does not repeat after a success without content", async () => {
    requests.mockResolvedValueOnce(page(204, null, "application/json"));

    await expect(send()).resolves.toStrictEqual(malformed(204));
  });

  it.each([200, 422, 500])(
    "reads a %i answer that breaks off as a lost connection",
    async (status) => {
      requests.mockResolvedValueOnce(brokenOff(status));

      await expect(send()).resolves.toStrictEqual({
        answer: "no_answer",
        code: "network_or_timeout",
        message: "terminated",
      });
    },
  );

  it.each([
    [200, "an error", { id: "msg_1", error: { name: "validation_error" } }],
    [200, "an error type", { id: "msg_1", name: "validation_error" }],
    [200, "the status of an error", { id: "msg_1", statusCode: 422 }],
    [
      422,
      "a refusal",
      { id: "msg_1", statusCode: 422, name: "missing_required_field" },
    ],
    [
      429,
      "a rate limit",
      { id: "msg_1", statusCode: 429, name: "rate_limit_exceeded" },
    ],
    [
      500,
      "a server error",
      { id: "msg_1", statusCode: 500, name: "application_error" },
    ],
  ])(
    "does not choose when a %i answer holds a message id and %s",
    async (status, _case, body) => {
      requests.mockResolvedValueOnce(answer(status, body));

      await expect(send()).resolves.toMatchObject({
        answer: "unclear",
        code: "contradictory_provider_evidence",
      });
    },
  );

  it.each([
    ["120", 120],
    ["0", 0],
    ["00045", 45],
    ["999999999999999999999999999999", 82_800],
    ["Wed, 21 Oct 2015 07:31:00 GMT", 60],
  ] as const)(
    "keeps a bounded Retry-After of %s for a permitted repeat",
    async (header, seconds) => {
      vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2015, 9, 21, 7, 30));
      const response = refusal(500, "internal_server_error");
      response.headers.set("retry-after", header);
      requests.mockResolvedValueOnce(response);

      await expect(send()).resolves.toMatchObject({
        answer: "no_answer",
        code: "provider_5xx",
        retryAfterSeconds: seconds,
      });
      expect(requests).toHaveBeenCalledOnce();
    },
  );

  it.each(["-2", "1.2", "4, 5", "4s", "1e4", "Mon, 31 Feb 2031 09:00:00 GMT"])(
    "ignores the malformed retry delay %s",
    async (header) => {
      const response = refusal(409, "concurrent_idempotent_requests");
      response.headers.set("Retry-After", header);
      requests.mockResolvedValueOnce(response);

      await expect(send()).resolves.not.toHaveProperty("retryAfterSeconds");
    },
  );

  it("keeps the delay from the headers when the response body breaks", async () => {
    const response = brokenOff(500);
    response.headers.set("Retry-After", "360");
    requests.mockResolvedValueOnce(response);

    await expect(send()).resolves.toMatchObject({
      answer: "no_answer",
      code: "network_or_timeout",
      retryAfterSeconds: 360,
    });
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

  it.each([
    ["no message id", {}],
    ["a blank message id", { id: " " }],
    ["a message id that is not text", { id: 7 }],
    ["a message id between blanks", { id: "  msg_1  " }],
    ["a message id of two lines", { id: "msg_1\nmsg_2" }],
    ["a list", [{ id: "msg_1" }]],
    ["only text", "msg_1"],
    ["nothing", null],
    ["a message id and a status as text", { id: "msg_1", statusCode: "422" }],
    ["a message id and a number as its type", { id: "msg_1", name: 422 }],
    ["a message id and an object as its type", { id: "msg_1", name: {} }],
  ])("does not call an answer with %s accepted", async (_case, body) => {
    requests.mockResolvedValueOnce(answer(200, body));

    await expect(send()).resolves.toStrictEqual(malformed(200));
  });

  it("accepts a message id beside empty and unknown fields", async () => {
    const body = { id: "msg_1", error: null, name: null, object: "email" };
    requests.mockResolvedValueOnce(answer(201, body));

    await expect(send()).resolves.toStrictEqual({
      answer: "accepted",
      messageId: "msg_1",
    });
  });

  it("prints nothing of what the provider said", async () => {
    const printed = vi.spyOn(console, "error").mockReturnValue(undefined);
    requests.mockResolvedValueOnce(refusal(422, "missing_required_field"));

    await expect(send()).resolves.toMatchObject({ answer: "refused" });
    expect(printed).not.toHaveBeenCalled();
  });
});

describe("the two keys of a call", () => {
  it.each([
    ["an empty provider key", "", KEY, "provider_key_unusable"],
    ["a blank provider key", " \n", KEY, "provider_key_unusable"],
    ["a provider key of two lines", "re_1\nre_2", KEY, "provider_key_unusable"],
    [
      "a provider key that is not ASCII",
      "re_clé",
      KEY,
      "provider_key_unusable",
    ],
    ["an empty submission key", "re_1", "", "submission_key_unusable"],
    ["a blank submission key", "re_1", " ", "submission_key_unusable"],
    [
      "a submission key that a header would shorten",
      "re_1",
      `${KEY} `,
      "submission_key_unusable",
    ],
    [
      "a submission key of two lines",
      "re_1",
      `${KEY}\n2`,
      "submission_key_unusable",
    ],
    [
      "a submission key of 257 characters",
      "re_1",
      "k".repeat(257),
      "submission_key_unusable",
    ],
  ])("calls nobody with %s", async (_case, apiKey, key, code) => {
    vi.stubEnv("RESEND_API_KEY", "re_of_the_platform");
    requests.mockImplementation(async () => answer(200, { id: "msg_1" }));

    await expect(
      sendPreparedEmail(apiKey, email(), key),
    ).resolves.toStrictEqual({ answer: "refused", code, message: null });
    expect(requests).not.toHaveBeenCalled();
  });

  it("go out as they are, up to 256 characters and without the blanks around a stored key", async () => {
    const longest = "k".repeat(256);
    requests.mockResolvedValueOnce(answer(200, { id: "msg_1" }));

    await expect(
      sendPreparedEmail(" re_1\n", email(), longest),
    ).resolves.toMatchObject({ answer: "accepted" });

    const headers = new Headers(requests.mock.lastCall?.[1].headers);

    expect(headers.get("Authorization")).toBe("Bearer re_1");
    expect(headers.get("Idempotency-Key")).toBe(longest);
  });
});
