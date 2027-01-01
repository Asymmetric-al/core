import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RESEND_LIMITS } from "../../../../packages/email/constants";
import {
  arrivedMailOf,
  listReceivedAttachments,
  listReceivedPage,
  readOriginalHeader,
  readReceivedMail,
  storableText,
} from "../../../../packages/email/resend";

import type { JsonObject } from "@asym/database/types";

const KEY = "re_local_receiving_fixture";
const ID = "4ef9a417-02e9-4d39-ad75-9611e0fcc33c";
const ORIGINAL = "https://download.example.test/raw/1?signature=x";
const HOSTS = ["download.example.test"];

const requests = vi.fn<(url: URL, init: RequestInit) => Promise<Response>>();

const received = (changes: JsonObject = {}) => ({
  object: "email",
  id: ID,
  to: ["help@in.example.org"],
  from: "Ana <ana@person.example>",
  created_at: "2026-12-29T12:00:00.000Z",
  subject: "A question",
  bcc: [],
  cc: null,
  reply_to: ["ana@home.example"],
  received_for: ["help@in.example.org"],
  html: "<p>Hello</p>",
  text: "Hello",
  headers: { "message-id": "<1@person.example>" },
  message_id: "<1@person.example>",
  raw: { download_url: ORIGINAL, expires_at: "2026-12-29T13:00:00.000Z" },
  attachments: [],
  ...changes,
});

const attachment = (id: string, changes: JsonObject = {}) => ({
  id,
  filename: `${id}.pdf`,
  size: 10,
  content_type: "application/pdf",
  content_id: null,
  content_disposition: "attachment",
  download_url: `https://download.example.test/${id}`,
  expires_at: "2026-12-29T13:00:00.000Z",
  ...changes,
});

const refusal = (statusCode: number, name: string) =>
  Response.json(
    { statusCode, name, message: "The provider said no." },
    { status: statusCode },
  );

const answer = (body: JsonObject) => {
  requests.mockResolvedValueOnce(Response.json(body));
};

const page = (rows: JsonObject[], hasMore = false) =>
  Response.json({ object: "list", has_more: hasMore, data: rows });

const paths = () =>
  requests.mock.calls.map(([url]) => `${url.pathname}${url.search}`);

beforeEach(() => {
  requests.mockReset();
  vi.spyOn(console, "error").mockReturnValue();
  vi.stubGlobal(
    "fetch",
    async (input: string | URL, init: RequestInit) =>
      await requests(new URL(input), init),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const failures: [string, () => Response, string][] = [
  ["the key is refused", () => refusal(403, "invalid_api_key"), "key_refused"],
  [
    "the key only sends",
    () => refusal(401, "restricted_api_key"),
    "key_sends_only",
  ],
  ["Resend is busy", () => refusal(429, "rate_limit_exceeded"), "unavailable"],
  ["Resend has a fault", () => refusal(500, "internal_error"), "unavailable"],
  [
    "the answer cannot be read",
    () => new Response("<html>", { status: 502 }),
    "unavailable",
  ],
  ["it no longer has the message", () => refusal(404, "not_found"), "missing"],
];

describe("reading one received message", () => {
  it("asks for that message only, with its pictures left out of the text", async () => {
    answer(received({ attachments: [attachment("a_1"), attachment("a_2")] }));

    await expect(readReceivedMail(KEY, ID)).resolves.toStrictEqual({
      outcome: "read",
      mail: {
        text: "Hello",
        html: "<p>Hello</p>",
        headers: { "message-id": "<1@person.example>" },
        replyTo: ["ana@home.example"],
        messageId: "<1@person.example>",
        attachments: 2,
        originalUrl: ORIGINAL,
      },
    });
    expect(paths()).toEqual([`/emails/receiving/${ID}?html_format=cid`]);

    const [url, init] = requests.mock.calls[0] ?? [];
    expect(url?.origin).toBe("https://api.resend.com");
    expect(init?.method).toBe("GET");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(init?.headers).get("authorization")).toBe(
      `Bearer ${KEY}`,
    );
  });

  it("tells a message without words from an answer that says nothing", async () => {
    answer(
      received({
        html: null,
        text: null,
        reply_to: null,
        headers: null,
        message_id: undefined,
        raw: null,
        attachments: [attachment("a_1")],
      }),
    );
    await expect(readReceivedMail(KEY, ID)).resolves.toStrictEqual({
      outcome: "read",
      mail: {
        text: null,
        html: null,
        headers: null,
        replyTo: null,
        messageId: null,
        attachments: 1,
        originalUrl: null,
      },
    });

    answer({});
    await expect(readReceivedMail(KEY, ID)).resolves.toStrictEqual({
      outcome: "incomplete",
    });
  });

  it.each<[string, JsonObject]>([
    ["is about another message", { id: "another" }],
    ["leaves the text out", { text: undefined }],
    ["has a text of another kind", { html: { value: "x" } }],
    ["has headers of another kind", { headers: { subject: ["a", "b"] } }],
    ["leaves the attachments out", { attachments: undefined }],
    ["names an original without an address", { raw: { expires_at: "x" } }],
  ])("takes nothing from an answer that %s", async (_name, changes) => {
    answer(received(changes));

    await expect(readReceivedMail(KEY, ID)).resolves.toStrictEqual({
      outcome: "incomplete",
    });
  });

  it("knows a message whose answer names nobody to reply to", async () => {
    answer(received({ reply_to: undefined }));

    await expect(readReceivedMail(KEY, ID)).resolves.toMatchObject({
      outcome: "read",
      mail: { replyTo: null },
    });
  });

  it("leaves out what no database can keep", async () => {
    answer(received({ text: "a\0b\uD800c", html: "\0", reply_to: ["a\0@b"] }));

    await expect(readReceivedMail(KEY, ID)).resolves.toMatchObject({
      mail: { text: "ab\uFFFDc", html: "", replyTo: ["a@b"] },
    });
  });

  it.each(["text", "html"])(
    "takes %s up to the limit and not one byte more",
    async (field) => {
      const longest = "é".repeat(RESEND_LIMITS.maxReceivedTextBytes / 2);

      answer(received({ [field]: longest }));
      await expect(readReceivedMail(KEY, ID)).resolves.toMatchObject({
        outcome: "read",
      });

      answer(received({ [field]: `${longest}a` }));
      await expect(readReceivedMail(KEY, ID)).resolves.toStrictEqual({
        outcome: "too_large",
      });
    },
  );

  it.each(failures)("says so when %s", async (_name, response, outcome) => {
    requests.mockResolvedValueOnce(response());

    await expect(readReceivedMail(KEY, ID)).resolves.toStrictEqual({ outcome });
  });

  it("says so when Resend cannot be reached", async () => {
    requests.mockRejectedValueOnce(new TypeError("fetch failed"));

    await expect(readReceivedMail(KEY, ID)).resolves.toStrictEqual({
      outcome: "unavailable",
    });
  });

  it("sends no request for something that is no message id", async () => {
    for (const id of ["", "..", "a/b", "a?b", "a b"]) {
      await expect(readReceivedMail(KEY, id)).resolves.toStrictEqual({
        outcome: "incomplete",
      });
      await expect(listReceivedAttachments(KEY, id)).resolves.toStrictEqual({
        outcome: "incomplete",
      });
    }

    expect(requests).not.toHaveBeenCalled();
  });
});

describe("listing the attachments of a message", () => {
  it("follows every page to the end", async () => {
    const first = Array.from({ length: 100 }, (_, index) =>
      attachment(`a_${index}`),
    );

    requests.mockResolvedValueOnce(page(first, true));
    requests.mockResolvedValueOnce(page([attachment("a_100")]));

    await expect(listReceivedAttachments(KEY, ID)).resolves.toStrictEqual({
      outcome: "read",
      ids: [...first.map(({ id }) => id), "a_100"],
    });
    expect(paths()).toEqual([
      `/emails/receiving/${ID}/attachments?limit=100`,
      `/emails/receiving/${ID}/attachments?limit=100&after=a_99`,
    ]);
  });

  it("knows a message without attachments", async () => {
    requests.mockResolvedValueOnce(page([]));

    await expect(listReceivedAttachments(KEY, ID)).resolves.toStrictEqual({
      outcome: "read",
      ids: [],
    });
  });

  it.each<[string, () => Response]>([
    [
      "leaves out where a file is",
      () => page([attachment("a_1"), attachment("a_2", { download_url: "" })]),
    ],
    [
      "leaves out which file it is",
      () => page([attachment("a_1", { id: undefined })]),
    ],
    ["names a file twice", () => page([attachment("a_1"), attachment("a_1")])],
    ["is no list", () => Response.json({})],
    [
      "does not say whether there is more",
      () => Response.json({ object: "list", data: [attachment("a_1")] }),
    ],
    ["promises more and gives nothing", () => page([], true)],
  ])("never counts fewer when the answer %s", async (_name, response) => {
    requests.mockImplementation(async () => response());

    await expect(listReceivedAttachments(KEY, ID)).resolves.toStrictEqual({
      outcome: "incomplete",
    });
  });

  it("stops at its page limit, and says that it is not the end", async () => {
    let next = 0;
    requests.mockImplementation(async () =>
      page(
        Array.from({ length: 100 }, () => attachment(`a_${next++}`)),
        true,
      ),
    );

    await expect(listReceivedAttachments(KEY, ID)).resolves.toStrictEqual({
      outcome: "incomplete",
    });
    expect(requests).toHaveBeenCalledTimes(
      RESEND_LIMITS.maxReceivedAttachmentListPages,
    );
  });

  it.each(failures)("says so when %s", async (_name, response, outcome) => {
    requests.mockResolvedValueOnce(response());

    await expect(listReceivedAttachments(KEY, ID)).resolves.toStrictEqual({
      outcome,
    });
  });
});

describe("listing what Resend received", () => {
  const { object: _object, html, text, headers, raw, ...listed } = received();

  it("reads one page, the newest first", async () => {
    requests.mockResolvedValueOnce(page([listed], true));

    await expect(listReceivedPage(KEY, null)).resolves.toStrictEqual({
      outcome: "read",
      hasMore: true,
      unreadable: 0,
      mails: [
        {
          id: ID,
          from: "Ana <ana@person.example>",
          subject: "A question",
          to: ["help@in.example.org"],
          cc: [],
          bcc: [],
          receivedFor: ["help@in.example.org"],
          receivedAt: "2026-12-29T12:00:00.000Z",
        },
      ],
    });
    expect([html, text, headers, raw]).not.toContain(undefined);
    expect(paths()).toEqual(["/emails/receiving?limit=100"]);
  });

  it("reads a page as Resend documents it, without the field for forwarded mail", async () => {
    requests.mockResolvedValueOnce(
      page([
        {
          id: ID,
          to: ["help@in.example.org"],
          from: "ana@person.example",
          created_at: "2026-10-09 14:37:40.951732+00",
          subject: "Hello World",
          bcc: [],
          cc: [],
          reply_to: [],
          message_id: "<111-222-333@email.example.com>",
          attachments: [],
        },
      ]),
    );

    await expect(listReceivedPage(KEY, null)).resolves.toMatchObject({
      outcome: "read",
      mails: [
        {
          id: ID,
          receivedFor: [],
          receivedAt: "2026-10-09T14:37:40.951Z",
        },
      ],
    });
  });

  it("does not stop at a message without a sender or a subject", async () => {
    requests.mockResolvedValueOnce(
      page([
        { ...listed, from: null, subject: undefined, to: null },
        { ...listed, id: "second" },
      ]),
    );

    await expect(listReceivedPage(KEY, null)).resolves.toMatchObject({
      outcome: "read",
      mails: [{ id: ID, from: "", subject: null, to: [] }, { id: "second" }],
    });
  });

  it("goes on after the message it is given", async () => {
    requests.mockResolvedValueOnce(page([]));

    await expect(listReceivedPage(KEY, ID)).resolves.toStrictEqual({
      outcome: "read",
      hasMore: false,
      unreadable: 0,
      mails: [],
    });
    expect(paths()).toEqual([`/emails/receiving?limit=100&after=${ID}`]);
  });

  it("asks to start over when Resend no longer knows that message", async () => {
    for (const [status, name] of [
      [404, "not_found"],
      [422, "validation_error"],
      [400, "invalid_parameter"],
    ] as const) {
      requests.mockImplementation(async () => refusal(status, name));

      await expect(listReceivedPage(KEY, ID)).resolves.toStrictEqual({
        outcome: "restart",
      });
      await expect(listReceivedPage(KEY, null)).resolves.toStrictEqual({
        outcome: "unavailable",
      });
    }

    await expect(listReceivedPage(KEY, "a/b")).resolves.toStrictEqual({
      outcome: "restart",
    });
  });

  it.each<[string, JsonObject]>([
    ["has no id", { id: undefined }],
    ["has no time", { created_at: "yesterday" }],
    ["has no time at all", { created_at: undefined }],
    ["has recipients of another kind", { to: "help@in.example.org" }],
    ["has a recipient that is no text", { cc: ["ana@home.example", 7] }],
  ])(
    "leaves out and counts a message that %s, and goes on after the others",
    async (_name, changes) => {
      for (const mails of [
        [{ ...listed, ...changes }, listed],
        [listed, { ...listed, ...changes }],
      ]) {
        requests.mockResolvedValueOnce(page(mails, true));

        await expect(listReceivedPage(KEY, null)).resolves.toMatchObject({
          outcome: "read",
          hasMore: true,
          unreadable: 1,
          mails: [{ id: ID }],
        });
      }
    },
  );

  it("takes no page that goes on and holds nothing readable", async () => {
    requests.mockResolvedValueOnce(
      page([{ ...listed, created_at: "yesterday" }], true),
    );

    await expect(listReceivedPage(KEY, null)).resolves.toStrictEqual({
      outcome: "incomplete",
    });
  });

  it.each<[string, () => Response]>([
    ["without the documented fields", () => Response.json({})],
    ["that promises more and names nothing", () => page([], true)],
    [
      "that promises more and does not move on",
      () => page([{ ...listed, id: "other" }, listed], true),
    ],
  ])("takes no page %s", async (_name, said) => {
    requests.mockResolvedValueOnce(said());

    await expect(listReceivedPage(KEY, ID)).resolves.toStrictEqual({
      outcome: "incomplete",
    });
  });

  it("says so when the key is refused, and does not start over", async () => {
    requests.mockResolvedValueOnce(refusal(403, "invalid_api_key"));

    await expect(listReceivedPage(KEY, ID)).resolves.toStrictEqual({
      outcome: "key_refused",
    });
  });
});

describe("reading what an event says about a message that arrived", () => {
  const event = (changes: JsonObject = {}, type = "email.received") => ({
    type,
    created_at: "2026-12-29T12:00:05.000Z",
    data: {
      email_id: ID,
      created_at: "2026-12-29T12:00:00.123456Z",
      from: "ana@person.example",
      to: ["help@in.example.org"],
      cc: ["bo@person.example"],
      bcc: [],
      received_for: ["old@example.org"],
      message_id: "<1@person.example>",
      subject: "A question",
      attachments: [],
      ...changes,
    },
  });

  it("gives the same facts as a row of the list", () => {
    expect(arrivedMailOf(event())).toStrictEqual({
      id: ID,
      from: "ana@person.example",
      subject: "A question",
      to: ["help@in.example.org"],
      cc: ["bo@person.example"],
      bcc: [],
      receivedFor: ["old@example.org"],
      receivedAt: "2026-12-29T12:00:00.123Z",
    });
  });

  it("does without everything but the id and readable recipients", () => {
    expect(
      arrivedMailOf(
        event({
          from: null,
          to: undefined,
          cc: null,
          bcc: null,
          received_for: undefined,
          subject: 7,
        }),
      ),
    ).toMatchObject({
      id: ID,
      from: "",
      subject: null,
      to: [],
      cc: [],
      bcc: [],
      receivedFor: [],
    });
  });

  it.each<[string, JsonObject]>([
    ["no id", { email_id: undefined }],
    ["an empty id", { email_id: "" }],
    ["an id that is a path", { email_id: "../domains" }],
    ["recipients of another kind", { to: "help@in.example.org" }],
    ["a recipient that is no text", { received_for: [null] }],
  ])("gives nothing for an event with %s", (_name, changes) => {
    expect(arrivedMailOf(event(changes))).toBeNull();
  });

  it("takes the time of the event for a message without a time, and never a time to come", () => {
    vi.useFakeTimers({ now: new Date("2026-12-30T08:00:00.000Z") });

    try {
      for (const [created, expected] of [
        [undefined, "2026-12-29T12:00:05.000Z"],
        ["yesterday", "2026-12-29T12:00:05.000Z"],
        ["1066-10-14T09:00:00Z", "2026-12-29T12:00:05.000Z"],
        ["2099-01-01T00:00:00Z", "2026-12-30T08:00:00.000Z"],
      ] as const) {
        expect(arrivedMailOf(event({ created_at: created }))).toMatchObject({
          receivedAt: expected,
        });
      }

      expect(
        arrivedMailOf({
          ...event({ created_at: undefined }),
          created_at: "at noon",
        }),
      ).toMatchObject({ receivedAt: "2026-12-30T08:00:00.000Z" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves out what no database can keep", () => {
    expect(storableText("a\0b\uD800c\u{1F600}")).toBe("ab\uFFFDc\u{1F600}");
    expect(
      arrivedMailOf(event({ subject: "a\0b\uD800", cc: ["a\0@b.example"] })),
    ).toMatchObject({ subject: "ab\uFFFD", cc: ["a@b.example"] });
  });
});

describe("reading the header of the original", () => {
  const HEADER = "Received: from a by b\r\n\tfor <c@d.example>\r\nTo: é@x";

  const FIELDS = [
    { name: "received", value: "from a by b\tfor <c@d.example>" },
    { name: "to", value: "é@x" },
  ];

  const serve = (...chunks: (string | Uint8Array)[]) => {
    const encoder = new TextEncoder();
    const cancelled = vi.fn<() => void>();

    requests.mockResolvedValueOnce(
      new Response(
        new ReadableStream<Uint8Array>({
          pull(controller) {
            const chunk = chunks.shift();

            if (chunk === undefined) {
              controller.close();
            } else {
              controller.enqueue(
                chunk instanceof Uint8Array ? chunk : encoder.encode(chunk),
              );
            }
          },
          cancel: cancelled,
        }),
      ),
    );

    return cancelled;
  };

  const read = (url = ORIGINAL, hosts = HOSTS) =>
    readOriginalHeader(url, hosts);

  it("stops at the first empty line and reads nothing of the message", async () => {
    const cancelled = serve(`${HEADER}\r`, "\n\r", "\nsecret words", "more");

    await expect(read()).resolves.toStrictEqual({
      outcome: "read",
      fields: FIELDS,
    });
    expect(cancelled).toHaveBeenCalledOnce();

    const [url, init] = requests.mock.calls[0] ?? [];
    expect(url?.href).toBe(ORIGINAL);
    expect(init?.redirect).toBe("manual");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(new Headers(init?.headers).has("authorization")).toBe(false);
  });

  it.each([
    [
      "no words after the header",
      ["A: 1\r\nB: 2\r\n"],
      [
        { name: "a", value: "1" },
        { name: "b", value: "2" },
      ],
    ],
    ["no header at all", ["\r\nwords"], []],
    ["bare line feeds only", ["A: 1\nB: 2\n\nwords"], []],
    [
      "an empty line of bare line feeds before the true end",
      ["Received: from x by b for y\n\n", ": by b for z\r\nA: 1\r\n\r\nwords"],
      [],
    ],
  ])("reads an original with %s", async (_name, original, fields) => {
    serve(...original);

    await expect(read()).resolves.toStrictEqual({ outcome: "read", fields });
  });

  it("takes a header up to the limit and not one byte more", async () => {
    const name = "a: ";

    const longest =
      name + "b".repeat(RESEND_LIMITS.maxOriginalHeaderBytes - name.length);

    serve(`${longest}\r\n\r\nwords`);
    await expect(read()).resolves.toStrictEqual({
      outcome: "read",
      fields: [{ name: "a", value: longest.slice(name.length) }],
    });

    serve(`${longest}b\r\n\r\nwords`);
    await expect(read()).resolves.toStrictEqual({ outcome: "too_large" });

    const cancelled = serve(longest, longest, longest, longest);
    await expect(read()).resolves.toStrictEqual({ outcome: "too_large" });
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it.each([
    ["another host", "https://evil.example/raw", "https://evil.example"],
    [
      "a host below the tested one",
      "https://a.download.example.test/raw",
      "https://a.download.example.test",
    ],
    [
      "no encryption",
      "http://download.example.test/raw",
      "http://download.example.test",
    ],
    [
      "another port",
      "https://download.example.test:8443/raw",
      "https://download.example.test:8443",
    ],
    [
      "a name and password",
      "https://a:b@download.example.test/raw",
      "https://download.example.test",
    ],
    ["no address", "download.example.test/raw", null],
  ])(
    "never asks an address with %s, and says which without its secret part",
    async (_name, url, origin) => {
      await expect(read(url)).resolves.toStrictEqual({
        outcome: "not_approved",
        origin,
      });
      expect(requests).not.toHaveBeenCalled();
    },
  );

  it("never asks before a release has tested a host", async () => {
    await expect(read(ORIGINAL, [])).resolves.toMatchObject({
      outcome: "not_approved",
    });
    expect(requests).not.toHaveBeenCalled();
  });

  it.each([204, 301, 302, 307, 403, 404, 408, 429, 500, 503])(
    "can be asked again when the answer is %i, and follows nothing",
    async (status) => {
      requests.mockResolvedValueOnce(
        new Response(status === 204 ? null : "words", {
          status,
          headers: { location: "https://evil.example/" },
        }),
      );

      await expect(read()).resolves.toStrictEqual({ outcome: "unavailable" });
      expect(requests).toHaveBeenCalledOnce();
    },
  );

  it("can be asked again when the connection fails, also half-way", async () => {
    requests.mockRejectedValueOnce(new TypeError("fetch failed"));
    await expect(read()).resolves.toStrictEqual({ outcome: "unavailable" });

    requests.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(new TypeError("terminated"));
          },
        }),
      ),
    );
    await expect(read()).resolves.toStrictEqual({ outcome: "unavailable" });
  });
});
