import type { JsonObject } from "@asym/database/types";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import type { QueryResult } from "pg";
import {
  afterAll,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { openMailReplay } from "./wp8b-mail-migration-replay";
import { runMailPart } from "../../../../packages/api/src/email/mail-part";
import { sendPriorBuildReceipt } from "./wp8b-3-legacy-receipt-fixture";
import {
  accepted,
  ADMIN_URL,
  IN_MIGRATE_JOB,
  receiptClient,
  registerMailGuard,
  MAIL_PART_WAIT_MS,
  giftReceipt,
  holdMailPart,
  mailDeps,
  mailSide,
  provider,
  recordsOf,
  releaseMailPart,
  removeMailSides,
  historicalReceiptClient,
  serviceClient,
} from "./wp8b-3-p3-harness";
import type { MailSide } from "./wp8b-3-p3-harness";
import {
  readBoolean,
  readCommand,
  readInteger,
  readRow,
  readRows,
  readText,
} from "./postgres-result";

registerMailGuard();

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job supplies its database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

function outcomeFixtures(db: Client, url: string) {
  const sides: MailSide[] = [];

  const side = async () => {
    const s = await mailSide(db, "EventOutcome");
    sides.push(s);

    return s;
  };

  const inboundAddress = async (owner: MailSide) => {
    const domain = `${owner.tenant}.example.test`;
    const email = `help@${domain}`;
    await db.query(
      "INSERT INTO public.tenant_email_settings(tenant_id,is_connected,default_from_email,inbound_domain_proven) VALUES($1,true,$2,$3)",
      [owner.tenant, email, domain],
    );

    return email;
  };

  const send = (s: MailSide, p: ReturnType<typeof provider>) =>
    sendPriorBuildReceipt({
      supabaseAdmin: receiptClient(
        url === ADMIN_URL
          ? serviceClient(url)
          : historicalReceiptClient(url, db),
      ),
      tenantId: s.tenant,
      stagedGiftId: s.gift,
      mail: mailDeps(url, p.send),
    });

  const apply = async (event: JsonObject, connection = db) => {
    const answer = await connection.query(
      "SELECT public.mail_delivery_apply_event($1::jsonb) AS result",
      [JSON.stringify(event)],
    );

    return readRow(readRow(answer.rows[0]).result);
  };

  const event = (
    type: string,
    message: string,
    second: number,
    fields: JsonObject = {},
  ) => ({
    event_id: randomUUID(),
    type,
    message_id: message,
    occurred_at: new Date(Date.UTC(2026, 0, 1, 0, 0, second)).toISOString(),
    ...fields,
  });

  const receipt = async () => {
    const s = await side();
    const p = provider();
    await send(s, p);
    expect(p.calls).toHaveLength(1);
    const [log] = await recordsOf(db, s.tenant);
    expect(log?.status).toBe("sent");

    const { id, resend_message_id } = readRow(log);

    return { s, p, id, message: String(resend_message_id) };
  };

  return { sides, side, inboundAddress, send, apply, event, receipt };
}

describe.skipIf(!ADMIN_URL)("mail event outcomes on PostgreSQL", () => {
  const db = new Client({ connectionString: ADMIN_URL });

  const { sides, side, inboundAddress, send, apply, event, receipt } =
    outcomeFixtures(db, ADMIN_URL);

  beforeAll(async () => {
    await db.connect();
    await holdMailPart(db);
  }, MAIL_PART_WAIT_MS);

  afterAll(async () => {
    try {
      await db.query(
        "DELETE FROM public.tenant_email_settings WHERE tenant_id=ANY($1::uuid[])",
        [sides.map((s) => s.tenant)],
      );
      await removeMailSides(db, sides);
    } finally {
      try {
        await releaseMailPart(db);
      } finally {
        await db.end();
      }
    }
  });

  it.each(["email.delivered", "email.opened", "email.clicked"])(
    "%s restores a failed receipt; acceptance and delay leave it failed",
    async (proof) => {
      const { s, id, message } = await receipt();

      const failure = event("email.failed", message, 2, {
        failure_reason: "reached_daily_quota",
      });

      await apply(failure);
      await apply(event("email.sent", message, 3));
      await apply(event("email.delivery_delayed", message, 4));
      await apply(event(proof, message, 1));
      await expect(recordsOf(db, s.tenant)).resolves.toEqual([
        expect.objectContaining({
          id,
          status: "failed",
          error_code: "email.failed",
          error_message: "reached_daily_quota",
        }),
      ]);
      await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
        receipt_status: "failed",
        receipt_send_log_id: id,
        last_error_code: "email.failed",
      });
      await apply(event(proof, message, 5));
      await apply(failure);
      await expect(recordsOf(db, s.tenant)).resolves.toEqual([
        expect.objectContaining({
          id,
          status: "sent",
          error_code: null,
          error_message: null,
        }),
      ]);
      await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
        receipt_status: "sent",
        receipt_send_log_id: id,
        last_error_code: null,
      });
    },
  );

  it.each([
    "mailbox refused the message",
    "HasUppercase",
    "z".repeat(65),
    true,
  ])(
    "discards a failure reason outside the token contract (%s)",
    async (reason) => {
      const { s, message } = await receipt();
      await apply(
        event("email.failed", message, 1, { failure_reason: reason }),
      );
      expect((await recordsOf(db, s.tenant))[0]).toMatchObject({
        status: "failed",
        error_message: null,
      });
      await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
        receipt_status: "failed",
        last_error_message: null,
      });

      const saved = await db.query(
        "SELECT raw_event,bounce_reason FROM public.email_events WHERE resend_message_id=$1",
        [message],
      );

      expect(saved.rows).toEqual([{ raw_event: {}, bounce_reason: null }]);
    },
  );

  it.each([
    ["email.bounced", "bounced"],
    ["email.complained", "complained"],
  ] as const)(
    "keeps %s stronger than a failure or later delivery",
    async (type, status) => {
      const { s, message } = await receipt();
      await apply(event(type, message, 1));
      await apply(
        event("email.failed", message, 2, { failure_reason: "quota" }),
      );
      await apply(event("email.delivered", message, 3));
      expect((await recordsOf(db, s.tenant))[0]).toMatchObject({
        status,
        error_code: type,
      });
    },
  );

  it("stores scheduled and unknown event types without changing delivery or gift", async () => {
    const { s, message } = await receipt();

    const logs = await recordsOf(db, s.tenant);
    const gift = await giftReceipt(db, s.gift);

    for (const type of ["email.scheduled", "email.future_status"]) {
      await apply(event(type, message, 2));
    }

    await expect(recordsOf(db, s.tenant)).resolves.toEqual(logs);
    await expect(giftReceipt(db, s.gift)).resolves.toEqual(gift);

    const stored = await db.query(
      "SELECT event_type FROM public.email_events WHERE tenant_id=$1 AND resend_message_id=$2 ORDER BY event_type",
      [s.tenant, message],
    );

    expect(stored.rows.map((r) => readRow(r).event_type)).toEqual([
      "email.future_status",
      "email.scheduled",
    ]);
  });

  it("retries a failed receipt only on staff action and preserves its accepted successor", async () => {
    const { s, id, message } = await receipt();

    const failure = event("email.failed", message, 1, {
      failure_reason: "domain_not_verified",
    });

    await apply(failure);
    const retry = provider();
    await runMailPart({
      supabaseAdmin: serviceClient(ADMIN_URL),
      deps: mailDeps(ADMIN_URL, retry.send),
    });

    const callsForGift = () =>
      retry.calls.filter(({ options }) =>
        options.idempotencyKey?.includes(s.tenant),
      );

    expect(callsForGift()).toHaveLength(0);
    await Promise.all([send(s, retry), send(s, retry)]);
    expect(callsForGift()).toHaveLength(1);
    const logs = await recordsOf(db, s.tenant);
    const successor = logs.find((row) => row.resend_of === id);
    expect(logs).toHaveLength(2);
    expect(successor).toMatchObject({ status: "sent" });
    await apply(failure);
    await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
      receipt_status: "sent",
      receipt_send_log_id: readRow(successor).id,
    });
  });

  it("keeps a failed successor current when its parent gets a late proof", async () => {
    const { s, message, id } = await receipt();
    await apply(event("email.failed", message, 1));
    const retry = provider();
    await send(s, retry);

    const successor = readRow(
      (await recordsOf(db, s.tenant)).find((row) => row.resend_of === id),
    );

    await apply(
      event("email.failed", String(successor.resend_message_id), 2, {
        failure_reason: "quota",
      }),
    );
    const before = await giftReceipt(db, s.gift);
    expect(before).toMatchObject({
      receipt_send_log_id: successor.id,
      receipt_status: "failed",
      last_error_message: "quota",
    });
    await apply(event("email.delivered", message, 3));
    expect(
      (await recordsOf(db, s.tenant)).find((row) => row.id === id)?.status,
    ).toBe("sent");
    await expect(giftReceipt(db, s.gift)).resolves.toEqual(before);
  });

  it("projects a delivery before a bounce in every arrival order", async () => {
    for (const order of [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ]) {
      const { s, message, id } = await receipt();

      const events = [
        event("email.failed", message, 1),
        event("email.delivered", message, 2),
        event("email.bounced", message, 3),
      ];

      for (const index of order) {
        const notification = events[index];
        assert.isDefined(notification);
        await apply(notification);
      }

      expect((await recordsOf(db, s.tenant))[0]?.status).toBe("bounced");
      expect
        .soft(await giftReceipt(db, s.gift), order.join(","))
        .toMatchObject({
          receipt_send_log_id: id,
          receipt_status: "sent",
          last_error_code: null,
          last_error_message: null,
        });
    }
  });

  it.each(["failure-first", "bounce-first"])(
    "retains the selected failure reason after a bounce in %s order",
    async (order) => {
      const { s, message } = await receipt();

      const failure = event("email.failed", message, 1, {
        failure_reason: "domain_not_verified",
      });

      const bounce = event("email.bounced", message, 2);

      for (const item of order === "failure-first"
        ? [failure, bounce]
        : [bounce, failure]) {
        await apply(item);
      }

      await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
        receipt_status: "failed",
        last_error_code: "email.failed",
        last_error_message: "domain_not_verified",
      });
      expect((await recordsOf(db, s.tenant))[0]?.status).toBe("bounced");
    },
  );

  it("restores a displaced failure reason when a terminal bounce is reported out of provider order", async () => {
    const { s, message } = await receipt();
    await apply(event("email.failed", message, 1, { failure_reason: "quota" }));
    await apply(event("email.delivered", message, 3));
    expect((await giftReceipt(db, s.gift)).receipt_status).toBe("sent");
    await apply(event("email.bounced", message, 2));
    await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
      receipt_status: "failed",
      last_error_message: "quota",
    });
  });

  it("does not borrow a failure reason from a different event at the same provider instant", async () => {
    const { s, message } = await receipt();

    const winner = {
      ...event("email.failed", message, 1, { failure_reason: "quota" }),
      event_id: `a-${message}`,
    };

    const other = {
      ...event("email.failed", message, 1, {
        failure_reason: "domain_not_verified",
      }),
      event_id: `z-${message}`,
    };

    await apply(winner);
    expect(
      (
        await db.query(
          "UPDATE public.email_events SET failure_reason=NULL WHERE tenant_id=$1 AND resend_event_id=$2 RETURNING id",
          [s.tenant, winner.event_id],
        )
      ).rowCount,
    ).toBe(1);
    await apply(other);
    expect((await recordsOf(db, s.tenant))[0]?.error_message).toBeNull();
    await apply(winner);
    expect((await recordsOf(db, s.tenant))[0]?.error_message).toBe("quota");
  });

  it("keeps a historical failure reason on exact replay and clears it for a later failure with no usable reason", async () => {
    const { s, message } = await receipt();

    const previous = event("email.failed", message, 1, {
      failure_reason: "quota",
    });

    await apply(previous);
    expect(
      (
        await db.query(
          "UPDATE public.email_events SET failure_reason=NULL WHERE resend_event_id=$1 RETURNING id",
          [previous.event_id],
        )
      ).rowCount,
    ).toBe(1);

    const read = async () =>
      readRows(
        (
          await db.query(
            "SELECT l.error_message,g.last_error_message,l.xmin::text AS delivery,g.xmin::text AS gift FROM public.email_send_logs l JOIN public.staged_gifts g ON g.id=l.staged_gift_id WHERE l.resend_message_id=$1",
            [message],
          )
        ).rows,
      );

    const before = await read();
    expect(readRow(before[0]).error_message).toBe("quota");
    await apply(previous);
    await expect(read()).resolves.toEqual(before);
    await apply(
      event("email.failed", message, 2, { failure_reason: "not a token" }),
    );
    expect((await recordsOf(db, s.tenant))[0]?.error_message).toBeNull();
    expect((await giftReceipt(db, s.gift)).last_error_message).toBeNull();
  });

  it.each(["old-first", "new-first"])(
    "selects the latest provider failure reason in %s order",
    async (order) => {
      const { s, message } = await receipt();

      const old = event("email.failed", message, 1, {
        failure_reason: "quota",
        raw_event: { fixture: "first" },
      });

      const fresh = event("email.failed", message, 2, {
        failure_reason: "domain_not_verified",
        raw_event: { fixture: "second" },
      });

      for (const item of order === "old-first" ? [old, fresh] : [fresh, old]) {
        await apply(item);
      }

      const versions = async () =>
        readRows(
          (
            await db.query(
              "SELECT l.xmin::text AS delivery,g.xmin::text AS gift FROM public.email_send_logs l JOIN public.staged_gifts g ON g.id=l.staged_gift_id WHERE l.resend_message_id=$1",
              [message],
            )
          ).rows,
        );

      const before = await versions();
      await apply(fresh);
      await expect(versions()).resolves.toEqual(before);
      expect((await recordsOf(db, s.tenant))[0]?.error_message).toBe(
        "domain_not_verified",
      );
      expect((await giftReceipt(db, s.gift)).last_error_message).toBe(
        "domain_not_verified",
      );
      expect(
        (
          await db.query(
            "SELECT raw_event,failure_reason FROM public.email_events WHERE resend_message_id=$1 ORDER BY occurred_at",
            [message],
          )
        ).rows,
      ).toEqual([
        { raw_event: {}, failure_reason: "quota" },
        { raw_event: {}, failure_reason: "domain_not_verified" },
      ]);
    },
  );

  it.each(["open", "repair"])(
    "keeps a failed gift on a bounced receipt %s without a send",
    async (path) => {
      const { s, message, id } = await receipt();
      await apply(
        event("email.failed", message, 1, { failure_reason: "quota" }),
      );
      await apply(event("email.bounced", message, 2));
      const before = await giftReceipt(db, s.gift);
      expect(before).toMatchObject({
        receipt_status: "failed",
        receipt_send_log_id: id,
        last_error_code: "email.failed",
      });
      const transport = provider();

      await (path === "open"
        ? send(s, transport)
        : db.query(
            "SELECT public.mail_delivery_repair_anchored($1,$2,'receipt',$2)",
            [s.tenant, s.gift],
          ));

      expect(transport.calls).toHaveLength(0);
      await expect(giftReceipt(db, s.gift)).resolves.toEqual(before);
    },
  );

  it.each([true, false])(
    "delivery wins a timestamp tie (failure first: %s)",
    async (failureFirst) => {
      const { s, id, message } = await receipt();

      const failure = event("email.failed", message, 1);
      const proof = event("email.delivered", message, 1);

      for (const e of failureFirst ? [failure, proof] : [proof, failure]) {
        await apply(e);
      }

      expect((await recordsOf(db, s.tenant))[0]).toMatchObject({
        status: "sent",
        error_code: null,
      });
      await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
        receipt_status: "sent",
        receipt_send_log_id: id,
        last_error_code: null,
      });
    },
  );

  it("an owner replay keeps the conflict hold until that very event is repaired", async () => {
    const owner = await side();
    const other = await side();

    const message = randomUUID();
    const first = randomUUID();
    const conflict = randomUUID();

    const recipient = await inboundAddress(owner);

    const store = async (tenant: string, id: string) =>
      readRow(
        readRow(
          (
            await db.query(
              "SELECT public.mail_inbound_store($1::jsonb) AS answer",
              [
                JSON.stringify({
                  tenant_id: tenant,
                  to_recipients: [recipient],
                  resend_email_id: message,
                  event_id: id,
                }),
              ],
            )
          ).rows[0],
        ).answer,
      );

    const holds = async () =>
      readRows(
        (
          await db.query(
            "SELECT provider_event_id,cause FROM private.mail_event_holds WHERE message_id=$1",
            [message],
          )
        ).rows,
      );

    try {
      await expect(store(owner.tenant, first)).resolves.toMatchObject({
        stored: true,
        created: true,
      });
      await expect(store(other.tenant, conflict)).resolves.toMatchObject({
        held: true,
        cause: "inbound_other_organization",
      });
      await store(owner.tenant, first);
      await expect(holds()).resolves.toEqual([
        { provider_event_id: conflict, cause: "inbound_other_organization" },
      ]);
      await expect(store(owner.tenant, conflict)).resolves.toMatchObject({
        stored: true,
        created: false,
      });
      await expect(holds()).resolves.toEqual([]);
    } finally {
      await db.query(
        "DELETE FROM private.mail_event_holds WHERE message_id=$1",
        [message],
      );
      await db.query(
        "DELETE FROM public.email_inbound_messages WHERE resend_email_id=$1",
        [message],
      );
    }
  });

  it("requires the same event type for a legacy ID in attached events and holds", async () => {
    const { s, message } = await receipt();

    const legacy = randomUUID();
    const current = randomUUID();

    await apply(event("email.scheduled", message, 1, { event_id: legacy }));

    const delivered = event("email.delivered", message, 2, {
      event_id: current,
      legacy_event_id: legacy,
    });

    await expect(apply(delivered)).resolves.toMatchObject({
      attached: true,
      duplicate: false,
    });
    await expect(apply(delivered)).resolves.toMatchObject({
      attached: true,
      duplicate: true,
    });
    await expect(
      apply(event("email.scheduled", message, 3, { legacy_event_id: legacy })),
    ).resolves.toMatchObject({ duplicate: true });

    const events = await db.query(
      "SELECT event_type FROM public.email_events WHERE tenant_id=$1 AND resend_message_id=$2 ORDER BY event_type",
      [s.tenant, message],
    );

    expect(events.rows.map((row) => readRow(row).event_type)).toEqual([
      "email.delivered",
      "email.scheduled",
    ]);

    const missing = randomUUID();
    const heldId = randomUUID();
    const newId = randomUUID();

    try {
      await apply(event("email.opened", missing, 1, { event_id: heldId }));

      const click = event("email.clicked", missing, 2, {
        event_id: newId,
        legacy_event_id: heldId,
      });

      await expect(apply(click)).resolves.toMatchObject({
        held: true,
        duplicate: false,
      });
      await expect(apply(click)).resolves.toMatchObject({
        held: true,
        duplicate: true,
      });
      await expect(
        apply(event("email.opened", missing, 3, { legacy_event_id: heldId })),
      ).resolves.toMatchObject({ held: true, duplicate: true });
      const nextGift = await side();
      await send(nextGift, provider([{ ...accepted(), messageId: missing }]));
      await apply(click);

      const remaining = await db.query(
        "SELECT provider_event_id FROM private.mail_event_holds WHERE message_id=$1",
        [missing],
      );

      expect(remaining.rows).toEqual([{ provider_event_id: heldId }]);
      await apply(
        event("email.opened", missing, 5, { legacy_event_id: heldId }),
      );
      expect(
        (
          await db.query(
            "SELECT id FROM private.mail_event_holds WHERE message_id=$1",
            [missing],
          )
        ).rows,
      ).toEqual([]);
    } finally {
      await db.query(
        "DELETE FROM private.mail_event_holds WHERE message_id=$1",
        [missing],
      );
    }
  });

  it("keeps a different legacy event type through an inbound conflict and its repair", async () => {
    const owner = await side();
    const other = await side();
    const message = randomUUID();
    const legacy = randomUUID();
    const current = randomUUID();

    const recipient = await inboundAddress(owner);

    const store = async (tenant: string, id: string, older?: string) =>
      readCommand(
        (
          await db.query("SELECT public.mail_inbound_store($1::jsonb) AS r", [
            JSON.stringify({
              tenant_id: tenant,
              to_recipients: [recipient],
              resend_email_id: message,
              event_id: id,
              legacy_event_id: older,
            }),
          ])
        ).rows[0],
      );

    try {
      await store(owner.tenant, randomUUID());
      await apply(event("email.clicked", message, 1, { event_id: legacy }));
      await expect(store(other.tenant, current, legacy)).resolves.toMatchObject(
        {
          held: true,
          duplicate: false,
        },
      );
      await expect(store(owner.tenant, current, legacy)).resolves.toMatchObject(
        {
          stored: true,
        },
      );

      const holds = await db.query(
        "SELECT provider_event_id,event_type FROM private.mail_event_holds WHERE message_id=$1",
        [message],
      );

      expect(holds.rows).toEqual([
        { provider_event_id: legacy, event_type: "email.clicked" },
      ]);
    } finally {
      await db.query(
        "DELETE FROM private.mail_event_holds WHERE message_id=$1",
        [message],
      );
      await db.query(
        "DELETE FROM public.email_inbound_messages WHERE resend_email_id=$1",
        [message],
      );
    }
  });

  it("stores inbound mail after the earlier hold of the same signed event commits", async () => {
    const owner = await side();
    const message = randomUUID();
    const id = randomUUID();
    const domain = `${owner.tenant}.example.test`;

    await db.query(
      "INSERT INTO public.tenant_email_settings(tenant_id,is_connected,default_from_email,inbound_domain_proven) VALUES($1,true,$2,$3)",
      [owner.tenant, `help@${domain}`, domain],
    );

    const a = new Client({ connectionString: ADMIN_URL });
    const b = new Client({ connectionString: ADMIN_URL });

    let storing: Promise<QueryResult> | undefined;

    try {
      await a.connect();
      await b.connect();

      const pid = readInteger(
        readRow((await b.query("SELECT pg_backend_pid() pid")).rows[0]).pid,
      );

      const holder = readInteger(
        readRow((await a.query("SELECT pg_backend_pid() pid")).rows[0]).pid,
      );

      await a.query("BEGIN");
      await expect(
        apply(
          event("email.received", message, 1, {
            event_id: id,
            hold_cause: "inbound_no_organization",
          }),
          a,
        ),
      ).resolves.toMatchObject({ held: true });
      storing = b.query("SELECT public.mail_inbound_store($1) AS answer", [
        JSON.stringify({
          tenant_id: owner.tenant,
          resend_email_id: message,
          event_id: id,
          to_recipients: [`help@${domain}`],
        }),
      ]);

      let blocked = false;
      let done = false;

      storing = storing.finally(() => {
        done = true;
      });
      storing.catch(() => undefined);

      for (let i = 0; i < 100; i++) {
        if (done) {
          break;
        }

        blocked = readBoolean(
          readRow(
            (
              await db.query("SELECT $1=ANY(pg_blocking_pids($2)) AS blocked", [
                holder,
                pid,
              ])
            ).rows[0],
          ).blocked,
        );

        if (blocked) {
          break;
        }

        await new Promise((resolve) => {
          setTimeout(resolve, 10);
        });
      }

      await a.query("COMMIT");
      expect(readRow((await storing).rows[0]).answer).toMatchObject({
        stored: true,
        tenant_id: owner.tenant,
      });
      expect(
        (
          await db.query(
            "SELECT id FROM private.mail_event_holds WHERE provider_event_id=$1",
            [id],
          )
        ).rows,
      ).toEqual([]);
      expect(blocked).toBe(true);
    } finally {
      await a.query("ROLLBACK").catch(() => undefined);
      await storing?.catch(() => undefined);
      await a.end();
      await b.end();
      await db.query(
        "DELETE FROM private.mail_event_holds WHERE provider_event_id=$1",
        [id],
      );
      await db.query(
        "DELETE FROM public.email_inbound_messages WHERE resend_email_id=$1",
        [message],
      );
      await db.query(
        "DELETE FROM public.tenant_email_settings WHERE tenant_id=$1",
        [owner.tenant],
      );
    }
  });

  it("attaches a redelivery after an uncommitted hold for the same event", async () => {
    const s = await side();
    const ack = accepted();
    const message = String(ack.messageId);

    const entered = Promise.withResolvers<undefined>();
    const release = Promise.withResolvers<undefined>();

    const p = provider([
      async () => {
        entered.resolve(undefined);
        await release.promise;

        return ack;
      },
    ]);

    const a = new Client({ connectionString: ADMIN_URL });
    const b = new Client({ connectionString: ADMIN_URL });

    const notification = event("email.delivered", message, 1);
    let sending: ReturnType<typeof send> | undefined;
    let attaching: ReturnType<typeof apply> | undefined;

    try {
      await a.connect();
      await b.connect();

      const aPid = readInteger(
        readRow((await a.query("SELECT pg_backend_pid() AS pid")).rows[0]).pid,
      );

      const bPid = readInteger(
        readRow((await b.query("SELECT pg_backend_pid() AS pid")).rows[0]).pid,
      );

      await a.query("BEGIN");
      sending = send(s, p);
      await Promise.race([
        entered.promise,
        sending.then(() => {
          throw new Error("Receipt finished before the provider accepted");
        }),
      ]);
      await expect(apply(notification, a)).resolves.toMatchObject({
        held: true,
      });
      release.resolve(undefined);
      await sending;
      let finished = false;
      attaching = apply(notification, b).finally(() => {
        finished = true;
      });
      attaching.catch(() => undefined);
      let blocked = false;

      for (let i = 0; i < 120; i++) {
        if (finished) {
          break;
        }

        const r = await db.query(
          "SELECT $1 = ANY(pg_blocking_pids($2)) AS blocked",
          [aPid, bPid],
        );

        if (readBoolean(readRow(r.rows[0]).blocked)) {
          blocked = true;
          break;
        }

        await new Promise((resolve) => {
          setTimeout(resolve, 25);
        });
      }

      await db.query("BEGIN");

      try {
        const lock = await db.query(
          "SELECT pg_try_advisory_xact_lock(hashtextextended('asym-mail-provider-event:' || $1, 0)) AS acquired",
          [notification.event_id],
        );

        expect(readRow(lock.rows[0]).acquired).toBe(false);

        const unlockedRecord = await db.query(
          "SELECT id FROM public.email_send_logs WHERE resend_message_id = $1 FOR UPDATE NOWAIT",
          [message],
        );

        expect(unlockedRecord.rows).toHaveLength(1);
      } finally {
        await db.query("ROLLBACK");
      }

      await a.query("COMMIT");
      await expect(attaching).resolves.toMatchObject({
        attached: true,
        held: false,
      });
      expect(
        (
          await db.query(
            "SELECT id FROM private.mail_event_holds WHERE provider_event_id=$1",
            [notification.event_id],
          )
        ).rows,
      ).toEqual([]);
      expect(
        (
          await db.query(
            "SELECT id FROM public.email_events WHERE tenant_id=$1 AND resend_event_id=$2",
            [s.tenant, notification.event_id],
          )
        ).rows,
      ).toHaveLength(1);
      expect(blocked).toBe(true);
    } finally {
      release.resolve(undefined);
      await a.query("ROLLBACK").catch(() => undefined);
      await Promise.allSettled([sending, attaching]);
      await a.end();
      await b.end();
      await db.query(
        "DELETE FROM private.mail_event_holds WHERE provider_event_id=$1",
        [notification.event_id],
      );
    }
  });

  it("the migration corrects historical failure evidence once and reports unattached failures", async () => {
    const deployedStore = async () =>
      readText(
        readRow(
          (
            await db.query(
              "SELECT pg_get_functiondef('public.mail_inbound_store(jsonb)'::regprocedure) AS definition",
            )
          ).rows[0],
        ).definition,
      );

    const beforeReplay = await deployedStore();

    const replay = await openMailReplay(
      ADMIN_URL,
      "20261221010200_mail_event_outcomes.sql",
    );

    const history = new Client({ connectionString: replay.url });

    try {
      await history.connect();

      const {
        receipt: historicalReceipt,
        apply: applyHistory,
        event: historyEvent,
      } = outcomeFixtures(history, replay.url);

      const failed = await historicalReceipt();
      const delivered = await historicalReceipt();
      const bounced = await historicalReceipt();
      const orphan = await historicalReceipt();

      const attempts = [failed, delivered, bounced, orphan];

      const countLeft = async () =>
        Number(
          readRow(
            (
              await history.query(
                `SELECT count(*) FROM public.email_events e
       WHERE e.event_type = 'email.failed' AND NOT EXISTS (
         SELECT 1 FROM public.email_send_logs l WHERE l.tenant_id = e.tenant_id
         AND l.resend_message_id = e.resend_message_id)`,
              )
            ).rows[0],
          ).count,
        );

      const beforeLeft = await countLeft();

      for (const { s, message } of attempts) {
        await history.query(
          "INSERT INTO public.email_events (tenant_id,resend_event_id,resend_message_id,event_type,occurred_at) VALUES ($1,$2,$3,'email.failed','2026-01-01T00:00:00Z')",
          [s.tenant, randomUUID(), message],
        );
      }

      await applyHistory(
        historyEvent("email.delivered", delivered.message, 20),
      );
      await history.query(
        "INSERT INTO public.email_events(tenant_id,resend_event_id,resend_message_id,event_type,occurred_at) VALUES ($1,$2,$3,'email.bounced','2026-01-01 00:00:20Z')",
        [bounced.s.tenant, randomUUID(), bounced.message],
      );
      await history.query(
        "UPDATE public.email_send_logs SET status='bounced', error_code='email.bounced' WHERE id=$1",
        [bounced.id],
      );
      await history.query(
        "UPDATE public.email_send_logs SET resend_message_id=NULL WHERE id=$1",
        [orphan.id],
      );
      const proofBefore = await recordsOf(history, delivered.s.tenant);
      const bounceBefore = await recordsOf(history, bounced.s.tenant);

      const rerun = () =>
        replay.apply("20261221010200_mail_event_outcomes.sql");

      const holder = new Client({ connectionString: replay.url });
      await holder.connect();

      try {
        await holder.query("BEGIN");
        await holder.query(
          "SELECT id FROM public.email_send_logs WHERE id=$1 FOR UPDATE",
          [failed.id],
        );
        expect(rerun).toThrow(/lock timeout/);
        expect(
          readRow(
            (
              await history.query(
                "SELECT to_regclass('public.mail_scrub_event_errors') AS installed",
              )
            ).rows[0],
          ).installed,
        ).toBeNull();
        expect((await recordsOf(history, failed.s.tenant))[0]?.status).toBe(
          "sent",
        );
      } finally {
        await holder.query("ROLLBACK");
        await holder.end();
      }

      await history.query(`CREATE FUNCTION public.observe_history_limit() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF (SELECT setting::int NOT BETWEEN 1 AND 30000 FROM pg_settings WHERE name='statement_timeout') THEN
            RAISE EXCEPTION 'historical correction exceeded its configured time budget';
          END IF;
          RETURN NEW;
        END $$;
        CREATE TRIGGER observe_history_limit BEFORE UPDATE ON public.email_send_logs
        FOR EACH ROW EXECUTE FUNCTION public.observe_history_limit()`);
      const first = rerun();
      await history.query(
        "DROP TRIGGER observe_history_limit ON public.email_send_logs",
      );
      const live = await historicalReceipt();
      await applyHistory(historyEvent("email.failed", live.message, 0));
      await applyHistory(historyEvent("email.bounced", live.message, 20));
      expect((await recordsOf(history, failed.s.tenant))[0]).toMatchObject({
        status: "failed",
        error_code: "email.failed",
        error_message: null,
      });
      await expect(giftReceipt(history, failed.s.gift)).resolves.toMatchObject({
        receipt_status: "failed",
        receipt_send_log_id: failed.id,
        last_error_code: "email.failed",
        last_error_message: null,
      });
      await expect(recordsOf(history, delivered.s.tenant)).resolves.toEqual(
        proofBefore,
      );
      await expect(recordsOf(history, bounced.s.tenant)).resolves.toEqual(
        bounceBefore,
      );
      const liveGift = await giftReceipt(history, live.s.gift);
      await expect(giftReceipt(history, bounced.s.gift)).resolves.toMatchObject(
        {
          receipt_status: liveGift.receipt_status,
          last_error_code: liveGift.last_error_code,
          last_error_message: liveGift.last_error_message,
          receipt_send_log_id: bounced.id,
        },
      );
      await expect(
        giftReceipt(history, delivered.s.gift),
      ).resolves.toMatchObject({
        receipt_status: "sent",
      });
      expect((await recordsOf(history, orphan.s.tenant))[0]).toMatchObject({
        status: "sent",
      });
      expect(first).toContain(
        `mail failure history: corrected 2, left ${beforeLeft + 1}`,
      );

      const changedAt = async () =>
        readText(
          readRow(
            (
              await history.query(
                "SELECT updated_at::text FROM public.staged_gifts WHERE id=$1",
                [failed.s.gift],
              )
            ).rows[0],
          ).updated_at,
        );

      const releaseCounts = async () =>
        readRows(
          (
            await history.query(
              "SELECT corrected::int, left_events::int FROM private.mail_failure_history_result",
            )
          ).rows,
        );

      const expectedCounts = [{ corrected: 2, left_events: beforeLeft + 1 }];
      await expect(releaseCounts()).resolves.toEqual(expectedCounts);
      const originalTime = await changedAt();
      expect(rerun()).toContain(
        `mail failure history: corrected 0, left ${beforeLeft + 1}`,
      );
      await expect(changedAt()).resolves.toBe(originalTime);
      await expect(releaseCounts()).resolves.toEqual(expectedCounts);
      await expect(
        deployedStore(),
        "the migration case preserves the active inbound store",
      ).resolves.toBe(beforeReplay);
    } finally {
      try {
        await history.end();
      } finally {
        await replay.close();
      }
    }
  }, 240_000);

  it("indexes precisely the delivery diagnostics selected by the scrub", async () => {
    const { s, id } = await receipt();

    const index = {
      predicate: readText(
        readRow(
          (
            await db.query(
              "SELECT pg_get_expr(indpred,indrelid) AS predicate FROM pg_index WHERE indexrelid='public.mail_scrub_event_errors'::regclass",
            )
          ).rows[0],
        ).predicate,
      ),
    };

    await db.query("BEGIN");

    try {
      for (const code of [
        "email.bounced",
        "email.complained",
        "email.suppressed",
        "emaibounced",
        "other",
      ]) {
        for (const reason of ["550", "550 legacy detail"]) {
          await db.query(
            "UPDATE public.email_send_logs SET error_code=$2,error_message=$3 WHERE id=$1",
            [id, code, reason],
          );

          const indexed = readRow(
            (
              await db.query(
                `SELECT (${index.predicate}) AS indexed FROM public.email_send_logs WHERE tenant_id=$1 AND id=$2`,
                [s.tenant, id],
              )
            ).rows[0],
          ).indexed;

          expect
            .soft(indexed, [code, reason].join("/"))
            .toBe(code.startsWith("email.") && reason !== "550");
          await db.query("SELECT private.mail_addresses_scrub(500,3)");

          const after = await db.query(
            "SELECT error_message FROM public.email_send_logs WHERE id=$1",
            [id],
          );

          expect
            .soft(
              readRow(after.rows[0]).error_message !== reason,
              [code, reason].join("/"),
            )
            .toBe(indexed);
        }
      }
    } finally {
      await db.query("ROLLBACK");
    }
  });

  it("a slow clean event stage leaves time to clean a later delivery diagnostic", async () => {
    const { s, id, message } = await receipt();
    const clean = await receipt();
    await db.query("BEGIN");

    try {
      await db.query(
        "INSERT INTO public.email_events(tenant_id,resend_event_id,resend_message_id,event_type,occurred_at,bounce_reason) VALUES ($1,$2,$3,'email.bounced',now(),'551')",
        [s.tenant, randomUUID(), message],
      );
      await db.query(
        "UPDATE public.email_send_logs SET error_code='email.bounced',error_message='550 legacy text' WHERE id=$1",
        [id],
      );
      await db.query(
        "UPDATE public.email_send_logs SET error_code='email.complained',error_message='551' WHERE id=$1",
        [clean.id],
      );
      await db.query("REINDEX INDEX public.mail_scrub_events");
      await db.query("REINDEX INDEX public.mail_scrub_event_errors");
      await db.query(`CREATE OR REPLACE FUNCTION private.mail_reason_tokens(p_text text)
        RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
        BEGIN
          IF p_text = '551' THEN PERFORM pg_sleep(5.5); RETURN '551'; END IF;
          RETURN substring(p_text from '^[245][0-9]{2}');
        END; $$`);
      await db.query("SET LOCAL enable_seqscan=off");

      const result = await db.query(
        "SELECT private.mail_addresses_scrub(1,5) AS stats",
      );

      expect(readRow(result.rows[0]).stats).toMatchObject({
        event_errors: 1,
        timed_out: false,
      });
      expect((await recordsOf(db, s.tenant))[0]).toMatchObject({
        error_message: "550",
      });
    } finally {
      await db.query("ROLLBACK");
    }
  });

  it("the scrub leaves a diagnostic reclassified between discovery and lock", async () => {
    const { s, id } = await receipt();
    const locker = new Client({ connectionString: ADMIN_URL });
    const scrubber = new Client({ connectionString: ADMIN_URL });
    await locker.connect();
    await scrubber.connect();
    let scrubbing: Promise<QueryResult> | undefined;

    try {
      await db.query(
        "UPDATE public.email_send_logs SET error_code='email.bounced', error_message='550 legacy text' WHERE id=$1",
        [id],
      );

      const pid = readInteger(
        readRow(
          (await scrubber.query("SELECT pg_backend_pid() AS pid")).rows[0],
        ).pid,
      );

      const blocker = readInteger(
        readRow((await locker.query("SELECT pg_backend_pid() AS pid")).rows[0])
          .pid,
      );

      await locker.query("BEGIN");
      await locker.query("LOCK TABLE public.email_send_logs IN SHARE MODE");
      await locker.query(
        "UPDATE public.email_send_logs SET error_code='manual_review',error_message='staff diagnostic' WHERE id=$1",
        [id],
      );
      scrubbing = scrubber.query("SELECT private.mail_addresses_scrub(1,15)");
      void scrubbing.catch(() => undefined);
      let waiting = false;

      for (let attempt = 0; attempt < 150 && !waiting; attempt++) {
        waiting = readBoolean(
          readRow(
            (
              await db.query(
                "SELECT $1 = ANY(pg_blocking_pids($2)) AS blocked",
                [blocker, pid],
              )
            ).rows[0],
          ).blocked,
        );

        if (!waiting) {
          await new Promise((resolve) => {
            setTimeout(resolve, 20);
          });
        }
      }

      expect(waiting).toBe(true);
      await locker.query("COMMIT");
      await scrubbing;
      expect((await recordsOf(db, s.tenant))[0]).toMatchObject({
        error_code: "manual_review",
        error_message: "staff diagnostic",
      });
    } finally {
      await locker.query("ROLLBACK");
      await scrubbing?.catch(() => undefined);
      await locker.end();
      await scrubber.end();
    }
  });

  it("repairs a partial historical bounce without restoring free text from an older event", async () => {
    const { s, id, message } = await receipt();
    await db.query("BEGIN");

    try {
      await db.query("SET LOCAL session_replication_role=replica");

      for (const [type, second, reason] of [
        ["email.failed", 1, null],
        ["email.bounced", 2, "550 old private diagnostic"],
      ] as const) {
        await db.query(
          "INSERT INTO public.email_events(tenant_id,resend_event_id,resend_message_id,event_type,occurred_at,bounce_reason) VALUES ($1,$2,$3,$4,$5,$6)",
          [
            s.tenant,
            randomUUID(),
            message,
            type,
            new Date(Date.UTC(2026, 0, 1, 0, 0, second)),
            reason,
          ],
        );
      }

      await db.query("SET LOCAL session_replication_role=origin");
      await apply(event("email.failed", message, 3));
      expect((await recordsOf(db, s.tenant))[0]).toMatchObject({
        id,
        status: "bounced",
        error_code: "email.bounced",
        error_message: "550",
      });
    } finally {
      await db.query("ROLLBACK");
    }
  });
});
