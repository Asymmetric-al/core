import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runMailPart } from "../../../../packages/api/src/email/mail-part";
import { sendStagedGiftReceipt } from "../../../../packages/api/src/giving/receipts";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  MAIL_PART_WAIT_MS,
  giftReceipt,
  holdMailPart,
  mailDeps,
  mailSide,
  provider,
  recordsOf,
  releaseMailPart,
  removeMailSides,
  serviceClient,
  type MailSide,
} from "./wp8b-3-p3-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job supplies its database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)("mail event outcomes on PostgreSQL", () => {
  const db = new pg.Client({ connectionString: ADMIN_URL });
  const sides: MailSide[] = [];
  const side = async () => {
    const s = await mailSide(db, "EventOutcome");
    sides.push(s);
    return s;
  };
  const send = (s: MailSide, p: ReturnType<typeof provider>) =>
    sendStagedGiftReceipt({
      supabaseAdmin: serviceClient(ADMIN_URL) as never,
      tenantId: s.tenant,
      stagedGiftId: s.gift,
      mail: mailDeps(ADMIN_URL, p.send),
    });
  const apply = async (event: Record<string, unknown>, connection = db) => {
    const answer = await connection.query(
      "SELECT public.mail_delivery_apply_event($1::jsonb) AS result",
      [JSON.stringify(event)],
    );
    return answer.rows[0].result;
  };
  const event = (
    type: string,
    message: string,
    second: number,
    fields: Record<string, unknown> = {},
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
    return { s, p, id: log!.id, message: String(log!.resend_message_id) };
  };

  beforeAll(async () => {
    await db.connect();
    await holdMailPart(db);
  }, MAIL_PART_WAIT_MS);
  afterAll(async () => {
    try {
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
      expect(await recordsOf(db, s.tenant)).toEqual([
        expect.objectContaining({
          id,
          status: "failed",
          error_code: "email.failed",
          error_message: "reached_daily_quota",
        }),
      ]);
      expect(await giftReceipt(db, s.gift)).toMatchObject({
        receipt_status: "failed",
        receipt_send_log_id: id,
        last_error_code: "email.failed",
      });
      await apply(event(proof, message, 5));
      await apply(failure);
      expect(await recordsOf(db, s.tenant)).toEqual([
        expect.objectContaining({
          id,
          status: "sent",
          error_code: null,
          error_message: null,
        }),
      ]);
      expect(await giftReceipt(db, s.gift)).toMatchObject({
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
      expect(await giftReceipt(db, s.gift)).toMatchObject({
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
    const logs = await recordsOf(db, s.tenant),
      gift = await giftReceipt(db, s.gift);
    for (const type of ["email.scheduled", "email.future_status"])
      await apply(event(type, message, 2));
    expect(await recordsOf(db, s.tenant)).toEqual(logs);
    expect(await giftReceipt(db, s.gift)).toEqual(gift);
    const stored = await db.query(
      "SELECT event_type FROM public.email_events WHERE tenant_id=$1 AND resend_message_id=$2 ORDER BY event_type",
      [s.tenant, message],
    );
    expect(stored.rows.map((r) => r.event_type)).toEqual([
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
    expect(await giftReceipt(db, s.gift)).toMatchObject({
      receipt_status: "sent",
      receipt_send_log_id: successor!.id,
    });
  });
  it("an owner replay keeps the conflict hold until that very event is repaired", async () => {
    const owner = await side(),
      other = await side();
    const message = randomUUID(),
      first = randomUUID(),
      conflict = randomUUID();
    const store = async (tenant: string, id: string) =>
      (
        await db.query(
          "SELECT public.mail_inbound_store($1::jsonb) AS answer",
          [
            JSON.stringify({
              tenant_id: tenant,
              resend_email_id: message,
              event_id: id,
            }),
          ],
        )
      ).rows[0].answer;
    const holds = async () =>
      (
        await db.query(
          "SELECT provider_event_id,cause FROM private.mail_event_holds WHERE message_id=$1",
          [message],
        )
      ).rows;
    try {
      expect(await store(owner.tenant, first)).toMatchObject({
        stored: true,
        created: true,
      });
      expect(await store(other.tenant, conflict)).toMatchObject({
        held: true,
        cause: "inbound_other_organization",
      });
      await store(owner.tenant, first);
      expect(await holds()).toEqual([
        { provider_event_id: conflict, cause: "inbound_other_organization" },
      ]);
      expect(await store(owner.tenant, conflict)).toMatchObject({
        stored: true,
        created: false,
      });
      expect(await holds()).toEqual([]);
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
});
