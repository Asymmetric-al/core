import type { JsonObject } from "@asym/database/types";
import { serverEnv } from "@asym/env";
import { InngestTestEngine } from "@inngest/test";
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
import { createDispatchRecoveryScan } from "../../../../../packages/api/src/workflows/functions/dispatch-recovery-scan";
import {
  recoverReceivedMail,
  reportReceivedMailFailure,
} from "../../../../../packages/api/src/workflows/received-mail-recovery";
import type { ReceivedMailRecoveryPorts } from "../../../../../packages/api/src/workflows/received-mail-recovery";
import {
  createFakeSupabaseClient,
  parsePostgrestJsonBody,
  postgrestRequestUrl,
} from "../../../../../packages/api/tests/fixtures/fake-supabase-client";
import { strictReadFetch } from "../admin/organization-funds-fixture";

vi.hoisted(() => {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("RESEND_ENCRYPTION_KEY", "encryption-fixture");
  vi.stubEnv("VERCEL_ENV", "");
  vi.stubEnv("VERCEL_TARGET_ENV", "");
});

const TENANT = "11111111-1111-4111-8111-111111111111";
const OTHER_TENANT = "22222222-2222-4222-8222-222222222222";
const KEY_ID = "60000000-0000-4000-8000-000000000001";
const OTHER_KEY_ID = "60000000-0000-4000-8000-000000000002";
const KEY = "re_first_fixture";
const OTHER_KEY = "re_second_fixture";
const ASKED_AT = "2026-12-30T09:00:00.123456+00:00";
const CHANGED_AT = "2026-12-30T08:59:00.654321+00:00";
const NOW = Date.parse("2026-12-30T09:00:00.000Z");
const WRITER = "ana@person.example";
const SERVER = "inbound.example.test";
const ORIGINAL = "https://raw.example.test/m/1?signature=raw-fixture";
const SECOND = 1000;

const commandBody = z.record(z.string(), z.json());

const sealedKey = (tenantId = TENANT, id = KEY_ID, plain = KEY) => {
  const { sealed, keyId } = sealReceivingSecret(plain, {
    id,
    tenantId,
    environment: "local",
    purpose: "receiving_key",
  });

  return { id, sealed, key_id: keyId };
};

const rowId = (at: number) =>
  `bbbbbbbb-bbbb-4bbb-8bbb-${String(at).padStart(12, "0")}`;

const messageRow = (at: number, tenantId = TENANT) => ({
  tenant_id: tenantId,
  id: rowId(at),
  resend_email_id: `mail_${at}`,
});

const lookup = (changes: JsonObject = {}) => ({
  tenant_id: TENANT,
  generation: 1,
  since: "2026-12-29T08:00:00.000001+00:00",
  after_message: null,
  changed_at: CHANGED_AT,
  key: sealedKey(),
  ...changes,
});

const otherLookup = () =>
  lookup({
    tenant_id: OTHER_TENANT,
    key: sealedKey(OTHER_TENANT, OTHER_KEY_ID, OTHER_KEY),
  });

const mail = (id: string, changes: JsonObject = {}): JsonObject => ({
  id,
  to: ["help@in.example.org"],
  from: WRITER,
  created_at: "2026-12-30 08:30:00.951732+00",
  subject: "A question",
  bcc: [],
  cc: ["bo@person.example"],
  reply_to: [],
  message_id: `<${id}@person.example>`,
  attachments: [],
  ...changes,
});

const fullMail = (id = "mail_1", changes: JsonObject = {}) =>
  Response.json({
    ...mail(id),
    object: "email",
    received_for: [],
    html: null,
    text: "Words",
    headers: {},
    raw: { download_url: ORIGINAL, expires_at: ASKED_AT },
    ...changes,
  });

const older = (id: string) =>
  mail(id, { created_at: "2026-12-29 07:59:59.999+00" });

const page = (mails: JsonObject[], hasMore = false) =>
  Response.json({ object: "list", has_more: hasMore, data: mails });

const refusal = (statusCode: number, name: string) =>
  Response.json(
    { statusCode, name, message: `No for ${WRITER}` },
    { status: statusCode },
  );

const databaseSays = (code: string) =>
  Response.json({ code, message: `No for ${WRITER}` }, { status: 400 });

const stored = (changes: JsonObject = {}) => ({
  outcome: "stored",
  id: rowId(1),
  created: true,
  again: false,
  ...changes,
});

const readyKey = (tenantId: unknown) => ({
  outcome: "ready",
  asked_at: ASKED_AT,
  key:
    tenantId === TENANT
      ? sealedKey()
      : sealedKey(OTHER_TENANT, OTHER_KEY_ID, OTHER_KEY),
  sources: [
    {
      fact: "receiving_address",
      mail_server: SERVER,
      written_as: SERVER,
      download_host: "raw.example.test",
    },
  ],
});

const NOTHING_LEFT = {
  resumed: 0,
  found: 0,
  originals: 0,
  lookups: 0,
  failed: 0,
  complete: true,
};

type Answer = (args: JsonObject) => Response;

type Provider = (path: string, key: string) => Response;

interface Providers {
  resend: Provider;
  original: () => Response;
}

const usualProviders = (): Providers => ({
  resend: () => page([]),
  original: () =>
    new Response(
      `Received: from mail.person.example ([192.0.2.1]) by ${SERVER} with SMTP id abc for Help@in.example.org; Wed, 30 Dec 2026 08:30:00 +0000 (UTC)\r\nFrom: ${WRITER}\r\n\r\nWords`,
    ),
});

const inTurn = (...answers: (() => Response)[]): Provider => {
  const left = answers.values();

  return () => {
    const { value: answer } = left.next();

    if (!answer) {
      throw new Error("Nobody expected one more question");
    }

    return answer();
  };
};

describe("the regular job for received mail", () => {
  const handOver = vi.fn<Required<ReceivedMailRecoveryPorts>["handOver"]>();
  const wait = vi.fn<Required<ReceivedMailRecoveryPorts>["wait"]>();

  const answers = usualProviders();
  const asked: [path: string, key: string][] = [];
  const logged = vi.fn<(...said: unknown[]) => void>();
  const databaseAnswers = new Map<string, Answer>();
  const commands: [name: string, args: JsonObject][] = [];

  const world = {
    now: NOW,
    originals: 0,
    status: new Map<string, string>(),
  };

  const clock = () => world.now;

  const due: Record<"read_again" | "originals" | "lookups", JsonObject[]> = {
    read_again: [],
    originals: [],
    lookups: [],
  };

  const usualAnswers = new Map<string, Answer>([
    [
      "mail_receiving_due",
      () => Response.json({ asked_at: ASKED_AT, ended: 0, ...due }),
    ],
    ["mail_receiving_store", () => Response.json(stored())],
    [
      "mail_receiving_note_lookup",
      () =>
        Response.json({
          outcome: "noted",
          changed_at: `noted ${saidOf("mail_receiving_note_lookup").length}`,
        }),
    ],
    ["mail_receiving_key_refused", () => Response.json(true)],
    [
      "mail_receiving_read_key",
      ({ p_expected_tenant_id: tenant }) => Response.json(readyKey(tenant)),
    ],
    [
      "mail_receiving_record_origin",
      () => Response.json({ outcome: "recorded" }),
    ],
  ]);

  const saidOf = (wanted: string) =>
    commands.flatMap(([name, args]) => (name === wanted ? [args] : []));

  const notes = () =>
    saidOf("mail_receiving_note_lookup").map(
      ({
        p_changed_at: changedAt,
        p_next_message: next,
        p_finished: finished,
      }) => ({ changedAt, next, finished }),
    );

  const storedMails = () =>
    saidOf("mail_receiving_store").map(
      ({ p_message: message }) =>
        z.object({ resend_email_id: z.string() }).parse(message)
          .resend_email_id,
    );

  const client = createFakeSupabaseClient(async (input, init) => {
    const name = /\/rpc\/(\w+)$/u.exec(
      postgrestRequestUrl(input).pathname,
    )?.[1];

    if (name === undefined) {
      return await strictReadFetch({
        tenants: [...world.status].map(([id, status]) => ({ id, status })),
        email_inbound_messages: due.originals.map((row) => ({
          ...row,
          received_via_connection: true,
          from_email: WRITER,
          subject: "A question",
          to_recipients: [],
          cc_recipients: [],
          bcc_recipients: [],
          received_at: null,
          parsed_text: "Words",
          parsed_html: null,
          message_id_header: null,
          in_reply_to_header: null,
          references_headers: [],
          attachment_count: 0,
          body_retrieval_status: "available",
          body_retrieval_attempts: 1,
          attachment_retrieval_status: "none",
          attachment_retrieval_attempts: 1,
          attachments_retrieved_at: null,
          conversation_id: null,
          support_message_id: null,
        })),
      })(input, init);
    }

    const args = await parsePostgrestJsonBody(init, commandBody);
    const answer = databaseAnswers.get(name) ?? usualAnswers.get(name);
    commands.push([name, args]);

    if (!answer) {
      throw new Error(`Unexpected command ${name}`);
    }

    return answer(args);
  });

  const run = async () => await recoverReceivedMail({ client, handOver, wait });

  const untilFirstOriginal = async () => {
    await vi.waitUntil(() => saidOf("mail_receiving_record_origin").length > 0);
  };

  beforeEach(() => {
    world.now = NOW;
    world.originals = 0;
    world.status = new Map([
      [TENANT, "active"],
      [OTHER_TENANT, "active"],
    ]);
    Object.assign(due, { read_again: [], originals: [], lookups: [] });
    databaseAnswers.clear();
    commands.length = 0;
    handOver.mockReset().mockResolvedValue({ outcome: "dispatched" });
    wait.mockReset().mockResolvedValue();
    Object.assign(answers, usualProviders());
    asked.length = 0;
    logged.mockReset();
    vi.spyOn(Date, "now").mockImplementation(clock);
    vi.spyOn(serverEnv, "RESEND_RECEIVING_ENABLED", "get").mockReturnValue(
      true,
    );

    for (const level of ["error", "warn", "info", "log"] as const) {
      vi.spyOn(console, level).mockImplementation(logged);
    }

    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const { origin, pathname, search } = new URL(request.url);

      if (origin === "https://raw.example.test") {
        world.originals += 1;

        return answers.original();
      }

      if (origin !== "https://api.resend.com" || request.method !== "GET") {
        throw new Error(`Unexpected request to ${origin}`);
      }

      const path = `${pathname}${search}`;
      const key = request.headers.get("authorization") ?? "";
      asked.push([path, key]);

      return answers.resend(path, key);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it("asks what is due here, and does nothing more when nothing is", async () => {
    await expect(run()).resolves.toEqual(NOTHING_LEFT);
    expect(commands).toEqual([
      ["mail_receiving_due", { p_environment: "local", p_limit: 250 }],
    ]);
    expect(asked).toEqual([]);
  });

  it.each<[string, Answer]>([
    ["cannot be asked", () => databaseSays("40001")],
    ["answers something else", () => Response.json({ asked_at: ASKED_AT })],
  ])("fails as a whole when the database %s", async (_name, answer) => {
    databaseAnswers.set("mail_receiving_due", answer);

    await expect(run()).rejects.toThrow("A receiving command failed.");
  });

  describe("mail that waited for a key", () => {
    beforeEach(() => {
      due.read_again = [messageRow(1), messageRow(2, OTHER_TENANT)];
    });

    it("goes to its worker again", async () => {
      await expect(run()).resolves.toEqual({ ...NOTHING_LEFT, resumed: 2 });
      expect(handOver.mock.calls.map(([, ...row]) => row)).toEqual([
        [TENANT, rowId(1), "mail_1"],
        [OTHER_TENANT, rowId(2), "mail_2"],
      ]);
    });

    it("is not lost when it cannot be handed over: the job says so and goes on", async () => {
      handOver
        .mockRejectedValueOnce(new Error(`No for ${WRITER}`))
        .mockResolvedValueOnce({ outcome: "failed" });

      await expect(run()).resolves.toEqual({
        ...NOTHING_LEFT,
        failed: 2,
        complete: false,
      });
      expect(logged).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(logged.mock.calls)).not.toContain(WRITER);
    });

    it("does not count as gone on while its organization is suspended", async () => {
      handOver.mockResolvedValue({ outcome: "held" });

      await expect(run()).resolves.toMatchObject({ resumed: 0, failed: 0 });
    });
  });

  describe("looking up what Resend received", () => {
    beforeEach(() => {
      due.lookups = [lookup()];
    });

    it("stores what nobody told about, hands it over, and closes the look-up", async () => {
      answers.resend = () => page([mail("mail_1")]);

      await expect(run()).resolves.toEqual({
        ...NOTHING_LEFT,
        found: 1,
        lookups: 1,
      });
      expect(asked).toEqual([["/emails/receiving?limit=100", `Bearer ${KEY}`]]);
      expect(saidOf("mail_receiving_store")).toEqual([
        {
          p_expected_tenant_id: TENANT,
          p_secret_id: KEY_ID,
          p_environment: "local",
          p_message: {
            resend_email_id: "mail_1",
            received_at: "2026-12-30T08:30:00.951Z",
            from_email: WRITER,
            subject: "A question",
            to_recipients: ["help@in.example.org"],
            cc_recipients: ["bo@person.example"],
            bcc_recipients: [],
            received_for: [],
          },
        },
      ]);
      expect(handOver.mock.calls.map(([, ...row]) => row)).toEqual([
        [TENANT, rowId(1), "mail_1"],
      ]);
      expect(saidOf("mail_receiving_note_lookup")).toEqual([
        {
          p_expected_tenant_id: TENANT,
          p_generation: 1,
          p_changed_at: CHANGED_AT,
          p_next_message: null,
          p_finished: true,
        },
      ]);
    });

    it.each<[string, JsonObject, number, Partial<typeof NOTHING_LEFT>]>([
      ["is known already", stored({ created: false }), 0, {}],
      [
        "can be read now by another account's key",
        stored({ created: false, again: true }),
        1,
        { resumed: 1 },
      ],
      ["belongs to another organization", { outcome: "held" }, 0, {}],
      ["is left to today's path", { outcome: "older_path" }, 0, {}],
    ])(
      "goes on past a message that %s",
      async (_name, answer, handedOver, changes) => {
        databaseAnswers.set("mail_receiving_store", () =>
          Response.json(answer),
        );
        answers.resend = () => page([mail("mail_1")]);

        await expect(run()).resolves.toEqual({
          ...NOTHING_LEFT,
          lookups: 1,
          ...changes,
        });
        expect(handOver).toHaveBeenCalledTimes(handedOver);
      },
    );

    it("goes on past a message that Resend lists without a time, and says that one is left out", async () => {
      answers.resend = inTurn(
        () =>
          page(
            [
              mail("mail_1"),
              { ...mail("mail_2"), created_at: "yesterday" },
              mail("mail_3"),
            ],
            true,
          ),
        () => page([mail("mail_4")]),
      );

      await expect(run()).resolves.toEqual({
        ...NOTHING_LEFT,
        found: 3,
        lookups: 1,
        failed: 1,
        complete: false,
      });
      expect(asked.map(([path]) => path)).toEqual([
        "/emails/receiving?limit=100",
        "/emails/receiving?limit=100&after=mail_3",
      ]);
      expect(logged).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
        code: "received_entries_unreadable_1",
      });
    });

    it("goes on where it was, and notes its place after each page", async () => {
      due.lookups = [lookup({ after_message: "mail_0" })];
      answers.resend = inTurn(
        () => page([mail("mail_1"), mail("mail_2")], true),
        () => page([mail("mail_3")]),
      );

      await expect(run()).resolves.toMatchObject({ found: 3, lookups: 1 });
      expect(asked.map(([path]) => path)).toEqual([
        "/emails/receiving?limit=100&after=mail_0",
        "/emails/receiving?limit=100&after=mail_2",
      ]);
      expect(notes()).toEqual([
        { changedAt: CHANGED_AT, next: "mail_2", finished: false },
        { changedAt: "noted 1", next: null, finished: true },
      ]);
    });

    it("looks no further back than it has to", async () => {
      answers.resend = () =>
        page(
          [
            mail("mail_1"),
            older("mail_2"),
            mail("mail_3", { created_at: "2026-12-29T08:00:00.000Z" }),
            older("mail_4"),
          ],
          true,
        );

      await expect(run()).resolves.toMatchObject({ found: 2, lookups: 1 });
      expect(storedMails()).toEqual(["mail_1", "mail_3"]);
      expect(asked).toHaveLength(1);
      expect(notes()).toEqual([
        { changedAt: CHANGED_AT, next: null, finished: true },
      ]);
    });

    it("does not end at an older message between newer ones", async () => {
      answers.resend = inTurn(
        () => page([mail("mail_1"), older("mail_2"), mail("mail_3")], true),
        () => page([mail("mail_4")]),
      );

      await expect(run()).resolves.toMatchObject({ found: 3, lookups: 1 });
      expect(storedMails()).toEqual(["mail_1", "mail_3", "mail_4"]);
    });

    it("uses each organization's own key, and stores for that organization only", async () => {
      due.lookups = [lookup(), otherLookup()];
      answers.resend = (_path, key) =>
        page([mail(key === `Bearer ${KEY}` ? "mail_1" : "mail_2")]);

      await expect(run()).resolves.toMatchObject({ found: 2, lookups: 2 });
      expect(
        saidOf("mail_receiving_store").map(
          ({ p_expected_tenant_id: tenant, p_secret_id: key, p_message }) => [
            tenant,
            key,
            z.object({ resend_email_id: z.string() }).parse(p_message)
              .resend_email_id,
          ],
        ),
      ).toEqual(
        expect.arrayContaining([
          [TENANT, KEY_ID, "mail_1"],
          [OTHER_TENANT, OTHER_KEY_ID, "mail_2"],
        ]),
      );
    });

    it.each<[string, () => Response, string | null]>([
      ["Resend is away", () => refusal(503, "service_unavailable"), "mail_0"],
      ["Resend is busy", () => refusal(429, "rate_limit_exceeded"), "mail_0"],
      [
        "Resend no longer knows the place",
        () => refusal(404, "not_found"),
        null,
      ],
    ])(
      "stays open when %s, and lets others go first next time",
      async (_name, answer, next) => {
        due.lookups = [lookup({ after_message: "mail_0" })];
        answers.resend = answer;

        await expect(run()).resolves.toEqual({
          ...NOTHING_LEFT,
          complete: false,
        });
        expect(notes()).toEqual([
          { changedAt: CHANGED_AT, next, finished: false },
        ]);
      },
    );

    it.each([
      ["key_refused", () => refusal(403, "invalid_api_key")],
      ["key_sends_only", () => refusal(401, "restricted_api_key")],
    ])(
      "tells the connection when its key gets the answer %s",
      async (outcome, answer) => {
        answers.resend = answer;

        await expect(run()).resolves.toEqual({
          ...NOTHING_LEFT,
          complete: false,
        });
        expect(saidOf("mail_receiving_key_refused")).toEqual([
          {
            p_expected_tenant_id: TENANT,
            p_key_id: KEY_ID,
            p_environment: "local",
            p_outcome: outcome,
            p_asked_at: ASKED_AT,
          },
        ]);
        expect(notes()).toEqual([]);
      },
    );

    it("stops quietly when an administrator closed or renewed it meanwhile", async () => {
      due.lookups = [lookup(), otherLookup()];
      answers.resend = () => page([mail("mail_1")]);
      databaseAnswers.set(
        "mail_receiving_store",
        ({ p_expected_tenant_id: tenant }) =>
          Response.json(tenant === TENANT ? { outcome: "closed" } : stored()),
      );
      databaseAnswers.set("mail_receiving_note_lookup", () =>
        Response.json({ outcome: "stale" }),
      );

      await expect(run()).resolves.toEqual({
        ...NOTHING_LEFT,
        found: 1,
        complete: false,
      });
      expect(saidOf("mail_receiving_note_lookup")).toHaveLength(1);
      expect(logged).not.toHaveBeenCalled();
    });

    it("does not use the key of an organization that was suspended", async () => {
      world.status.set(TENANT, "suspended");

      await expect(run()).resolves.toEqual({
        ...NOTHING_LEFT,
        complete: false,
      });
      expect(asked).toEqual([]);
      expect(notes()).toEqual([]);
    });

    it("stops before the next page when its organization is suspended", async () => {
      answers.resend = () => {
        world.status.set(TENANT, "suspended");

        return page([mail("mail_1")], true);
      };

      await expect(run()).resolves.toMatchObject({ complete: false });
      expect(asked).toHaveLength(1);
    });

    it.each<[string, () => void, string]>([
      [
        "Resend's answer is not what it documents",
        () => {
          answers.resend = () => Response.json({});
        },
        "received_page_incomplete",
      ],
      [
        "the database refuses a message",
        () => {
          databaseAnswers.set("mail_receiving_store", () =>
            databaseSays("23514"),
          );
        },
        "23514",
      ],
      [
        "the database does not take its place",
        () => {
          databaseAnswers.set("mail_receiving_note_lookup", () =>
            databaseSays("40P01"),
          );
        },
        "40P01",
      ],
      [
        "the stored key cannot be opened",
        () => {
          due.lookups = [lookup({ key: sealedKey(OTHER_TENANT) })];
        },
        "receiving_key_unopened",
      ],
      [
        "a refused key cannot be noted",
        () => {
          answers.resend = () => refusal(403, "invalid_api_key");
          databaseAnswers.set("mail_receiving_key_refused", () =>
            databaseSays("40001"),
          );
        },
        "key_refusal_unrecorded",
      ],
    ])(
      "counts as failed when %s, and stays open",
      async (_name, prepare, code) => {
        answers.resend = () => page([mail("mail_1")]);
        prepare();

        await expect(run()).resolves.toMatchObject({
          lookups: 0,
          failed: 1,
          complete: false,
        });
        expect(notes().filter(({ next }) => next !== null)).toEqual([]);
        expect(logged).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
          code,
        });
      },
    );

    it("does not hold up others when one fails", async () => {
      due.lookups = [lookup(), otherLookup()];
      answers.resend = (_path, key) =>
        key === `Bearer ${KEY}` ? Response.json({}) : page([mail("mail_2")]);

      await expect(run()).resolves.toEqual({
        ...NOTHING_LEFT,
        found: 1,
        lookups: 1,
        failed: 1,
        complete: false,
      });
    });

    it("keeps a found message when only its hand-over fails", async () => {
      answers.resend = () => page([mail("mail_1"), mail("mail_2")]);
      handOver.mockRejectedValueOnce(new Error("ledger away"));

      await expect(run()).resolves.toEqual({
        ...NOTHING_LEFT,
        found: 2,
        lookups: 1,
        failed: 1,
        complete: false,
      });
      expect(storedMails()).toEqual(["mail_1", "mail_2"]);
    });

    it("waits while receiving is switched off, and says that it is open", async () => {
      vi.spyOn(serverEnv, "RESEND_RECEIVING_ENABLED", "get").mockReturnValue(
        false,
      );
      due.read_again = [messageRow(1)];

      await expect(run()).resolves.toEqual({
        ...NOTHING_LEFT,
        resumed: 1,
        complete: false,
      });
      expect(asked).toEqual([]);
    });
  });

  describe("originals that could not be read", () => {
    const original = {
      mail_server: SERVER,
      address: "Help@in.example.org",
      address_reason: null,
      sender_domain: null,
      sender_reason: "source_unqualified",
    };

    const unread = {
      mail_server: null,
      address: null,
      address_reason: "not_read",
      sender_domain: null,
      sender_reason: "not_read",
    };

    beforeEach(() => {
      due.originals = [messageRow(1)];
      answers.resend = () => fullMail();
    });

    it("are read after all, and say where the message came in", async () => {
      await expect(run()).resolves.toEqual({ ...NOTHING_LEFT, originals: 1 });
      expect(asked).toEqual([
        ["/emails/receiving/mail_1?html_format=cid", `Bearer ${KEY}`],
      ]);
      expect(saidOf("mail_receiving_record_origin")).toEqual([
        {
          p_expected_tenant_id: TENANT,
          p_inbound_email_id: rowId(1),
          p_key_id: KEY_ID,
          p_origin: original,
        },
      ]);
      expect(handOver).not.toHaveBeenCalled();
    });

    it("are settled when they are too large to be read", async () => {
      answers.original = () => new Response(`X: ${"y".repeat(262_144)}`);

      await expect(run()).resolves.toEqual({ ...NOTHING_LEFT, originals: 1 });
      expect(saidOf("mail_receiving_record_origin")).toMatchObject([
        { p_origin: { address: null, address_reason: "no_original" } },
      ]);
    });

    it.each<[string, () => void]>([
      [
        "the message is away",
        () => {
          answers.resend = () => refusal(404, "not_found");
        },
      ],
      [
        "the original is away",
        () => {
          answers.original = () => new Response("", { status: 503 });
        },
      ],
      [
        "Resend names none",
        () => {
          answers.resend = () => fullMail("mail_1", { raw: null });
        },
      ],
    ])("count one more try when %s", async (_name, prepare) => {
      prepare();

      await expect(run()).resolves.toEqual({
        ...NOTHING_LEFT,
        complete: false,
      });
      expect(saidOf("mail_receiving_record_origin")).toMatchObject([
        { p_origin: unread },
      ]);
    });

    it("are left alone while the release trusts no mail server", async () => {
      databaseAnswers.set("mail_receiving_read_key", () =>
        Response.json({
          outcome: "ready",
          asked_at: ASKED_AT,
          key: sealedKey(),
          sources: [],
        }),
      );

      await expect(run()).resolves.toEqual({
        ...NOTHING_LEFT,
        complete: false,
      });
      expect(asked).toEqual([]);
      expect(saidOf("mail_receiving_record_origin")).toEqual([]);
    });

    it.each(["waiting", "gone", "withdrawn", "older_path"])(
      "are left alone when the key's answer is %s",
      async (outcome) => {
        databaseAnswers.set("mail_receiving_read_key", () =>
          Response.json({ outcome }),
        );

        await expect(run()).resolves.toMatchObject({ originals: 0, failed: 0 });
        expect(asked).toEqual([]);
        expect(saidOf("mail_receiving_record_origin")).toEqual([]);
      },
    );

    it("are not fetched for an organization that is suspended meanwhile", async () => {
      answers.resend = () => {
        world.status.set(TENANT, "suspended");

        return fullMail();
      };

      await expect(run()).resolves.toMatchObject({ originals: 0, failed: 0 });
      expect(world.originals).toBe(0);
      expect(saidOf("mail_receiving_record_origin")).toEqual([]);
    });

    it.each<[string, string, Answer]>([
      [
        "the key cannot be asked for",
        "mail_receiving_read_key",
        () => databaseSays("40001"),
      ],
      [
        "the key cannot be opened",
        "mail_receiving_read_key",
        () =>
          Response.json({
            outcome: "ready",
            asked_at: ASKED_AT,
            key: sealedKey(OTHER_TENANT),
            sources: [],
          }),
      ],
      [
        "the origin is not taken",
        "mail_receiving_record_origin",
        () => databaseSays("40001"),
      ],
    ])("count as failed when %s", async (_name, command, answer) => {
      databaseAnswers.set(command, answer);

      await expect(run()).resolves.toEqual({
        ...NOTHING_LEFT,
        failed: 1,
        complete: false,
      });
    });
  });

  describe("its limits", () => {
    it("starts nothing new after ninety seconds, and says that something is left", async () => {
      due.lookups = [lookup()];
      due.read_again = Array.from({ length: 7 }, (_, at) => messageRow(at));
      handOver.mockImplementation(async () => {
        world.now += 18 * SECOND;

        return { outcome: "dispatched" };
      });

      await expect(run()).resolves.toEqual({
        ...NOTHING_LEFT,
        resumed: 5,
        complete: false,
      });
      expect(handOver).toHaveBeenCalledTimes(5);
      expect(asked).toEqual([]);
    });

    it("asks for no further page once its time is over", async () => {
      due.lookups = [lookup()];
      answers.resend = () => page([mail("mail_1")], true);
      handOver.mockImplementationOnce(async () => {
        world.now += 90 * SECOND;

        return { outcome: "dispatched" };
      });

      await expect(run()).resolves.toMatchObject({ found: 1, complete: false });
      expect(asked).toHaveLength(1);
      expect(notes()).toEqual([
        { changedAt: CHANGED_AT, next: "mail_1", finished: false },
      ]);
    });

    it.each([
      ["one millisecond before", 90 * SECOND - 1, ["mail_1", "mail_2"], null],
      ["exactly at", 90 * SECOND, ["mail_1"], "mail_1"],
    ])(
      "keeps its place in the middle of a page, %s the end of its time",
      async (_name, passed, kept, next) => {
        due.lookups = [lookup()];
        answers.resend = () => page([mail("mail_1"), mail("mail_2")]);
        handOver.mockImplementationOnce(async () => {
          world.now = NOW + passed;

          return { outcome: "dispatched" };
        });

        await expect(run()).resolves.toMatchObject({
          found: kept.length,
          complete: next === null,
        });
        expect(storedMails()).toEqual(kept);
        expect(notes()).toEqual([
          { changedAt: CHANGED_AT, next, finished: next === null },
        ]);
      },
    );

    it("asks each organization's account at most every 400 milliseconds, for whatever it asks", async () => {
      due.originals = [
        messageRow(1),
        messageRow(2, OTHER_TENANT),
        messageRow(3),
      ];
      due.lookups = [lookup(), otherLookup()];
      answers.resend = (path) =>
        path.includes("?limit=")
          ? page([])
          : fullMail(/receiving\/(\w+)/u.exec(path)?.[1]);

      await expect(run()).resolves.toMatchObject({ originals: 3, lookups: 2 });
      expect(asked).toHaveLength(5);
      expect(wait.mock.calls.flat().toSorted((a, b) => a - b)).toEqual([
        400, 400, 800,
      ]);
    });

    it("waits no longer than it has to", async () => {
      due.lookups = [lookup()];
      wait.mockImplementation(async (ms) => {
        world.now += ms;
      });
      answers.resend = inTurn(
        () => {
          world.now += 399;

          return page([older("mail_0"), mail("mail_1")], true);
        },
        () => {
          world.now += 400;

          return page([mail("mail_2")], true);
        },
        () => page([mail("mail_3")]),
      );

      await expect(run()).resolves.toMatchObject({ lookups: 1 });
      expect(wait.mock.calls).toEqual([[1]]);
    });

    it.each<[string, () => Response, number, number]>([
      ["busy", () => refusal(429, "rate_limit_exceeded"), 1, 4],
      ["away", () => refusal(503, "service_unavailable"), 1, 4],
      ["without this one message", () => refusal(404, "not_found"), 12, 11],
    ])(
      "asks an account no more in this run once Resend is %s, and others go on",
      async (_name, answer, tries, waits) => {
        wait.mockImplementation(untilFirstOriginal);
        due.originals = [
          ...Array.from({ length: 12 }, (_, at) => messageRow(at)),
          messageRow(20, OTHER_TENANT),
        ];
        answers.resend = (_path, key) =>
          key === `Bearer ${KEY}` ? answer() : fullMail("mail_20");

        await expect(run()).resolves.toEqual({
          ...NOTHING_LEFT,
          originals: 1,
          complete: false,
        });

        expect(asked.filter(([, key]) => key === `Bearer ${KEY}`)).toHaveLength(
          tries,
        );
        expect(wait).toHaveBeenCalledTimes(waits);
        expect(saidOf("mail_receiving_record_origin")).toHaveLength(tries + 1);
      },
    );

    it("reads no more originals where Resend was away for a look-up", async () => {
      due.originals = Array.from({ length: 12 }, (_, at) => messageRow(at));
      due.lookups = [lookup()];
      wait.mockImplementation(async (ms) => {
        if (ms < 2 * SECOND) {
          await vi.waitUntil(() => notes().length > 0);
        }
      });
      answers.resend = (path) =>
        path.includes("?limit=")
          ? refusal(503, "service_unavailable")
          : fullMail("mail_0");

      await expect(run()).resolves.toEqual({
        ...NOTHING_LEFT,
        originals: 1,
        complete: false,
      });
      expect(asked).toHaveLength(2);
    });

    it("really waits between two questions to one account", async () => {
      const moments: number[] = [];
      due.lookups = [lookup()];
      answers.resend = () => {
        moments.push(performance.now());

        return page([mail(`mail_${moments.length}`)], moments.length === 1);
      };

      await recoverReceivedMail({ client, handOver });

      const [first = 0, second = 0] = moments;
      expect(second - first).toBeGreaterThan(390);
    });

    it("looks nothing up where Resend was away for an original", async () => {
      due.originals = [messageRow(1)];
      due.lookups = [lookup()];
      wait.mockImplementation(untilFirstOriginal);
      answers.resend = () => refusal(503, "service_unavailable");

      await expect(run()).resolves.toEqual({
        ...NOTHING_LEFT,
        complete: false,
      });
      expect(asked.map(([path]) => path)).toEqual([
        "/emails/receiving/mail_1?html_format=cid",
      ]);
    });

    it("does at most five of a kind at the same time", async () => {
      const running = { now: 0, most: 0 };

      due.read_again = Array.from({ length: 12 }, (_, at) => messageRow(at));
      handOver.mockImplementation(async () => {
        running.now += 1;
        running.most = Math.max(running.most, running.now);
        await new Promise((resolve) => {
          setTimeout(resolve, 1);
        });
        running.now -= 1;

        return { outcome: "dispatched" };
      });

      await expect(run()).resolves.toMatchObject({ resumed: 12 });
      expect(running.most).toBe(5);
    });

    it.each<[string, string, (at: number) => void]>([
      [
        "originals",
        "originals",
        (at) => {
          due.originals.push(messageRow(at));
        },
      ],
      [
        "look-ups",
        "lookups",
        () => {
          due.lookups.push(lookup());
        },
      ],
      [
        "waiting messages",
        "resumed",
        (at) => {
          due.read_again.push(messageRow(at));
        },
      ],
    ])(
      "says that there may be more when it got as many %s as it asked for",
      async (_name, kind, add) => {
        answers.resend = (path) =>
          path.includes("?limit=")
            ? page([])
            : fullMail(/receiving\/(\w+)/u.exec(path)?.[1]);

        for (let at = 0; at < 249; at += 1) {
          add(at);
        }

        await expect(run()).resolves.toMatchObject({
          [kind]: 249,
          complete: true,
        });

        add(249);
        await expect(run()).resolves.toMatchObject({
          [kind]: 250,
          complete: false,
        });
      },
    );
  });

  it("writes no key, no address and no words into its log or its result", async () => {
    due.read_again = [messageRow(1)];
    due.lookups = [lookup()];
    due.originals = [messageRow(2)];
    handOver.mockRejectedValue(new Error(`${WRITER} ${KEY}`));
    answers.resend = (path) =>
      path.includes("mail_2") ? refusal(404, "not_found") : Response.json({});
    databaseAnswers.set("mail_receiving_record_origin", () =>
      databaseSays("40001"),
    );

    const result = await run();
    const said = JSON.stringify([result, logged.mock.calls]);

    expect(result).toMatchObject({ failed: 3 });
    expect(said).not.toContain(WRITER);
    expect(said).not.toContain("A question");
    expect(said).not.toContain("raw-fixture");
  });

  it("tells Asym with a code, always in the same group", () => {
    const capture =
      vi.fn<NonNullable<Parameters<typeof reportReceivedMailFailure>[0]>>();

    reportReceivedMailFailure(capture);
    expect(logged).toHaveBeenCalledExactlyOnceWith(
      "[received-mail] recovery_failed",
    );
    expect(capture).toHaveBeenCalledExactlyOnceWith(
      new Error("recovery_failed"),
      undefined,
      undefined,
      ["received-mail", "recovery_failed"],
    );
  });
});

describe("received mail inside the half-hourly scan", () => {
  const asked: string[] = [];

  const dispatch = {
    scanned: 1,
    dispatched: 1,
    failed: 0,
    skippedClaimed: 0,
    deadLettered: 0,
  };

  const chunks = {
    scanned: 0,
    dispatched: 0,
    failed: 0,
    abandoned: 0,
    skipped: 0,
  };

  const refunds = { scanned: 0, adopted: 0, failed: 0, outcomes: [] };

  const client = createFakeSupabaseClient(async (input) => {
    asked.push(postgrestRequestUrl(input).pathname);

    return Response.json({
      asked_at: ASKED_AT,
      read_again: [],
      originals: [],
      lookups: [],
    });
  });

  const scanWith = async (
    ports: Pick<
      NonNullable<Parameters<typeof createDispatchRecoveryScan>[0]>,
      "recoverMail" | "reportMailFailure"
    >,
  ) =>
    await new InngestTestEngine({
      function: createDispatchRecoveryScan({
        requireClient: () => client,
        scan: async () => dispatch,
        recoverChunks: async () => chunks,
        recoverIdentity: async () => undefined,
        sweep: async () => refunds,
        requestSweeps: async () => ({ requested: 0, failed: 0 }),
        requestWaiting: async () => ({ requested: 0, failed: 0 }),
        ...ports,
      }),
    }).execute();

  beforeEach(() => {
    asked.length = 0;
    vi.spyOn(console, "error").mockReturnValue();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("runs the regular job", async () => {
    const { result } = await scanWith({});

    expect(result).toEqual({
      ...dispatch,
      chunks,
      refunds,
      receivedMail: NOTHING_LEFT,
    });
    expect(asked).toEqual(["/rest/v1/rpc/mail_receiving_due"]);
  });

  it.each<
    [
      string,
      () => Promise<typeof NOTHING_LEFT>,
      typeof NOTHING_LEFT | null,
      number,
    ]
  >([
    ["nothing when all went well", async () => NOTHING_LEFT, NOTHING_LEFT, 0],
    [
      "a code when a part of it failed",
      async () => ({ ...NOTHING_LEFT, failed: 1, complete: false }),
      { ...NOTHING_LEFT, failed: 1, complete: false },
      1,
    ],
    [
      "a code when all of it failed",
      async () => {
        throw new Error("database away");
      },
      null,
      1,
    ],
  ])(
    "reports %s, and the other work of the scan counts",
    async (_name, recoverMail, receivedMail, reported) => {
      const reportMailFailure = vi.fn<() => void>();

      const { result, error } = await scanWith({
        recoverMail,
        reportMailFailure,
      });

      expect({ result, error }).toEqual({
        result: { ...dispatch, chunks, refunds, receivedMail },
        error: undefined,
      });
      expect(reportMailFailure).toHaveBeenCalledTimes(reported);
    },
  );
});
