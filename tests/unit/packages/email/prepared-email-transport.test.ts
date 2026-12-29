import { once } from "node:events";
import { createServer } from "node:net";
import type { Server, Socket } from "node:net";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  prepareEmail,
  sendPreparedEmail,
} from "../../../../packages/email/resend";
import { createResendClientInstance } from "../../../../packages/email/resend/sdk";
import { allowUnitLoopback } from "../../../setup/unit-network.mjs";

const API_KEY = "re_fixture";
const KEY = "newsletter/copy-1";
const HEAD_END = "\r\n\r\n";

const portSchema = z.object({ port: z.number() });

const email = {
  from: { email: "news@example.test", name: "Hope, Mission" },
  to: { email: "ana@example.test", name: "Ana Lima" },
  subject: "News from the field",
  html: "<p>Hello</p>",
  text: "Hello",
  tags: [{ name: "asym_record", value: "1" }],
};

const everyField = {
  ...email,
  replyTo: { email: "worker@example.test", name: "Sam Ortiz" },
  headers: {
    "In-Reply-To": "<first@example.test>",
    References: "<first@example.test>",
    "List-Unsubscribe": "<https://example.test/leave?id=1&t=2>",
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  },
  tags: [
    { name: "asym_record", value: "1" },
    { name: "purpose", value: "newsletter" },
  ],
};

const requests: string[] = [];
const sockets: Socket[] = [];
let server: Server;
let origin: string;
let reply: (socket: Socket) => void;

const http = (status: string, headers: string[], body: string) =>
  [`HTTP/1.1 ${status}`, ...headers, "", body].join("\r\n");

const whole = (status: string, body: string, headers: string[] = []) =>
  http(
    status,
    [
      ...headers,
      "Content-Type: application/json",
      `Content-Length: ${Buffer.byteLength(body)}`,
      "Connection: close",
    ],
    body,
  );

const answerWith = (text: string) => {
  reply = (socket) => {
    socket.end(text);
  };
};

const send = () => sendPreparedEmail(API_KEY, prepareEmail(everyField), KEY);

const malformed = (status: number) => ({
  answer: "unclear",
  code: "malformed_or_missing_provider_code",
  message: `HTTP ${status}`,
});

function receive(socket: Socket) {
  let text = "";
  sockets.push(socket);
  socket.setEncoding("latin1");
  socket.on("error", () => undefined);

  socket.on("data", (part: string) => {
    text += part;
    const end = text.indexOf(HEAD_END);
    const length = /^content-length: (\d+)/im.exec(text.slice(0, end))?.[1];

    if (
      end !== -1 &&
      text.length === end + HEAD_END.length + Number(length ?? 0)
    ) {
      requests.push(text);
      text = "";
      reply(socket);
    }
  });
}

beforeEach(async () => {
  requests.length = 0;
  sockets.length = 0;
  answerWith(whole("200 OK", '{"id":"msg_1"}'));

  server = createServer(receive);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  origin = `http://127.0.0.1:${portSchema.parse(server.address()).port}`;
  allowUnitLoopback(origin);
  vi.stubEnv("RESEND_BASE_URL", origin);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();

  for (const socket of sockets) {
    socket.destroy();
  }

  server.close();
  await once(server, "close");
});

describe("the request on the wire", () => {
  it.each([
    ["every field", everyField],
    ["no reply address, headers or tags", { ...email, tags: [] }],
    [
      "other scripts, quotes and line breaks",
      {
        ...everyField,
        from: { email: "news@example.test", name: "Misión Esperanza" },
        subject: "“Nyheter” – 希望 🌍",
        html: '<p class="a">Olá, "Ana" & \\ família\u2028🌍</p>\r\n',
        text: 'Olá, "Ana"\r\n\tfamília\u0000 🌍',
      },
    ],
  ])("is the library's own, byte for byte: %s", async (_case, input) => {
    const prepared = prepareEmail(input);

    await sendPreparedEmail(API_KEY, prepared, KEY);

    await createResendClientInstance(API_KEY).emails.send(prepared, {
      idempotencyKey: KEY,
    });

    expect(requests).toHaveLength(2);
    expect(requests[0]).toBe(requests[1]);
  });

  it("holds the reply address, the headers and the tags in a fixed order", async () => {
    await expect(send()).resolves.toStrictEqual({
      answer: "accepted",
      messageId: "msg_1",
    });

    const [head = "", body] = requests[0]?.split(HEAD_END) ?? [];
    const [line, ...fields] = head.split("\r\n");

    const headers = new Headers(
      fields.map((field): [string, string] => {
        const [name = "", value = ""] = field.split(": ");

        return [name, value];
      }),
    );

    expect(line).toBe("POST /emails HTTP/1.1");
    expect(Object.fromEntries(headers)).toMatchObject({
      authorization: `Bearer ${API_KEY}`,
      "content-type": "application/json",
      "idempotency-key": KEY,
    });
    expect(headers.get("User-Agent")).toMatch(/^resend-node:\d/);
    expect(body).toBe(
      [
        String.raw`{"from":"\"Hope, Mission\" <news@example.test>"`,
        '"headers":{"In-Reply-To":"<first@example.test>"',
        '"References":"<first@example.test>"',
        '"List-Unsubscribe":"<https://example.test/leave?id=1&t=2>"',
        '"List-Unsubscribe-Post":"List-Unsubscribe=One-Click"}',
        '"html":"<p>Hello</p>"',
        '"reply_to":"Sam Ortiz <worker@example.test>"',
        '"subject":"News from the field"',
        '"tags":[{"name":"asym_record","value":"1"}',
        '{"name":"purpose","value":"newsletter"}]',
        '"text":"Hello"',
        '"to":"Ana Lima <ana@example.test>"}',
      ].join(","),
    );
  });
});

describe("the answer on the wire", () => {
  it.each([
    [
      "422 Unprocessable Entity",
      '{"statusCode":422,"name":"missing_required_field","message":"No."}',
      { answer: "refused", code: "missing_required_field", message: "No." },
    ],
    [
      "500 Internal Server Error",
      '{"statusCode":500,"name":"application_error","message":"No."}',
      { answer: "no_answer", code: "provider_5xx", message: "No." },
    ],
    [
      "500 Internal Server Error",
      '{"statusCode":422,"name":"missing_required_field","message":"No."}',
      {
        answer: "unclear",
        code: "contradictory_provider_evidence",
        message: "HTTP 500: missing_required_field: No.",
      },
    ],
    ["204 No Content", "", malformed(204)],
  ])("is read with its real status: %s %s", async (status, body, answer) => {
    answerWith(whole(status, body));

    await expect(send()).resolves.toStrictEqual(answer);
    expect(requests).toHaveLength(1);
  });

  it.each([
    [200, '{"id":"msg_A","id":"msg_B"}'],
    [200, String.raw`{"id":"msg_A","\u0069d":"msg_B"}`],
    [200, String.raw`{"id":"msg_A","note":"\u003a","id":"msg_B"}`],
    [200, String.raw`{"id":"msg_A","note":"\u0022:","id":"msg_B"}`],
    [200, '{ "id" : "msg_A", "to" : [{ "id" : 1 }], "id" : "msg_B" }'],
    [200, '{"error":{"name":"validation_error"},"id":"msg_1","error":null}'],
    [
      422,
      '{"statusCode":500,"statusCode":422,"name":"missing_required_field"}',
    ],
    [
      422,
      String.raw`{"statusCode":500,"status\u0043ode":422,"name":"missing_required_field"}`,
    ],
    [
      429,
      '{"statusCode":429,"name":"security_error","name":"rate_limit_exceeded"}',
    ],
    [
      409,
      String.raw`{"statusCode":409,"name":"invalid_idempotent_request","n\u0061me":"concurrent_idempotent_requests"}`,
    ],
  ])(
    "is unreadable when a %i says the same field twice: %s",
    async (status, body) => {
      answerWith(whole(`${status} Fixture`, body));

      await expect(send()).resolves.toStrictEqual(malformed(status));
      expect(requests).toHaveLength(1);
    },
  );

  it.each([
    [409, "concurrent_idempotent_requests", "invalid_idempotent_request"],
    [422, "missing_required_field", "application_error"],
    [429, "rate_limit_exceeded", "security_error"],
    [500, "application_error", "missing_required_field"],
  ])(
    "is contradictory when a %i holds %s and, under error, %s",
    async (statusCode, name, other) => {
      answerWith(
        whole(
          `${statusCode} Fixture`,
          JSON.stringify({
            statusCode,
            name,
            error: { statusCode, name: other },
          }),
        ),
      );

      await expect(send()).resolves.toStrictEqual({
        answer: "unclear",
        code: "contradictory_provider_evidence",
        message: `HTTP ${statusCode}: ${name}`,
      });
      expect(requests).toHaveLength(1);
    },
  );

  it.each([
    [200, String.raw`{"\u0069d":"msg_1"}`],
    [200, '{ "id" : "msg_1", "error" : null }'],
    [200, String.raw`{"id":"msg_1","note":"\"id\":\"msg_2\",{\"id\":[1]}"}`],
    [
      200,
      String.raw`{"note":"ends with \\","id":"msg_1","\",\"id\":":"msg_2"}`,
    ],
    [200, '{"id":"msg_1","to":[{"id":"1","name":"A"},{"id":"2","name":"B"}]}'],
  ])("is accepted when a %i has one message id: %s", async (status, body) => {
    answerWith(whole(`${status} Fixture`, body));

    await expect(send()).resolves.toStrictEqual({
      answer: "accepted",
      messageId: "msg_1",
    });
  });

  it("is believed when its explanation only looks like more fields", async () => {
    const message = String.raw`Step "send_welcome": {"statusCode":500,"name":"x"}, see C:\\`;

    answerWith(
      whole(
        "422 Unprocessable Entity",
        JSON.stringify({
          statusCode: 422,
          name: "missing_required_field",
          message,
          error: null,
        }),
      ),
    );

    await expect(send()).resolves.toStrictEqual({
      answer: "refused",
      code: "missing_required_field",
      message,
    });
  });

  it("has no type when a proxy only gives an error of its own", async () => {
    answerWith(whole("502 Bad Gateway", '{"error":"Bad gateway"}'));

    await expect(send()).resolves.toStrictEqual(malformed(502));
    expect(requests).toHaveLength(1);
  });

  it.each([
    [200, "200 OK", '{"id":"msg_1"'],
    [422, "422 Unprocessable Entity", '{"statusCode":422,"name":"not_f'],
    [500, "500 Internal Server Error", '{"statusCode":500,"name":"appl'],
  ])(
    "is missing when a %i breaks off, and unreadable when nothing shows that it did",
    async (status, line, part) => {
      const size = part.length.toString(16);

      const visibly = [
        http(line, ["Content-Length: 500"], part),
        http(line, ["Transfer-Encoding: chunked"], `${size}\r\n${part}\r\n`),
      ];

      for (const text of visibly) {
        answerWith(text);

        await expect(send()).resolves.toMatchObject({
          answer: "no_answer",
          code: "network_or_timeout",
        });
      }

      answerWith(http(line, ["Connection: close"], part));

      await expect(send()).resolves.toStrictEqual(malformed(status));
      expect(requests).toHaveLength(visibly.length + 1);
    },
  );

  it("is missing when it stalls after its status until the time is up", async () => {
    const clock = new AbortController();
    const { fetch } = globalThis;
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(clock.signal);

    vi.spyOn(globalThis, "fetch").mockImplementationOnce(async (...asked) => {
      const response = await fetch(...asked);
      setImmediate(() => clock.abort(new Error("timed out")));

      return response;
    });

    reply = (socket) => {
      socket.write(http("200 OK", ["Content-Length: 500"], '{"id":"msg_1"'));
    };

    await expect(send()).resolves.toStrictEqual({
      answer: "no_answer",
      code: "network_or_timeout",
      message: "timed out",
    });
    await vi.waitFor(() => expect(sockets[0]?.closed).toBe(true));
    expect(requests).toHaveLength(1);
  });

  it("is one answer to one request: a redirect is not followed", async () => {
    answerWith(
      whole("307 Temporary Redirect", "", [`Location: ${origin}/elsewhere`]),
    );

    await expect(send()).resolves.toStrictEqual(malformed(307));
    expect(requests).toHaveLength(1);
  });

  it("is missing when the connection closes before a status", async () => {
    reply = (socket) => {
      socket.end();
    };

    await expect(send()).resolves.toMatchObject({
      answer: "no_answer",
      code: "network_or_timeout",
    });
    expect(requests).toHaveLength(1);
  });

  it("is missing when the time is up before a status", async () => {
    const clock = new AbortController();
    vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(clock.signal);

    reply = () => {
      clock.abort(new Error("timed out"));
    };

    await expect(send()).resolves.toStrictEqual({
      answer: "no_answer",
      code: "network_or_timeout",
      message: "timed out",
    });
    expect(requests).toHaveLength(1);
  });
});
