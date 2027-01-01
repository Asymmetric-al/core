import { InngestTestEngine, mockCtx } from "@inngest/test";
import type { JsonObject } from "@asym/database/types";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { z } from "zod";

import { sealReceivingSecret } from "../../../../../packages/api/src/email/receiving/sealing";
import type { RouteReadyInboundEmailResult } from "../../../../../packages/api/src/workflows/adapters/inbound-email";
import { EMAIL_INBOUND_PROCESS_EVENT } from "../../../../../packages/api/src/workflows/events";
import { createInboundEmailProcessing } from "../../../../../packages/api/src/workflows/functions/inbound-email-processing";
import { strictReadFetch } from "../admin/organization-funds-fixture";

vi.hoisted(() => {
  vi.stubEnv("RESEND_API_KEY", "platform-fixture");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "worker-fixture");
  vi.stubEnv("RESEND_ENCRYPTION_KEY", "encryption-fixture");
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("VERCEL_TARGET_ENV", "");
});

const TENANT = "11111111-1111-4111-8111-111111111111";
const ROW = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const REQUEST = "55555555-5555-4555-8555-555555555555";
const EARLIER_REQUEST = "55555555-5555-4555-8555-555555555556";
const KEY_ID = "60000000-0000-4000-8000-000000000001";
const NEWER_KEY_ID = "60000000-0000-4000-8000-000000000002";
const MESSAGE = "4ef9a417-02e9-4d39-ad75-9611e0fcc33c";
const RECEIVING_KEY = "re_receiving_fixture";
const NEWER_KEY = "re_newer_fixture";
const ASKED_AT = "2026-12-30T09:00:00.123456+00:00";
const SERVER = "inbound.example.test";
const SIGNER = "results.example.test";
const ORIGINAL = "https://raw.example.test/m/1?signature=raw-fixture";
const DATABASE = "http://127.0.0.1:54321/rest/v1/";
const WRITER = "ana@person.example";
const LAST_TRY = 4;

const PLACE = { p_expected_tenant_id: TENANT, p_inbound_email_id: ROW };

const commandBody = z.record(z.string(), z.json());

const RECEIVED = `Received: from mail.person.example (mail.person.example [192.0.2.1]) by ${SERVER} with SMTP id abc123 for Help+a@in.example.org; Wed, 30 Dec 2026 09:00:00 +0000 (UTC)`;

const CHECKED = `Authentication-Results: ${SIGNER}; dkim=pass header.i=@person.example; dmarc=pass header.from=person.example;`;

const address = {
  fact: "receiving_address",
  mail_server: SERVER,
  written_as: SERVER,
  download_host: "raw.example.test",
};

const sender = { ...address, fact: "sender_domain", written_as: SIGNER };

const sealedKey = (id = KEY_ID, plain = RECEIVING_KEY) => {
  const { sealed, keyId } = sealReceivingSecret(plain, {
    id,
    tenantId: TENANT,
    environment: "local",
    purpose: "receiving_key",
  });

  return { id, sealed, key_id: keyId };
};

const ready = (key = sealedKey(), sources: JsonObject[] = [address, sender]) =>
  Response.json({ outcome: "ready", asked_at: ASKED_AT, key, sources });

const received = (changes: JsonObject = {}) =>
  Response.json({
    object: "email",
    id: MESSAGE,
    to: ["help+a@in.example.org"],
    from: `Ana <${WRITER}>`,
    created_at: "2026-12-30T09:00:00.000Z",
    subject: "A question",
    bcc: [],
    cc: [],
    reply_to: ["ana@home.example"],
    received_for: ["help+a@in.example.org"],
    html: "<p>Secret words</p>",
    text: "Secret words",
    headers: { "message-id": "<1@person.example>" },
    message_id: "<1@person.example>",
    raw: { download_url: ORIGINAL, expires_at: "2026-12-30T10:00:00.000Z" },
    attachments: [],
    ...changes,
  });

const files = (...ids: string[]) =>
  Response.json({
    object: "list",
    has_more: false,
    data: ids.map((id) => ({
      id,
      download_url: `https://cdn.example.test/${id}`,
    })),
  });

const refusal = (statusCode: number, name: string) =>
  Response.json(
    { statusCode, name, message: `No for ${WRITER}` },
    { status: statusCode },
  );

const original = (...lines: string[]) =>
  new Response(
    `${[RECEIVED, CHECKED, `From: Ana <${WRITER}>`, ...lines].join("\r\n")}\r\n\r\nSecret words`,
  );

const databaseSays = (code: string, message = "private detail") =>
  Response.json({ code, message }, { status: 400 });

const origin = (changes: JsonObject = {}) => ({
  ...PLACE,
  p_key_id: KEY_ID,
  p_origin: {
    mail_server: SERVER,
    address: "Help+a@in.example.org",
    address_reason: null,
    sender_domain: "person.example",
    sender_reason: null,
    ...changes,
  },
});

const NOT_READ = {
  mail_server: null,
  address: null,
  address_reason: "not_read",
  sender_domain: null,
  sender_reason: "not_read",
};

const body = (changes: JsonObject = {}) => ({
  ...PLACE,
  p_dispatch_request_id: REQUEST,
  p_reply_to: ["ana@home.example"],
  p_status: "human:available",
  p_attempts: 1,
  p_parsed_text: "Secret words",
  p_parsed_html: "<p>Secret words</p>",
  p_message_id_header: "<1@person.example>",
  p_in_reply_to_header: null,
  p_references_headers: [],
  p_error: null,
  ...changes,
});

const unread = (status: string, error: string, attempts = 1) =>
  body({
    p_reply_to: undefined,
    p_status: status,
    p_attempts: attempts,
    p_parsed_text: null,
    p_parsed_html: null,
    p_message_id_header: null,
    p_references_headers: null,
    p_error: error,
  });

type Answer = () => Response;

interface UsedKeys {
  mail: string[];
  files: string[];
}

const ROUTED: RouteReadyInboundEmailResult = {
  status: "routed",
  conversationId: "conversation",
  messageId: "message",
  reason: "routed",
};

const outcome =
  (name: string): Answer =>
  () =>
    Response.json({ outcome: name });

const inTurn = (...answers: Answer[]): Answer => {
  const left = answers.values();

  return () => {
    const { value: answer } = left.next();

    if (!answer) {
      throw new Error("Nobody expected one more question");
    }

    return answer();
  };
};

const statusOf = ({ p_status: status }: JsonObject) => z.string().parse(status);

const usualAnswers = (): Record<
  "key" | "mail" | "files" | "original",
  Answer
> => ({
  key: () => ready(),
  mail: () => received(),
  files: () => files(),
  original: () => original("Message-ID: <1@person.example>"),
});

describe("mail that came in at the organization's own address", () => {
  const route = vi.fn<() => Promise<RouteReadyInboundEmailResult>>();
  const logged = vi.fn<(...said: unknown[]) => void>();

  const tables = { tenant: "active", request: {}, row: {} };

  const answers = usualAnswers();

  const databaseAnswers = new Map<string, Answer>();

  const commands: [name: string, args: JsonObject][] = [];

  const usedKeys: UsedKeys = { mail: [], files: [] };

  const originalsAsked: Request[] = [];

  const rowNow = () => ({
    id: ROW,
    tenant_id: TENANT,
    received_via_connection: true,
    resend_email_id: MESSAGE,
    from_email: WRITER,
    subject: "A question",
    to_recipients: ["help+a@in.example.org"],
    cc_recipients: [],
    bcc_recipients: [],
    received_at: "2026-12-30T09:00:00.000Z",
    parsed_text: null,
    parsed_html: null,
    message_id_header: null,
    in_reply_to_header: null,
    references_headers: [],
    attachment_count: 0,
    body_retrieval_status: "pending",
    body_retrieval_attempts: 0,
    attachment_retrieval_status: "none",
    attachment_retrieval_attempts: 0,
    attachments_retrieved_at: null,
    conversation_id: null,
    support_message_id: null,
    initial_dispatch_request_id: REQUEST,
    ...tables.row,
  });

  const read = async (input: Request | URL | string, init?: RequestInit) =>
    await strictReadFetch({
      tenants: [{ id: TENANT, status: tables.tenant }],
      email_inbound_messages: [rowNow()],
      workflow_dispatch_requests: [
        {
          id: REQUEST,
          tenant_id: TENANT,
          idempotency_key: `inbound-email/${MESSAGE}`,
          product_area: "email",
          workflow_name: EMAIL_INBOUND_PROCESS_EVENT,
          subject_type: "email_inbound_message",
          subject_id: ROW,
          context: {},
          ...tables.request,
        },
      ],
    })(input, init);

  const keep = (changes: JsonObject) => {
    tables.row = { ...tables.row, ...changes };
  };

  const recorded = (name: string, args: JsonObject) => {
    if (name === "inbound_email_record_attachments") {
      const status = statusOf(args).replace("unless_retrying:", "");

      keep({
        attachment_retrieval_status: status,
        attachment_retrieval_attempts: args.p_attempts ?? 0,
        attachment_count: args.p_count ?? 0,
        attachments_retrieved_at: status === "failed" ? null : ASKED_AT,
      });

      return Response.json({ status, updated: true });
    }

    if (
      name === "inbound_email_record_dispatch_body" ||
      name === "inbound_email_record_dispatch_reply_body"
    ) {
      const status = statusOf(args).split(":").at(-1);

      keep({
        parsed_text: args.p_parsed_text ?? null,
        body_retrieval_attempts: args.p_attempts ?? 0,
        body_retrieval_status: status === "attempt_failed" ? "pending" : status,
      });

      return Response.json({ status, updated: true });
    }

    if (name === "mail_receiving_record_origin") {
      return Response.json({ outcome: "recorded" });
    }

    if (name === "mail_receiving_key_refused") {
      return Response.json(true);
    }

    throw new Error(`Unexpected command ${name}`);
  };

  const said = () =>
    commands.filter(([name]) => name !== "mail_receiving_read_key");

  const saidNames = () => said().map(([name]) => name);

  const saidOf = (wanted: string) =>
    commands.flatMap(([name, args]) => (name === wanted ? [args] : []));

  const execute = async (
    attempt = 0,
    context: JsonObject = {},
    platformKey: () => string | undefined = () => "platform-fixture",
  ) => {
    const { result, error } = await new InngestTestEngine({
      function: createInboundEmailProcessing({
        routeReadyInboundEmail: route,
        readSystemKey: platformKey,
      }),
      transformCtx: (ctx) => ({ ...mockCtx(ctx), attempt }),
    }).execute({
      events: [
        {
          name: EMAIL_INBOUND_PROCESS_EVENT,
          data: {
            schemaVersion: 1,
            workflowName: EMAIL_INBOUND_PROCESS_EVENT,
            tenantId: TENANT,
            subject: { type: "email_inbound_message", id: ROW },
            dispatchRequestId: REQUEST,
            context,
          },
        },
      ],
    });

    return {
      result,
      error: z.object({ message: z.string() }).safeParse(error).data?.message,
    };
  };

  beforeEach(() => {
    tables.tenant = "active";
    tables.request = {};
    tables.row = {};
    Object.assign(answers, usualAnswers());
    databaseAnswers.clear();
    commands.length = 0;
    usedKeys.mail = [];
    usedKeys.files = [];
    originalsAsked.length = 0;
    route.mockReset().mockResolvedValue(ROUTED);
    logged.mockReset();

    for (const level of ["error", "warn", "info", "log"] as const) {
      vi.spyOn(console, level).mockImplementation(logged);
    }

    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const key = request.headers.get("authorization") ?? "";

      if (url.origin === "https://api.resend.com") {
        const asked = url.pathname.endsWith("/attachments") ? "files" : "mail";
        usedKeys[asked].push(key);

        return answers[asked]();
      }

      if (url.origin === "https://raw.example.test") {
        originalsAsked.push(request);

        return answers.original();
      }

      if (
        !request.url.startsWith(DATABASE) ||
        key !== "Bearer worker-fixture"
      ) {
        throw new Error(`Unexpected request to ${url.origin}`);
      }

      const name = /\/rpc\/(\w+)$/u.exec(url.pathname)?.[1];

      if (name === undefined) {
        return await read(input, init);
      }

      const args = commandBody.parse(await request.json());
      const answer = databaseAnswers.get(name);

      if (name === "inbound_email_dispatch_state") {
        z.strictObject({
          p_expected_tenant_id: z.literal(TENANT),
          p_inbound_email_id: z.literal(ROW),
          p_dispatch_request_id: z.literal(REQUEST),
        }).parse(args);

        return Response.json({
          outcome: rowNow().initial_dispatch_request_id
            ? "current"
            : "superseded",
        });
      }

      commands.push([name, args]);

      if (name === "mail_receiving_read_key") {
        return answers.key();
      }

      return answer ? answer() : recorded(name, args);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  describe("when the receiving key may read it", () => {
    it("is read with that key only, and its files and its origin are recorded before its words", async () => {
      answers.files = () => files("a_1", "a_2");

      await expect(execute()).resolves.toEqual({
        error: undefined,
        result: {
          alreadyRouted: false,
          body: { status: "available", attempts: 1 },
          attachments: { status: "already_available", count: 2 },
          routing: ROUTED,
        },
      });

      expect(saidOf("mail_receiving_read_key")).toEqual([
        { ...PLACE, p_environment: "local" },
      ]);
      expect(usedKeys).toEqual({
        mail: [`Bearer ${RECEIVING_KEY}`],
        files: [`Bearer ${RECEIVING_KEY}`],
      });
      expect(said()).toEqual([
        [
          "inbound_email_record_attachments",
          {
            ...PLACE,
            p_status: "unless_retrying:available",
            p_attempts: 1,
            p_count: 2,
            p_error: null,
          },
        ],
        ["mail_receiving_record_origin", origin()],
        ["inbound_email_record_dispatch_reply_body", body()],
      ]);
    });

    it("sends no key to the place where the original lies", async () => {
      await execute();

      expect(
        originalsAsked.map(({ url, headers }) => [
          url,
          headers.get("authorization"),
        ]),
      ).toEqual([[ORIGINAL, null]]);
    });

    it("leaves key, words and addresses out of its results, its errors and the log", async () => {
      vi.stubEnv("NODE_ENV", "production");
      const good = await execute();
      answers.mail = () => refusal(500, "internal_error");
      keep({ body_retrieval_status: "pending" });
      const bad = await execute();
      const shown = JSON.stringify([good, bad, logged.mock.calls]);

      expect(bad.error).toBe(
        "inbound_body_retrieval_failed: inbound_body_provider_error",
      );

      for (const secret of [
        RECEIVING_KEY,
        WRITER,
        "Secret words",
        "raw-fixture",
        "Help+a",
      ]) {
        expect(shown).not.toContain(secret);
      }
    });

    it.each([
      ["no mail server", []],
      ["one only for the sender's domain", [sender]],
    ])(
      "does not ask for the original while the release trusts %s",
      async (_name, sources) => {
        answers.key = () => ready(sealedKey(), sources);

        await expect(execute()).resolves.toMatchObject({
          result: { body: { status: "available" } },
        });
        expect(originalsAsked).toEqual([]);
        expect(saidNames()).not.toContain("mail_receiving_record_origin");
        expect(saidOf("inbound_email_record_dispatch_reply_body")).toEqual([
          body(),
        ]);
      },
    );

    it("says that nobody proved the sender while only the address is trusted", async () => {
      answers.key = () => ready(sealedKey(), [address]);
      await execute();

      expect(saidOf("mail_receiving_record_origin")).toEqual([
        origin({ sender_domain: null, sender_reason: "source_unqualified" }),
      ]);
    });

    it.each<[string, string[], JsonObject]>([
      [
        "one of each",
        [
          "Message-ID: <2@person.example>",
          "In-Reply-To: <1@one.example>",
          "References: <0@one.example>\r\n <1@one.example>",
        ],
        {
          p_message_id_header: "<2@person.example>",
          p_in_reply_to_header: "<1@one.example>",
          p_references_headers: ["<0@one.example>", "<1@one.example>"],
        },
      ],
      [
        "the same one twice",
        ["Message-ID: <2@person.example>", "MESSAGE-ID: <2@person.example>"],
        { p_message_id_header: "<2@person.example>" },
      ],
      [
        "two that differ",
        [
          "Message-ID: <2@person.example>",
          "Message-ID: <3@person.example>",
          "In-Reply-To: <1@one.example>",
          "In-Reply-To: <2@one.example>",
          "References: <0@one.example> <1@one.example>",
          "References: <3@one.example>",
        ],
        {
          p_references_headers: [
            "<0@one.example>",
            "<1@one.example>",
            "<3@one.example>",
            "<2@one.example>",
          ],
        },
      ],
      [
        "only the one it answers",
        ["In-Reply-To: <1@one.example>"],
        { p_in_reply_to_header: "<1@one.example>" },
      ],
      ["none", [], {}],
      [
        "ones that no mail server may write",
        [
          `Message-ID: <${"é".repeat(499)}>`,
          `In-Reply-To: <${"a".repeat(997)}>`,
          `References: <1@one.example> <${"a".repeat(997)}>`,
        ],
        { p_references_headers: ["<1@one.example>"] },
      ],
    ])(
      "takes the ids of the thread from the original: %s",
      async (_name, lines, expected) => {
        answers.original = () => original(...lines);
        await execute();

        expect(saidOf("inbound_email_record_dispatch_reply_body")).toEqual([
          body({ p_message_id_header: null, ...expected }),
        ]);
      },
    );

    it.each<[string, JsonObject, string | null]>([
      [
        "of its own field",
        { headers: { subject: "A question" } },
        "<1@person.example>",
      ],
      [
        "of the header, when its own field is missing",
        {
          headers: { "Message-ID": "<2@person.example>" },
          message_id: undefined,
        },
        "<2@person.example>",
      ],
      [
        "of neither, when they differ",
        { headers: { "Message-ID": "<2@person.example>" } },
        null,
      ],
    ])(
      "takes the message id from Resend while there is no original: that %s",
      async (_name, changes, expected) => {
        answers.key = () => ready(sealedKey(), []);
        answers.mail = () => received(changes);
        await execute();

        expect(saidOf("inbound_email_record_dispatch_reply_body")).toEqual([
          body({ p_message_id_header: expected }),
        ]);
      },
    );

    it("judges by the original whether a person wrote it", async () => {
      answers.mail = () => received({ headers: { "auto-submitted": "no" } });
      answers.original = () => original("Auto-Submitted: auto-replied");
      await execute();

      expect(saidOf("inbound_email_record_dispatch_reply_body")).toMatchObject([
        { p_status: "automatic:available" },
      ]);
    });

    it.each<[string, JsonObject, string[]]>([
      [
        "only files",
        { text: null, html: null, attachments: [{ id: "a_1" }] },
        ["a_1"],
      ],
      ["only a subject", { text: " \n", html: "" }, []],
    ])("keeps a message with %s", async (_name, changes, ids) => {
      answers.mail = () => received(changes);
      answers.files = () => files(...ids);

      await expect(execute()).resolves.toMatchObject({
        result: {
          body: { status: "available" },
          attachments: { count: ids.length },
        },
      });
      expect(saidOf("inbound_email_record_dispatch_reply_body")).toEqual([
        body({ p_parsed_text: "", p_parsed_html: null }),
      ]);
      expect(route).toHaveBeenCalledOnce();
    });

    describe("and names more files than Resend lists", () => {
      beforeEach(() => {
        answers.mail = () =>
          received({ attachments: [{ id: "a_1" }, { id: "a_2" }] });
      });

      it("keeps the words, and asks for the files once more", async () => {
        answers.files = inTurn(
          () => files("a_1"),
          () => files("a_1", "a_2"),
        );

        await expect(execute()).resolves.toMatchObject({
          result: {
            body: { status: "available" },
            attachments: { status: "available", count: 2 },
          },
        });
        expect(saidOf("inbound_email_record_attachments")).toMatchObject([
          {
            p_status: "unless_retrying:failed",
            p_error: "inbound_receiving_answer_incomplete",
          },
          { p_status: "unless_retrying:available", p_attempts: 2, p_count: 2 },
        ]);
      });

      it("never says that there are none", async () => {
        answers.files = () => files();

        await expect(execute()).resolves.toMatchObject({
          error: undefined,
          result: { attachments: { status: "failed" }, routing: ROUTED },
        });
        expect(saidOf("inbound_email_record_attachments")).toMatchObject([
          { p_status: "unless_retrying:failed" },
          {
            p_status: "unless_retrying:failed",
            p_error: "inbound_receiving_answer_incomplete",
          },
        ]);
      });
    });

    it("keeps the words when the files could not be counted, and tries those once more", async () => {
      answers.files = inTurn(
        () => Response.json({}),
        () => files("a_1"),
      );

      await expect(execute()).resolves.toMatchObject({
        result: {
          body: { status: "available" },
          attachments: { status: "available", count: 1 },
        },
      });
      expect(saidOf("inbound_email_record_attachments")).toMatchObject([
        {
          p_status: "unless_retrying:failed",
          p_error: "inbound_receiving_answer_incomplete",
        },
        { p_status: "unless_retrying:available", p_attempts: 2, p_count: 1 },
      ]);
      expect(usedKeys.files).toEqual([
        `Bearer ${RECEIVING_KEY}`,
        `Bearer ${RECEIVING_KEY}`,
      ]);
    });

    it("asks for no key once the words are there", async () => {
      keep({
        body_retrieval_status: "available",
        parsed_text: "Secret words",
        attachment_retrieval_status: "none",
        attachments_retrieved_at: ASKED_AT,
      });

      await expect(execute()).resolves.toMatchObject({
        result: { body: { status: "already_available" } },
      });
      expect(commands).toEqual([]);
    });

    it("writes nothing more once Support has handed the message over sealed", async () => {
      databaseAnswers.set("mail_receiving_record_origin", outcome("withdrawn"));

      await expect(execute()).resolves.toEqual({
        error: undefined,
        result: { ended: "withdrawn" },
      });
      expect(saidNames()).toEqual([
        "inbound_email_record_attachments",
        "mail_receiving_record_origin",
      ]);
      expect(route).not.toHaveBeenCalled();
    });

    it.each([
      ["refuses to", () => databaseSays("40001")],
      ["says something unknown about it", () => Response.json({})],
    ])(
      "fails the step when the database %s record the origin, and keeps no words without it",
      async (_name, answer) => {
        databaseAnswers.set("mail_receiving_record_origin", answer);

        await expect(execute()).resolves.toMatchObject({
          error:
            "inbound_body_retrieval_failed: inbound_receiving_origin_unrecorded",
        });
        expect(saidOf("inbound_email_record_dispatch_body")).toEqual([
          unread("attempt_failed", "inbound_receiving_origin_unrecorded"),
        ]);
      },
    );
  });

  describe("when the original cannot be read", () => {
    it("tries the message again before it keeps anything of it", async () => {
      answers.original = () => new Response("", { status: 503 });

      await expect(execute()).resolves.toMatchObject({
        error:
          "inbound_body_retrieval_failed: inbound_receiving_original_unread",
      });
      expect(saidNames()).toEqual([
        "inbound_email_record_attachments",
        "inbound_email_record_dispatch_body",
      ]);
      expect(saidOf("inbound_email_record_dispatch_body")).toEqual([
        unread("attempt_failed", "inbound_receiving_original_unread"),
      ]);
      expect(route).not.toHaveBeenCalled();
    });

    it("keeps the words at the last try, and leaves the origin to the regular job", async () => {
      answers.original = () => new Response("", { status: 503 });

      await expect(execute(LAST_TRY)).resolves.toMatchObject({
        result: { body: { status: "available" } },
      });
      expect(saidOf("mail_receiving_record_origin")).toEqual([
        origin(NOT_READ),
      ]);
      expect(saidOf("inbound_email_record_dispatch_reply_body")).toEqual([
        body(),
      ]);
    });

    it.each<[string, JsonObject]>([
      ["Resend names no original", { raw: null }],
      [
        "it lies at a place the release has not tested",
        {
          raw: {
            download_url: "https://elsewhere.example.test/m/1?signature=x",
            expires_at: "2026-12-30T10:00:00.000Z",
          },
        },
      ],
    ])("keeps the words at once when %s", async (_name, changes) => {
      answers.mail = () => received(changes);

      await expect(execute()).resolves.toMatchObject({
        result: { body: { status: "available" } },
      });
      expect(originalsAsked).toEqual([]);
      expect(saidOf("mail_receiving_record_origin")).toEqual([
        origin(NOT_READ),
      ]);
      expect(saidOf("inbound_email_record_dispatch_reply_body")).toEqual([
        body(),
      ]);
    });

    it("tells operations of a place it has not tested, without the way in", async () => {
      answers.mail = () =>
        received({
          raw: {
            download_url: "https://elsewhere.example.test/m/1?signature=x",
            expires_at: "2026-12-30T10:00:00.000Z",
          },
        });
      await execute();

      expect(logged.mock.calls).toEqual([
        [
          "The original of a received message lies where the release has not tested it",
          { origin: "https://elsewhere.example.test" },
        ],
      ]);
    });

    it("says for good that there is none when its head is too long", async () => {
      answers.original = () => original(`X-Long: ${"a".repeat(300_000)}`);
      await execute();

      expect(saidOf("mail_receiving_record_origin")).toEqual([
        origin({
          ...NOT_READ,
          address_reason: "no_original",
          sender_reason: "no_original",
        }),
      ]);
      expect(saidOf("inbound_email_record_dispatch_reply_body")).toEqual([
        body(),
      ]);
    });
  });

  describe("when no key may read it", () => {
    it.each([
      {
        ended: "waiting",
        status: "attempt_failed",
        code: "inbound_receiving_waiting",
      },
      { ended: "gone", status: "failed", code: "inbound_receiving_key_gone" },
    ])(
      "records that and ends quietly: $ended",
      async ({ ended, status, code }) => {
        keep({ body_retrieval_attempts: 2 });
        answers.key = outcome(ended);

        await expect(execute()).resolves.toEqual({
          error: undefined,
          result: { ended },
        });
        expect(said()).toEqual([
          ["inbound_email_record_dispatch_body", unread(status, code, 3)],
        ]);
        expect(usedKeys.mail).toEqual([]);
        expect(route).not.toHaveBeenCalled();
      },
    );

    it("tries again when it could not record that the message waits", async () => {
      answers.key = outcome("waiting");
      databaseAnswers.set("inbound_email_record_dispatch_body", () =>
        databaseSays("57014"),
      );

      await expect(execute()).resolves.toMatchObject({
        error: "inbound_body_persist_failed",
      });
    });

    it("leaves a message alone that was handed over sealed", async () => {
      answers.key = outcome("withdrawn");

      await expect(execute()).resolves.toEqual({
        error: undefined,
        result: { ended: "withdrawn" },
      });
      expect(said()).toEqual([]);
      expect(usedKeys.mail).toEqual([]);
    });

    it("ends the files a person asked for again, so that they can ask once more", async () => {
      tables.request = {
        idempotency_key: `inbound-email-retry/${ROW}/attachments/attempt-1`,
        context: { retryKind: "attachments" },
      };
      keep({
        attachment_retrieval_status: "retrying",
        attachment_retrieval_attempts: 1,
      });
      answers.key = outcome("waiting");

      await expect(
        execute(0, { retryKind: "attachments" }),
      ).resolves.toMatchObject({ result: { ended: "waiting" } });
      expect(saidOf("inbound_email_record_attachments")).toMatchObject([
        {
          p_status: "failed",
          p_attempts: 2,
          p_error: "inbound_attachments_retry_failed",
        },
      ]);
    });

    it.each([
      ["cannot be opened", () => ready({ ...sealedKey(), sealed: "damaged" })],
      [
        "was sealed for something else",
        () => ready({ ...sealedKey(), id: NEWER_KEY_ID }),
      ],
      [
        "was sealed with a key this server no longer has",
        () => ready({ ...sealedKey(), key_id: "gone" }),
      ],
    ])("fails where people see it when the key %s", async (_name, answer) => {
      answers.key = answer;

      await expect(execute()).resolves.toMatchObject({
        error: "inbound_body_retrieval_failed: inbound_receiving_key_unopened",
      });
      expect(saidOf("inbound_email_record_dispatch_body")).toEqual([
        unread("attempt_failed", "inbound_receiving_key_unopened"),
      ]);
      expect(usedKeys.mail).toEqual([]);
    });

    it.each([
      ["refuses to answer", () => databaseSays("57014")],
      ["says something unknown", () => Response.json({ outcome: "maybe" })],
    ])("tries again when the database %s", async (_name, answer) => {
      answers.key = answer;

      await expect(execute()).resolves.toMatchObject({
        error: "inbound_body_retrieval_failed: inbound_receiving_key_unread",
      });
      expect(usedKeys.mail).toEqual([]);
    });

    it("reads nothing for an organization that was suspended meanwhile", async () => {
      answers.key = () => {
        tables.tenant = "suspended";

        return ready();
      };

      databaseAnswers.set("inbound_email_release_dispatch", () =>
        Response.json({ released: true }),
      );

      await expect(execute()).resolves.toMatchObject({
        result: { held: true },
      });
      expect(saidNames()).toEqual(["inbound_email_release_dispatch"]);
      expect(usedKeys.mail).toEqual([]);
    });
  });

  describe("when the organization is suspended", () => {
    beforeEach(() => {
      databaseAnswers.set("inbound_email_release_dispatch", () =>
        Response.json({ released: true }),
      );
    });

    it.each([
      ["at the first try", {}],
      [
        "at a later one, when the files are counted already",
        {
          attachment_retrieval_status: "none",
          attachments_retrieved_at: ASKED_AT,
        },
      ],
    ])(
      "keeps nothing of a message that was just being read %s",
      async (_name, row) => {
        keep(row);
        answers.mail = () => {
          tables.tenant = "suspended";

          return received();
        };

        await expect(execute()).resolves.toMatchObject({
          result: { held: true },
        });
        expect(saidNames()).toEqual(["inbound_email_release_dispatch"]);
        expect(usedKeys.files).toEqual([]);
        expect(originalsAsked).toEqual([]);
      },
    );

    it.each([
      ["its own path", true],
      ["today's path", false],
    ])(
      "hands a message of %s back that a person had asked for again",
      async (_name, isOwn) => {
        tables.tenant = "suspended";
        tables.request = {
          idempotency_key: `inbound-email-retry/${ROW}/body/attempt-1`,
          context: { retryKind: "body" },
        };
        keep({
          received_via_connection: isOwn,
          initial_dispatch_request_id: EARLIER_REQUEST,
        });

        await expect(execute(0, { retryKind: "body" })).resolves.toMatchObject({
          result: { held: true },
        });
        expect(said()).toEqual([
          [
            "inbound_email_release_dispatch",
            { ...PLACE, p_dispatch_request_id: REQUEST },
          ],
        ]);
      },
    );

    it("has nothing to hand back when that has happened already", async () => {
      tables.tenant = "suspended";
      tables.request = {
        idempotency_key: `inbound-email-retry/${ROW}/body/attempt-1`,
        context: { retryKind: "body" },
      };
      keep({ initial_dispatch_request_id: null });

      await expect(execute(0, { retryKind: "body" })).resolves.toMatchObject({
        result: { superseded: true },
      });
      expect(said()).toEqual([]);
    });
  });

  describe("when Resend refuses the key", () => {
    const refused = (noted: string, id = KEY_ID) => [
      "mail_receiving_key_refused",
      {
        p_expected_tenant_id: TENANT,
        p_key_id: id,
        p_environment: "local",
        p_outcome: noted,
        p_asked_at: ASKED_AT,
      },
    ];

    it.each([
      { name: "invalid_api_key", status: 403, noted: "key_refused" },
      { name: "restricted_api_key", status: 401, noted: "key_sends_only" },
    ])(
      "notes it with the time the key was handed out, and waits: $name",
      async ({ name, status, noted }) => {
        answers.mail = () => refusal(status, name);
        answers.key = inTurn(() => ready(), outcome("waiting"));

        await expect(execute()).resolves.toMatchObject({
          result: { ended: "waiting" },
        });
        expect(said()).toEqual([
          refused(noted),
          [
            "inbound_email_record_dispatch_body",
            unread("attempt_failed", "inbound_receiving_waiting"),
          ],
        ]);
        expect(usedKeys.mail).toHaveLength(1);
      },
    );

    it("goes on with another key that may read the message", async () => {
      answers.key = inTurn(
        () => ready(),
        () => ready(sealedKey(NEWER_KEY_ID, NEWER_KEY)),
      );
      answers.mail = inTurn(
        () => refusal(403, "invalid_api_key"),
        () => received(),
      );

      await expect(execute()).resolves.toMatchObject({
        result: { body: { status: "available" } },
      });
      expect(usedKeys.mail).toEqual([
        `Bearer ${RECEIVING_KEY}`,
        `Bearer ${NEWER_KEY}`,
      ]);
      expect(saidOf("mail_receiving_record_origin")).toMatchObject([
        { p_key_id: NEWER_KEY_ID },
      ]);
    });

    it("does not go round and round with a key that still counts", async () => {
      answers.mail = () => refusal(403, "invalid_api_key");

      await expect(execute()).resolves.toMatchObject({
        error: "inbound_body_retrieval_failed: inbound_body_provider_error",
      });
      expect(usedKeys.mail).toHaveLength(2);
      expect(saidNames()).toEqual([
        "mail_receiving_key_refused",
        "inbound_email_record_dispatch_body",
      ]);
    });

    it("tries again when the refusal could not be noted", async () => {
      answers.mail = () => refusal(403, "invalid_api_key");
      databaseAnswers.set("mail_receiving_key_refused", () =>
        databaseSays("57014"),
      );

      await expect(execute()).resolves.toMatchObject({
        error: "inbound_body_retrieval_failed: inbound_receiving_key_unread",
      });
    });
  });

  describe("when Resend gives no usable answer", () => {
    it.each([
      [
        "has no such message",
        () => refusal(404, "not_found"),
        "inbound_receiving_message_missing",
      ],
      [
        "says nothing about it",
        () => Response.json({}),
        "inbound_receiving_answer_incomplete",
      ],
      [
        "answers about another message",
        () => received({ id: "other" }),
        "inbound_receiving_answer_incomplete",
      ],
      [
        "is busy",
        () => refusal(429, "rate_limit_exceeded"),
        "inbound_body_provider_error",
      ],
    ])("fails the step, to try again: it %s", async (_name, answer, code) => {
      answers.mail = answer;

      await expect(execute()).resolves.toMatchObject({
        error: `inbound_body_retrieval_failed: ${code}`,
      });
      expect(said()).toEqual([
        ["inbound_email_record_dispatch_body", unread("attempt_failed", code)],
      ]);
    });

    it("does not read a message again that is too long", async () => {
      answers.mail = () => received({ text: "a".repeat(2_097_153) });

      await expect(execute()).resolves.toEqual({
        error: undefined,
        result: { ended: "too_large" },
      });
      expect(said()).toEqual([
        [
          "inbound_email_record_dispatch_body",
          unread("failed", "inbound_receiving_message_too_large"),
        ],
      ]);
      expect(route).not.toHaveBeenCalled();
    });
  });

  describe("the files a person asks for again", () => {
    beforeEach(() => {
      tables.request = {
        idempotency_key: `inbound-email-retry/${ROW}/attachments/attempt-1`,
        context: { retryKind: "attachments" },
      };
      keep({
        body_retrieval_status: "available",
        parsed_text: "Secret words",
        attachment_retrieval_status: "retrying",
        attachment_retrieval_attempts: 1,
      });
    });

    const again = async () => await execute(0, { retryKind: "attachments" });

    it("are counted with the receiving key", async () => {
      answers.files = () => files("a_1");

      await expect(again()).resolves.toMatchObject({
        result: { attachments: { status: "available", count: 1 } },
      });
      expect(usedKeys.files).toEqual([`Bearer ${RECEIVING_KEY}`]);
      expect(saidOf("inbound_email_record_attachments")).toMatchObject([
        { p_status: "available", p_attempts: 2, p_count: 1 },
      ]);
    });

    it.each([
      ["waiting", "inbound_receiving_waiting"],
      ["gone", "inbound_receiving_key_gone"],
      ["withdrawn", "inbound_receiving_withdrawn"],
    ])(
      "are not counted while no key may read them, and the reason is kept: %s",
      async (state, code) => {
        answers.key = outcome(state);

        await expect(again()).resolves.toMatchObject({
          result: { attachments: { status: "failed" } },
        });
        expect(saidOf("inbound_email_record_attachments")).toMatchObject([
          { p_status: "failed", p_error: code },
        ]);
        expect(usedKeys.files).toEqual([]);
      },
    );

    it.each([
      ["the key cannot be opened", () => ready({ ...sealedKey(), sealed: "" })],
      ["the database is away", () => databaseSays("57014")],
    ])("never hold up the message itself when %s", async (_name, answer) => {
      answers.key = answer;

      await expect(again()).resolves.toMatchObject({
        error: undefined,
        result: {
          attachments: { status: "failed" },
          routing: { status: "routed" },
        },
      });
    });

    it("are looked up again, not guessed, when an answer breaks off", async () => {
      answers.files = () =>
        Response.json({ object: "list", has_more: true, data: [] });

      await expect(again()).resolves.toMatchObject({
        result: { attachments: { status: "failed" } },
      });
    });
  });

  describe("a message of today's path", () => {
    it.each([
      ["came in there", outcome("older_path")],
      [
        "was stored before this part of the database existed",
        () => databaseSays("PGRST202"),
      ],
    ])("is read as before when it %s", async (_name, answer) => {
      answers.key = answer;
      databaseAnswers.set("mail_read_tenant_sender", () => Response.json([]));

      await expect(execute()).resolves.toMatchObject({
        error:
          "inbound_body_retrieval_failed: inbound_email_connection_unavailable",
      });
      expect(saidNames()).toEqual([
        "mail_read_tenant_sender",
        "inbound_email_record_dispatch_body",
      ]);
      expect(usedKeys.mail).toEqual([]);
    });

    it("never asks for a receiving key when it came in at the platform's address", async () => {
      keep({ received_via_connection: false });

      await expect(execute()).resolves.toMatchObject({
        result: { body: { status: "available" } },
      });
      expect(saidOf("mail_receiving_read_key")).toEqual([]);
      expect(usedKeys).toEqual({
        mail: ["Bearer platform-fixture"],
        files: ["Bearer platform-fixture"],
      });
      expect(originalsAsked).toEqual([]);
    });
  });
});
