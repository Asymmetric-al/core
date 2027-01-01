import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import { serverEnv } from "@asym/env";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import {
  dispatchInboundMessage,
  findInboundMessagesWithoutDispatch,
} from "../../../../packages/api/src/email/inbound-delivery";
import type { ReceivingIngressPorts } from "../../../../packages/api/src/email/receiving/ingress";
import type {
  WorkflowDispatchInput,
  WorkflowDispatchResult,
} from "../../../../packages/api/src/workflows/dispatch";
import { createFakeSupabaseClient } from "../../../../packages/api/tests/fixtures/fake-supabase-client";
import { readRow, readRows } from "../../../fixtures/pg-results";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import {
  changeReceiving,
  domainOf,
  letTimePass,
  MAIL_SERVER,
  newIds,
  qualify,
  receivingStatus,
  sendMail,
} from "./receiving-harness";
import type { Person } from "./receiving-harness";
import {
  arrivalOf,
  callSignedAddress,
  checkWithSigningKey,
  committed,
  databaseTransport,
  newMessage,
  openReceiving,
  removeReceiving,
} from "./receiving-signed-mail";
import { inboundWebhook, transportFailures } from "./wp8b-3-inbound-transport";

vi.hoisted(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://example.supabase.co");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "address-test-client");
  vi.stubEnv("RESEND_WEBHOOK_SECRET", "local-fixture");
  vi.stubEnv("RESEND_API_KEY", "local-fixture");
});

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const taken = (result: string) => ({
  status: 200,
  body: { accepted: true, result },
});

const failed = (code: string, status = 503) => ({
  status,
  body: { accepted: false, code },
});

const REFUSED = failed("call_refused", 401);

const someTime: unknown = expect.any(String);

const deliveryOf = (
  message: string,
  type: string,
  changes: JsonObject = {},
) => ({
  type,
  created_at: new Date().toISOString(),
  data: {
    email_id: message,
    to: ["donor@person.example"],
    tags: { asym_record: "1" },
    ...changes,
  },
});

describe.skipIf(!ADMIN_URL)(
  "AL-1806: a call of Resend at an organization's own signed address (real stack)",
  { timeout: 120_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id = newIds();
    const keys = { ADMIN: "signing fixture one", BRAVO: "signing fixture two" };

    const dispatch =
      vi.fn<(call: WorkflowDispatchInput) => Promise<WorkflowDispatchResult>>();

    const handOver = vi.fn<ReceivingIngressPorts["handOver"]>();
    const own = (name = "help") => `${name}@in.${domainOf(id.TA)}`;
    const today = (name = "help") => `${name}@${domainOf(id.TA)}`;

    const statusOf = async (who: Person) =>
      await committed(db, () => receivingStatus(db, id, who));

    const deliver = async (
      event: JsonObject,
      { key = keys.ADMIN, eventId }: { key?: string; eventId?: string } = {},
    ) => await callSignedAddress(db, id.TA, event, { key, eventId, handOver });

    const messagesOf = async (message: string) => {
      const { rows } = await db.query(
        `select m.id, m.tenant_id, m.received_via_connection as signed, m.from_email, m.subject, m.to_recipients,
                m.cc_recipients, m.payload, m.body_retrieval_status, m.initial_dispatch_request_id as request,
                (select count(*)::int from private.mail_receiving_arrivals as a where a.inbound_email_id = m.id) as arrivals
           from public.email_inbound_messages as m where m.resend_email_id = $1`,
        [message],
      );

      return readRows(rows);
    };

    const requestsFor = async (message: string) => {
      const { rows } = await db.query(
        `select r.id, r.tenant_id, r.idempotency_key, r.status, r.subject_id
           from public.workflow_dispatch_requests as r
           join public.email_inbound_messages as m on m.id::text = r.subject_id
          where m.resend_email_id = $1`,
        [message],
      );

      return readRows(rows);
    };

    const holdsOf = async (
      column: "message_id" | "provider",
      value: string,
    ) => {
      const { rows } = await db.query(
        `select event_type, cause, message_id from private.mail_event_holds
          where ${column === "message_id" ? "message_id = $1" : "provider_event_id like 'receiving/%/' || $1"}`,
        [value],
      );

      return readRows(rows);
    };

    const recordOf = async (message: string) => {
      const { rows } = await db.query(
        `select status, (select array_agg(e.event_type order by e.occurred_at) from public.email_events as e
                          where e.tenant_id = l.tenant_id and e.resend_message_id = l.resend_message_id) as events
           from public.email_send_logs as l where resend_message_id = $1`,
        [message],
      );

      return readRow(rows[0]);
    };

    beforeAll(async () => {
      vi.stubEnv("RESEND_ENCRYPTION_KEY", "fixture-encryption");
      vi.stubEnv("VERCEL_ENV", "");
      vi.stubEnv("VERCEL_TARGET_ENV", "");
      await db.connect();
      await committed(db, async () => {
        await qualify(db, MAIL_SERVER);
        await openReceiving(db, id, keys);
      });
    });

    beforeEach(() => {
      vi.spyOn(serverEnv, "RESEND_RECEIVING_ENABLED", "get").mockReturnValue(
        true,
      );
      vi.stubGlobal("fetch", databaseTransport);
      dispatch.mockReset().mockResolvedValue({
        dispatched: true,
        eventIds: ["accepted"],
        error: null,
      });
      handOver
        .mockReset()
        .mockImplementation((client, tenant, row, email) =>
          dispatchInboundMessage(client, tenant, row, email, dispatch),
        );

      for (const level of ["error", "warn"] as const) {
        vi.spyOn(console, level).mockReturnValue();
      }
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();

      if (transportFailures.length > 0) {
        throw new AggregateError(
          transportFailures.splice(0),
          "Unexpected requests to the database",
        );
      }
    });

    afterAll(async () => {
      vi.unstubAllEnvs();

      await removeReceiving(db, [id]);
      await db.end();
    });

    it("stores the message for the organization of the address, and asks for the work once however often Resend calls", async () => {
      const message = newMessage();
      const event = arrivalOf(message, [own()], { tenant_id: id.TB });
      const eventId = `msg_${randomUUID()}`;

      await expect(deliver(event, { eventId })).resolves.toEqual(
        taken("stored"),
      );
      await expect(deliver(event, { eventId })).resolves.toEqual(
        taken("stored"),
      );
      await expect(deliver(event)).resolves.toEqual(taken("stored"));

      const [row, ...more] = await messagesOf(message);
      expect(more).toEqual([]);
      expect(row).toMatchObject({
        tenant_id: id.TA,
        signed: true,
        from_email: "ana@person.example",
        subject: "A question",
        to_recipients: [own()],
        cc_recipients: ["bo@person.example"],
        payload: { received_for: [own()] },
        body_retrieval_status: "pending",
        arrivals: 1,
      });
      await expect(requestsFor(message)).resolves.toEqual([
        {
          id: row?.request,
          tenant_id: id.TA,
          idempotency_key: `inbound-email/${message}`,
          status: "dispatched",
          subject_id: row?.id,
        },
      ]);
      expect(dispatch).toHaveBeenCalledOnce();
    });

    it("stores one message for calls that come in at the same moment", async () => {
      const message = newMessage();
      const event = arrivalOf(message, [own()]);

      await expect(
        Promise.all(Array.from({ length: 4 }, () => deliver(event))),
      ).resolves.toEqual(Array.from({ length: 4 }, () => taken("stored")));
      await expect(messagesOf(message)).resolves.toHaveLength(1);
      await expect(requestsFor(message)).resolves.toMatchObject([
        { status: "dispatched" },
      ]);
      expect(dispatch).toHaveBeenCalledOnce();
    });

    it("asks Resend to come again when the work was not recorded, and then records it", async () => {
      const message = newMessage();
      const event = arrivalOf(message, [own()]);
      handOver.mockRejectedValueOnce(new Error("the ledger is away"));

      await expect(deliver(event)).resolves.toEqual(
        failed("workflow_dispatch_unrecorded"),
      );
      await expect(messagesOf(message)).resolves.toMatchObject([
        { request: null },
      ]);

      await expect(deliver(event)).resolves.toEqual(taken("stored"));
      await expect(requestsFor(message)).resolves.toHaveLength(1);
    });

    it("keeps the mail of a suspended organization, and the regular scan finds it once the organization is back", async () => {
      const message = newMessage();

      const becomes = (status: string) =>
        db.query("update public.tenants set status = $2 where id = $1", [
          id.TA,
          status,
        ]);

      const waiting = async () =>
        (
          await findInboundMessagesWithoutDispatch(
            createFakeSupabaseClient(databaseTransport),
            500,
          )
        ).map((row) => row.resend_email_id);

      await becomes("suspended");

      try {
        await expect(deliver(arrivalOf(message, [own()]))).resolves.toEqual(
          taken("stored"),
        );
        expect(dispatch).not.toHaveBeenCalled();
        await expect(waiting()).resolves.not.toContain(message);
      } finally {
        await becomes("active");
      }

      await expect(waiting()).resolves.toContain(message);
    });

    it("turns a stranger away, stores nothing and notes when", async () => {
      const message = newMessage();

      await expect(
        deliver(arrivalOf(message, [own()]), { key: "a stranger" }),
      ).resolves.toEqual(REFUSED);
      await expect(
        deliver(arrivalOf(message, [own()]), { key: keys.BRAVO }),
      ).resolves.toEqual(REFUSED);
      await expect(messagesOf(message)).resolves.toEqual([]);
      await expect(statusOf("ADMIN")).resolves.toMatchObject({
        last_refused_at: someTime,
      });
      await expect(statusOf("BRAVO")).resolves.toMatchObject({
        last_refused_at: null,
      });
    });

    it("puts mail for another organization on hold, and stores nothing there", async () => {
      const message = newMessage();

      await expect(
        deliver(arrivalOf(message, [`help@in.${domainOf(id.TB)}`])),
      ).resolves.toEqual(taken("held"));
      await expect(messagesOf(message)).resolves.toEqual([]);
      await expect(holdsOf("message_id", message)).resolves.toMatchObject([
        { cause: "inbound_other_organization" },
      ]);
      expect(dispatch).not.toHaveBeenCalled();
    });

    it("keeps an arrival it cannot read on hold, without what it says", async () => {
      const eventId = `msg_${randomUUID()}`;

      await expect(
        deliver(arrivalOf("not a message id", [own()]), { eventId }),
      ).resolves.toEqual(taken("held"));
      await expect(holdsOf("provider", eventId)).resolves.toEqual([
        { event_type: "email.received", cause: "no_message", message_id: null },
      ]);
    });

    it.each<[string, JsonObject]>([
      ["characters that no database takes", { subject: "A\0 question \uD800" }],
      [
        "very long words",
        {
          from: `${"a".repeat(6000)}@person.example`,
          subject: "x".repeat(6000),
        },
      ],
      [
        "a thousand recipients",
        {
          cc: Array.from(
            { length: 1000 },
            (_, n) => `reader${n}@person.example`,
          ),
        },
      ],
    ])("stores a message with %s", async (_name, changes) => {
      const message = newMessage();

      await expect(
        deliver(arrivalOf(message, [own()], changes)),
      ).resolves.toEqual(taken("stored"));
      await expect(messagesOf(message)).resolves.toHaveLength(1);
    });

    it("counts what Resend says about sent mail for the record of this organization", async () => {
      const message = await sendMail(db, id.TA);
      const address = `gone-${randomUUID()}@person.example`;
      await db.query(
        "update public.email_send_logs set recipient_count = 1 where resend_message_id = $1",
        [message],
      );

      const bounced = deliveryOf(message, "email.bounced", {
        to: [address],
        bounce: {
          type: "Permanent",
          subType: "General",
          message: `No mailbox\0 for ${address}`,
        },
      });

      await expect(deliver(bounced)).resolves.toEqual(taken("applied"));
      await expect(recordOf(message)).resolves.toEqual({
        status: "bounced",
        events: ["email.bounced"],
      });

      const { rows } = await db.query(
        "select tenant_id, suppression_type, reason from public.email_suppressions where email = $1",
        [address],
      );

      expect(rows).toMatchObject([
        { tenant_id: id.TA, suppression_type: "bounce" },
      ]);
      expect(JSON.stringify(rows)).not.toContain(address);
    });

    it("asks Resend to come again while the record of a message is still being written", async () => {
      const message = `sent_${randomUUID()}`;
      const event = deliveryOf(message, "email.delivered");
      const eventId = `msg_${randomUUID()}`;

      await expect(deliver(event, { eventId })).resolves.toEqual(
        failed("mail_record_not_found"),
      );
      await expect(holdsOf("provider", eventId)).resolves.toMatchObject([
        { cause: "no_record" },
      ]);

      const recorded = await sendMail(db, id.TA);
      await db.query(
        "update public.email_send_logs set resend_message_id = $2 where resend_message_id = $1",
        [recorded, message],
      );

      await expect(deliver(event, { eventId })).resolves.toEqual(
        taken("applied"),
      );
      await expect(holdsOf("provider", eventId)).resolves.toEqual([]);
      await expect(recordOf(message)).resolves.toMatchObject({
        events: ["email.delivered"],
      });
    });

    it("keeps nothing about mail that did not go out through Asym, and says nothing about another organization's", async () => {
      const eventId = `msg_${randomUUID()}`;

      await expect(
        deliver(
          deliveryOf(`sent_${randomUUID()}`, "email.delivered", { tags: {} }),
          { eventId },
        ),
      ).resolves.toEqual(taken("ignored"));
      await expect(holdsOf("provider", eventId)).resolves.toEqual([]);

      const theirs = await sendMail(db, id.TB);

      await expect(
        deliver(deliveryOf(theirs, "email.bounced")),
      ).resolves.toEqual(failed("mail_record_not_found"));
      await expect(recordOf(theirs)).resolves.toEqual({
        status: "sent",
        events: null,
      });
    });

    it.each([
      {
        first: "the signed address",
        signed: true,
        answers: ["stored", 200],
      },
      {
        first: "the shared address",
        signed: false,
        answers: [200, "stored"],
      },
    ])(
      "asks for the work once when a message comes in at both addresses, $first first",
      async ({ signed, answers }) => {
        const message = newMessage();

        const atSharedAddress = async () => {
          const response = await inboundWebhook(
            {
              email: message,
              recipient: today(),
              event: `msg_${randomUUID()}`,
            },
            dispatch,
          );

          return response.status;
        };

        const atSignedAddress = async () => {
          const { body } = await deliver(arrivalOf(message, [today()]));

          return body.result;
        };

        const [first, second] = signed
          ? [atSignedAddress, atSharedAddress]
          : [atSharedAddress, atSignedAddress];

        expect([await first(), await second()]).toEqual(answers);
        await expect(messagesOf(message)).resolves.toMatchObject([
          { tenant_id: id.TA, signed },
        ]);
        await expect(requestsFor(message)).resolves.toHaveLength(1);
        expect(dispatch).toHaveBeenCalledOnce();
      },
    );

    it("takes the old and the new signature for a day, and then only the new one", async () => {
      const newer = "signing fixture three";
      await committed(db, () => checkWithSigningKey(db, id, newer));

      for (const key of [keys.ADMIN, newer]) {
        await expect(
          deliver(arrivalOf(newMessage(), [own()]), { key }),
        ).resolves.toEqual(taken("stored"));
      }

      await letTimePass(db, id.TA, "25 hours");

      await expect(deliver(arrivalOf(newMessage(), [own()]))).resolves.toEqual(
        REFUSED,
      );
      await expect(
        deliver(arrivalOf(newMessage(), [own()]), { key: newer }),
      ).resolves.toEqual(taken("stored"));

      await expect(
        committed(db, () => changeReceiving(db, id, "stop_secrets")),
      ).resolves.toEqual({ outcome: "changed" });
      await expect(
        deliver(arrivalOf(newMessage(), [own()]), { key: newer }),
      ).resolves.toEqual(REFUSED);
    });
  },
);
