import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { assert, beforeEach, describe, expect, it, vi } from "vitest";

import { getAdminClient } from "@asym/database/supabase/admin";
import { serverEnv } from "@asym/env";

import { receivingIngressOperations } from "../../../../../packages/api/src/email/receiving/ingress";
import {
  POST,
  takeSignedCall,
} from "../../../../../packages/api/src/email/webhooks/resend-connection";
import { isText } from "../../../../../packages/api/src/shared/json-coerce";
import { mailCaller } from "./mail-requests";
import {
  receivingRequests,
  sealedKey,
  sealedSigningSecret,
} from "./receiving-requests";

import type { ReceivingIngressPorts } from "../../../../../packages/api/src/email/receiving/ingress";
import type { Json, JsonObject } from "@asym/database/types";

vi.hoisted(() => {
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "connection-fixture");
  vi.stubEnv("RESEND_RECEIVING_ENABLED", "true");
});

const PATH = "/api/email/webhooks/resend/connection";
const ADDRESS = "70000000-0000-4000-8000-000000000001";
const SECRET = "60000000-0000-4000-8000-000000000002";
const OLDER_SECRET = "60000000-0000-4000-8000-000000000003";
const ROW = "80000000-0000-4000-8000-000000000001";
const MESSAGE = "56761188-7520-42d8-8898-ff6fc54ce618";
const LIMIT = 1024 * 1024;

const KEY = "offline signing fixture";
const OLDER_KEY = "offline signing fixture of last week";
const secretFor = (key: string) => `whsec_${btoa(key)}`;

const { command } = receivingRequests();
const handOver = vi.fn<ReceivingIngressPorts["handOver"]>();

const client = () => {
  const { client: admin } = getAdminClient();
  assert(admin);

  return admin;
};

type Answer = Json | Response;

const signed = () => sealedSigningSecret(secretFor(KEY), SECRET);

const open = (...secrets: Json[]) => ({
  outcome: "open",
  tenant_id: mailCaller.tenantId,
  secrets: secrets.length > 0 ? secrets : [signed()],
});

const refusal = (code: string, status = 400) =>
  Response.json(
    { code, message: "No for ana@person.example", details: null, hint: null },
    { status },
  );

function databaseSays(answers: Record<string, Answer | Answer[]>) {
  const waiting = new Map(
    Object.entries(answers).map(([name, answer]) => [
      `mail_receiving_${name}`,
      Array.isArray(answer) ? [...answer] : [answer],
    ]),
  );

  command.mockImplementation((name) => {
    const answer = waiting.get(name)?.shift();

    if (answer === undefined) {
      throw new Error(`Unexpected command ${name}`);
    }

    return answer instanceof Response ? answer : Response.json(answer);
  });
}

const nothing = () => new Response(null, { status: 204 });
const asked = () => command.mock.calls.map(([name]) => name);

const argsOf = (name: string) =>
  command.mock.calls.find(
    ([called]) => called === `mail_receiving_${name}`,
  )?.[1];

const eventsSaid = () =>
  command.mock.calls.flatMap(([name, args]) =>
    name === "mail_receiving_apply_event" ? [args?.p_event] : [],
  );

const arrival = (changes: JsonObject = {}) => ({
  type: "email.received",
  created_at: "2026-12-29T12:00:05.000Z",
  data: {
    email_id: MESSAGE,
    created_at: "2026-12-29T12:00:00.000Z",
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

const delivery = (changes: JsonObject = {}, type = "email.bounced") => ({
  type,
  created_at: "2026-12-29T12:00:05.000Z",
  data: {
    email_id: "sent_1",
    to: ["donor@person.example"],
    tags: { asym_record: "1" },
    bounce: { type: "Permanent", subType: "General", message: "No mailbox" },
    ...changes,
  },
});

interface CallOptions {
  key?: string;
  query?: string;
  eventId?: string;
  at?: number;
  headers?: Record<string, string>;
}

function call(
  event: JsonObject | string | Uint8Array<ArrayBuffer>,
  {
    key = KEY,
    query = `?id=${ADDRESS}`,
    eventId = "msg_1",
    at = Date.now(),
    headers = {},
  }: CallOptions = {},
) {
  const body =
    isText(event) || event instanceof Uint8Array
      ? event
      : JSON.stringify(event);

  const timestamp = String(Math.floor(at / 1000));

  const signature = createHmac("sha256", key)
    .update(`${eventId}.${timestamp}.`)
    .update(body)
    .digest("base64");

  return new NextRequest(`https://admin.example.test${PATH}${query}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "svix-id": eventId,
      "svix-timestamp": timestamp,
      "svix-signature": `v1,${signature}`,
      ...headers,
    },
    body,
  });
}

async function answerTo(request: NextRequest) {
  const response = await takeSignedCall(
    request,
    receivingIngressOperations({ client, handOver }),
  );

  return { status: response.status, body: await response.text() };
}

const taken = (result: string) => ({
  status: 200,
  body: JSON.stringify({ accepted: true, result }),
});

const failed = (code: string, status = 503) => ({
  status,
  body: JSON.stringify({ accepted: false, code }),
});

const REFUSED = failed("call_refused", 401);

beforeEach(() => {
  handOver.mockReset();
  handOver.mockResolvedValue({ outcome: "held" });

  for (const level of ["error", "warn", "info", "log"] as const) {
    vi.spyOn(console, level).mockReturnValue();
  }
});

const logged = () =>
  JSON.stringify(
    [console.error, console.warn, console.info, console.log].map(
      (write) => vi.mocked(write).mock.calls,
    ),
  );

describe("an organization's own signed address: who gets in", () => {
  it.each<[string, CallOptions]>([
    ["names no address", { query: "" }],
    ["names two", { query: `?id=${ADDRESS}&id=${ADDRESS}` }],
    ["names something else", { query: "?id=1" }],
    ["has no event id", { headers: { "svix-id": "" } }],
    ["has an endless event id", { eventId: "m".repeat(257) }],
    ["has no time", { headers: { "svix-timestamp": "" } }],
    ["has no signature", { headers: { "svix-signature": "" } }],
  ])("turns away a call that %s, and asks nothing", async (_name, options) => {
    await expect(answerTo(call(arrival(), options))).resolves.toEqual(REFUSED);
    expect(command).not.toHaveBeenCalled();
  });

  it("answers an unknown address and a wrong signature with the same words", async () => {
    databaseSays({ door: { outcome: "closed" } });
    await expect(answerTo(call(arrival()))).resolves.toEqual(REFUSED);
    expect(command.mock.calls).toEqual([
      ["mail_receiving_door", { p_route_id: ADDRESS, p_environment: "local" }],
    ]);

    command.mockClear();
    databaseSays({ door: open(), refused: nothing() });
    await expect(
      answerTo(call(arrival(), { key: "a stranger" })),
    ).resolves.toEqual(REFUSED);
    expect(command.mock.calls.at(-1)).toEqual([
      "mail_receiving_refused",
      { p_route_id: ADDRESS, p_environment: "local" },
    ]);
  });

  it("turns away a call that was signed long ago", async () => {
    databaseSays({ door: open(), refused: nothing() });

    await expect(
      answerTo(call(arrival(), { at: Date.now() - 6 * 60 * 1000 })),
    ).resolves.toEqual(REFUSED);
    expect(asked()).toEqual(["mail_receiving_door", "mail_receiving_refused"]);
  });

  it("turns a call away also when that cannot be noted", async () => {
    databaseSays({ door: open(), refused: refusal("57014", 500) });

    await expect(
      answerTo(call(arrival(), { key: "a stranger" })),
    ).resolves.toEqual(REFUSED);
    expect(logged()).toContain("57014");
  });

  it("takes a call with either secret while a new one replaces the old", async () => {
    const secrets = [
      signed(),
      sealedSigningSecret(secretFor(OLDER_KEY), OLDER_SECRET),
    ];

    databaseSays({
      door: open(...secrets),
      store: { outcome: "held", duplicate: false },
    });

    await expect(
      answerTo(call(arrival(), { key: OLDER_KEY })),
    ).resolves.toEqual(taken("held"));
    expect(argsOf("store")).toMatchObject({ p_secret_id: OLDER_SECRET });
  });

  it.each<[string, () => Json]>([
    ["is damaged", () => ({ id: OLDER_SECRET, sealed: "x", key_id: "k" })],
    [
      "was sealed for another purpose",
      () => ({ ...sealedKey(), id: OLDER_SECRET }),
    ],
  ])(
    "does not let a secret that %s stand in the way of the other",
    async (_name, secret) => {
      const damaged = secret();

      databaseSays({
        door: open(damaged, signed()),
        store: { outcome: "held", duplicate: false },
      });
      await expect(answerTo(call(arrival()))).resolves.toEqual(taken("held"));

      databaseSays({ door: open(damaged, signed()) });
      await expect(
        answerTo(call(arrival(), { key: OLDER_KEY })),
      ).resolves.toEqual(failed("receiving_secret_unopened"));
      expect(asked()).not.toContain("mail_receiving_refused");
    },
  );

  it("asks Resend to come back when this server cannot open any secret", async () => {
    const secret = signed();
    vi.stubEnv("RESEND_ENCRYPTION_KEY", "");
    databaseSays({ door: open(secret) });

    await expect(answerTo(call(arrival()))).resolves.toEqual(
      failed("receiving_secret_unopened"),
    );
  });

  it("takes nothing while receiving is switched off, and asks nothing", async () => {
    vi.spyOn(serverEnv, "RESEND_RECEIVING_ENABLED", "get").mockReturnValue(
      false,
    );

    await expect(answerTo(call(arrival()))).resolves.toEqual(
      failed("receiving_off"),
    );
    expect(command).not.toHaveBeenCalled();
  });

  it("reads up to one mebibyte and not one byte more", async () => {
    const event = JSON.stringify(arrival());
    const longest = event + " ".repeat(LIMIT - event.length);

    databaseSays({ door: { outcome: "closed" } });
    await expect(answerTo(call(longest))).resolves.toEqual(REFUSED);
    expect(asked()).toEqual(["mail_receiving_door"]);

    command.mockClear();
    await expect(answerTo(call(`${longest} `))).resolves.toEqual(
      failed("call_too_large", 413),
    );
    expect(command).not.toHaveBeenCalled();
  });

  it("turns away bytes that are no text", async () => {
    await expect(
      answerTo(call(Uint8Array.of(0x7b, 0xff, 0x7d))),
    ).resolves.toEqual(REFUSED);
    expect(command).not.toHaveBeenCalled();
  });
});

describe("an organization's own signed address: mail that arrives", () => {
  const stored = (changes: JsonObject = {}) => ({
    outcome: "stored",
    id: ROW,
    created: true,
    again: false,
    ...changes,
  });

  it("stores the message for the organization of the address and hands it to the worker", async () => {
    databaseSays({ door: open(), store: stored() });

    await expect(
      answerTo(
        call(
          arrival({
            tenant_id: "10000000-0000-4000-8000-000000000009",
            metadata: { tenant_id: "10000000-0000-4000-8000-000000000009" },
            tags: [
              {
                name: "tenant_id",
                value: "10000000-0000-4000-8000-000000000009",
              },
            ],
          }),
        ),
      ),
    ).resolves.toEqual(taken("stored"));

    expect(asked()).toEqual(["mail_receiving_door", "mail_receiving_store"]);
    expect(argsOf("store")).toEqual({
      p_expected_tenant_id: mailCaller.tenantId,
      p_secret_id: SECRET,
      p_environment: "local",
      p_message: {
        resend_email_id: MESSAGE,
        event_id: "msg_1",
        received_at: "2026-12-29T12:00:00.000Z",
        from_email: "ana@person.example",
        subject: "A question",
        to_recipients: ["help@in.example.org"],
        cc_recipients: ["bo@person.example"],
        bcc_recipients: [],
        received_for: ["old@example.org"],
        payload: { received_for: ["old@example.org"] },
      },
    });
    expect(handOver).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      mailCaller.tenantId,
      ROW,
      MESSAGE,
    );
  });

  it("hands a message over again when Resend reports it again", async () => {
    databaseSays({ door: open(), store: stored({ created: false }) });

    await expect(answerTo(call(arrival()))).resolves.toEqual(taken("stored"));
    expect(handOver).toHaveBeenCalledOnce();
  });

  it("asks Resend to report it again when the work cannot be recorded", async () => {
    databaseSays({ door: open(), store: stored() });
    handOver.mockRejectedValue(new Error("no ledger for ana@person.example"));

    await expect(answerTo(call(arrival()))).resolves.toEqual(
      failed("workflow_dispatch_unrecorded"),
    );
  });

  it.each<[string, JsonObject, ReturnType<typeof taken>]>([
    ["is on hold", { outcome: "held", duplicate: false }, taken("held")],
    ["was on hold before", { outcome: "held", duplicate: true }, taken("held")],
    [
      "today's address takes",
      { outcome: "older_path" },
      taken("left_to_the_shared_address"),
    ],
    ["comes after the address was closed", { outcome: "closed" }, REFUSED],
  ])(
    "starts no work for a message that %s",
    async (_name, answer, expected) => {
      databaseSays({ door: open(), store: answer });

      await expect(answerTo(call(arrival()))).resolves.toEqual(expected);
      expect(handOver).not.toHaveBeenCalled();
      expect(asked()).not.toContain("mail_receiving_refused");
    },
  );

  it.each<[string, JsonObject]>([
    ["names no message", { email_id: null }],
    ["has recipients that cannot be read", { to: "help@in.example.org" }],
  ])("keeps an event on hold that %s", async (_name, changes) => {
    databaseSays({
      door: open(),
      apply_event: { attached: false, held: true, duplicate: false },
    });

    await expect(answerTo(call(arrival(changes)))).resolves.toEqual(
      taken("held"),
    );
    expect(argsOf("apply_event")).toEqual({
      p_expected_tenant_id: mailCaller.tenantId,
      p_secret_id: SECRET,
      p_environment: "local",
      p_event: {
        type: "email.received",
        event_id: "msg_1",
        occurred_at: "2026-12-29T12:00:05.000Z",
      },
    });
    expect(handOver).not.toHaveBeenCalled();
  });

  it("leaves out what no database can keep", async () => {
    databaseSays({ door: open(), store: stored() });

    await answerTo(
      call(arrival({ subject: "a\0b\uD800", received_for: ["a\0@b.example"] })),
    );
    expect(argsOf("store")).toMatchObject({
      p_message: {
        subject: "ab\uFFFD",
        received_for: ["a@b.example"],
        payload: { received_for: ["a@b.example"] },
      },
    });
  });

  it("keeps an event on hold when the database cannot take what it says", async () => {
    databaseSays({
      door: open(),
      store: refusal("23514"),
      apply_event: { attached: false, held: true, duplicate: false },
    });

    await expect(answerTo(call(arrival()))).resolves.toEqual(taken("held"));
    expect(argsOf("apply_event")).toMatchObject({
      p_event: { type: "email.received", event_id: "msg_1" },
    });
    expect(argsOf("apply_event")).not.toHaveProperty("p_event.message_id");
    expect(logged()).toContain("23514");
    expect(handOver).not.toHaveBeenCalled();
  });

  it.each<[string, () => Record<string, Answer>]>([
    ["the door cannot be asked", () => ({ door: refusal("PGRST202", 404) })],
    ["the door answers something else", () => ({ door: { outcome: "open" } })],
    [
      "the store is busy",
      () => ({ door: open(), store: refusal("40P01", 500) }),
    ],
    ["the store answers something else", () => ({ door: open(), store: {} })],
    [
      "not even the hold can be kept",
      () => ({
        door: open(),
        store: refusal("22P05"),
        apply_event: refusal("22023"),
      }),
    ],
  ])("asks Resend to come back when %s", async (_name, answers) => {
    databaseSays(answers());

    await expect(answerTo(call(arrival()))).resolves.toEqual(
      failed("receiving_failed"),
    );
    expect(handOver).not.toHaveBeenCalled();
  });
});

describe("an organization's own signed address: news about mail it sent", () => {
  it("passes an event on for the delivery record of that organization", async () => {
    databaseSays({
      door: open(),
      apply_event: { attached: true, id: "record_1", duplicate: false },
    });

    await expect(
      answerTo(
        call(
          delivery({
            message_id: "<sent_1@example.org>",
            bounce: {
              type: "Permanent",
              subType: "General",
              message: "No\0 mailbox for donor@person.example",
            },
          }),
        ),
      ),
    ).resolves.toEqual(taken("applied"));

    expect(argsOf("apply_event")).toEqual({
      p_expected_tenant_id: mailCaller.tenantId,
      p_secret_id: SECRET,
      p_environment: "local",
      p_event: {
        message_id: "sent_1",
        type: "email.bounced",
        event_id: "msg_1",
        occurred_at: "2026-12-29T12:00:05.000Z",
        recipients: ["donor@person.example"],
        bounce_type: "Permanent",
        bounce_sub_type: "General",
        reason: "No mailbox for [address]",
        rfc_message_id: "<sent_1@example.org>",
        marked: true,
      },
    });
    expect(handOver).not.toHaveBeenCalled();
  });

  it("says nothing about mail that Asym did not send", async () => {
    databaseSays({
      door: open(),
      apply_event: { attached: false, held: false },
    });

    await expect(
      answerTo(call(delivery({ tags: undefined }, "email.delivered"))),
    ).resolves.toEqual(taken("ignored"));
    expect(argsOf("apply_event")).toMatchObject({ p_event: { marked: false } });
  });

  it("asks Resend to come back while the record of a message can still be written, and then stops", async () => {
    const hold = { attached: false, held: true, duplicate: false };
    const at = (hours: number) => new Date(Date.now() - hours * 3_600_000);

    const event = (hours: number) => ({
      ...delivery(),
      created_at: at(hours).toISOString(),
    });

    databaseSays({ door: [open(), open()], apply_event: [hold, hold] });
    await expect(answerTo(call(event(11)))).resolves.toEqual(
      failed("mail_record_not_found"),
    );
    await expect(answerTo(call(event(13)))).resolves.toEqual(taken("held"));
  });

  it("does not wait for a record that no message could be found by", async () => {
    databaseSays({
      door: open(),
      apply_event: { attached: false, held: true, duplicate: false },
    });

    await expect(
      answerTo(
        call({
          ...delivery({ email_id: undefined }),
          created_at: new Date().toISOString(),
        }),
      ),
    ).resolves.toEqual(taken("held"));
    expect(eventsSaid()).toMatchObject([{ message_id: null, marked: true }]);
  });

  it.each<[string, string, JsonObject, JsonObject, string]>([
    ["22P05", "Asym's own mail", {}, { marked: true }, "held"],
    ["23514", "Asym's own mail", {}, { marked: true }, "held"],
    ["22023", "other mail", { tags: undefined }, {}, "ignored"],
  ])(
    "leaves the words out when the database refuses them with %s for %s",
    async (code, _name, changes, mark, result) => {
      const held = result === "held";

      databaseSays({
        door: open(),
        apply_event: [
          refusal(code),
          { attached: false, held, duplicate: false },
        ],
      });

      await expect(answerTo(call(delivery(changes)))).resolves.toEqual(
        taken(result),
      );
      expect(eventsSaid()[1]).toEqual({
        type: "email.bounced",
        event_id: "msg_1",
        occurred_at: "2026-12-29T12:00:05.000Z",
        ...mark,
      });
      expect(logged()).toContain(code);
      expect(logged()).not.toContain("person.example");
    },
  );

  it.each<[string, Answer[]]>([
    ["is busy", [refusal("40P01", 500)]],
    ["answers something else", [{}]],
    ["refuses even the hold", [refusal("22P05"), refusal("22023")]],
  ])(
    "asks Resend to come back when the database %s",
    async (_name, answers) => {
      databaseSays({ door: open(), apply_event: answers });

      await expect(answerTo(call(delivery()))).resolves.toEqual(
        failed("receiving_failed"),
      );
    },
  );

  it("warns when a suppression could not be written", async () => {
    databaseSays({
      door: open(),
      apply_event: {
        attached: true,
        id: "record_1",
        suppression: "skipped_recipients",
      },
    });

    await expect(answerTo(call(delivery()))).resolves.toEqual(taken("applied"));
    expect(console.warn).toHaveBeenCalledOnce();
  });

  it("turns the call away when the address was closed meanwhile", async () => {
    databaseSays({ door: open(), apply_event: { outcome: "closed" } });

    await expect(answerTo(call(delivery()))).resolves.toEqual(REFUSED);
  });

  it.each<[string, JsonObject]>([
    ["about something else", { type: "contact.created", created_at: "x" }],
    ["without a type", { created_at: "2026-12-29T12:00:05.000Z", data: {} }],
  ])("accepts an event %s and does nothing", async (_name, event) => {
    databaseSays({ door: open() });

    await expect(answerTo(call(event))).resolves.toEqual(taken("ignored"));
    expect(asked()).toEqual(["mail_receiving_door"]);
  });
});

describe("an organization's own signed address: what it gives away", () => {
  it("writes no secret, no address and no name of ours into a log or an answer", async () => {
    const answers: string[] = [];
    handOver.mockRejectedValue(new Error("no ledger for ana@person.example"));

    for (const [says, request] of [
      [
        { door: open(), refused: refusal("57014", 500) },
        call(arrival(), { key: "a stranger" }),
      ],
      [
        { door: open({ id: SECRET, sealed: "x", key_id: "k" }) },
        call(arrival()),
      ],
      [{ door: open(), store: refusal("40P01", 500) }, call(arrival())],
      [
        {
          door: open(),
          store: refusal("22P05"),
          apply_event: refusal("22023"),
        },
        call(arrival()),
      ],
      [
        { door: open(), store: { outcome: "held", duplicate: false } },
        call(arrival()),
      ],
      [
        {
          door: open(),
          store: { outcome: "stored", id: ROW, created: true, again: false },
        },
        call(arrival()),
      ],
      [
        { door: open(), apply_event: { attached: false, held: true } },
        call(delivery()),
      ],
    ] as const) {
      databaseSays(says);
      answers.push((await answerTo(request)).body);
    }

    const said = `${logged()} ${answers.join(" ")}`;

    expect(answers).toHaveLength(7);
    expect(said).not.toMatch(/@|whsec_|A question|No mailbox/u);

    for (const value of [
      KEY,
      ADDRESS,
      SECRET,
      MESSAGE,
      mailCaller.tenantId,
      signed().sealed,
    ]) {
      expect(said).not.toContain(value);
    }
  });

  it("is what the route answers with", async () => {
    databaseSays({ door: { outcome: "closed" } });

    const response = await POST(call(arrival()));

    expect(response.status).toBe(401);
    expect(asked()).toEqual(["mail_receiving_door"]);
  });
});
