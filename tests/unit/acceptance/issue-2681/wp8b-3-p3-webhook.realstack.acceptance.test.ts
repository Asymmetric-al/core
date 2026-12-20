import type { JsonObject } from "@asym/database/types";
import { receiptFiles } from "./wp8b-3-mail-file-fixture";
import { openMailReplay } from "./wp8b-mail-migration-replay";
import { createHmac, randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { Client } from "pg";
import {
  afterAll,
  afterEach,
  assert,
  beforeAll,
  describe,
  expect,
  it,
  test,
  vi,
} from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  receiptClient,
  registerMailGuard,
  guardMailFetch,
  MAIL_PART_WAIT_MS,
  accepted,
  giftReceipt,
  mailDeps,
  noAnswer,
  provider,
  recordsOf,
  receiptClockClient,
  serviceClient,
  setReceipt,
} from "./wp8b-3-p3-harness";
import type { MailSide } from "./wp8b-3-p3-harness";
import { runMailPart } from "../../../../packages/api/src/email/mail-part";
import { POST } from "../../../../packages/api/src/email/webhooks/resend";
import { sendStagedGiftReceipt } from "../../../../packages/api/src/giving/receipts";
import { readInteger, readRow, readRowId, readRows } from "./postgres-result";

import { jsonObjectSchema } from "../../../../packages/database/types/json";

const signingKey = vi.hoisted(() => {
  const key = Buffer.from("fixture-not-a-secret");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://mail-replay.example.test");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "local-mail-replay");
  vi.stubEnv("RESEND_API_KEY", "fixture-not-a-key");
  vi.stubEnv("RESEND_WEBHOOK_SECRET", `whsec_${key.toString("base64")}`);

  return key;
});

afterAll(() => {
  vi.unstubAllEnvs();
});

const MARK = { asym_record: "1" };

registerMailGuard();

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b 3 P3: a signed provider event changes its record and the gift in one step, in the record's organization (real stack)",
  () => {
    let replay: Awaited<ReturnType<typeof openMailReplay>>;
    let db: Client;
    let files: ReturnType<typeof receiptFiles>;
    const side = (label: string) => files.side(label);

    const fileClient = () => ({
      ...serviceClient(replay.url),
      storage: files.storage,
    });

    const noAddress = (value: unknown) =>
      expect(JSON.stringify(value)).not.toMatch(/@/);

    const receipt = (s: MailSide, send: ReturnType<typeof provider>["send"]) =>
      sendStagedGiftReceipt({
        supabaseAdmin: receiptClient(fileClient()),
        tenantId: s.tenant,
        stagedGiftId: s.gift,
        mail: mailDeps(replay.url, send),
      });

    const sent = async (label: string) => {
      const s = await side(label);
      const p = provider([accepted()]);
      await receipt(s, p.send);
      const [record] = await recordsOf(db, s.tenant);
      assert.isDefined(record);

      return {
        ...s,
        record,
        messageId: String(record.resend_message_id),
        call: p.calls[0],
      };
    };

    const outbound = (
      type: string,
      emailId: string,
      data: JsonObject = {},
    ) => ({
      type,
      created_at: new Date().toISOString(),
      data: {
        email_id: emailId,
        created_at: new Date().toISOString(),
        from: "Receipts <receipts@example.test>",
        subject: "Your receipt",
        ...data,
      },
    });

    const deliver = async (event: unknown, svixId = `evt_${randomUUID()}`) => {
      const body = JSON.stringify(event);
      const timestamp = String(Math.floor(Date.now() / 1000));

      const signature = createHmac("sha256", signingKey)
        .update(`${svixId}.${timestamp}.${body}`)
        .digest("base64");

      const response = await POST(
        new NextRequest("https://example.test/api/email/webhooks/resend", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "svix-id": svixId,
            "svix-timestamp": timestamp,
            "svix-signature": `v1,${signature}`,
          },
          body,
        }),
      );

      return {
        status: response.status,
        body: readRow(await response.json()),
      };
    };

    const suppressionsOf = async (tenant: string) =>
      readRows(
        (
          await db.query(
            `SELECT email, suppression_type FROM public.email_suppressions
            WHERE tenant_id = $1 ORDER BY suppression_type`,
            [tenant],
          )
        ).rows,
      );

    const eventsOf = async (tenant: string) =>
      readInteger(
        readRow(
          (
            await db.query(
              "SELECT count(*)::int AS n FROM public.email_events WHERE tenant_id = $1",
              [tenant],
            )
          ).rows[0],
        ).n,
      );

    const recordStatus = async (id: unknown, status: string) =>
      await db.query(
        "UPDATE public.email_send_logs SET status = $2 WHERE id = $1",
        [id, status],
      );

    const unexpected: string[] = [];

    beforeAll(async () => {
      const transport: typeof fetch = async (input, init) => {
        const request = new Request(input, init);

        if (
          request.method !== "POST" ||
          request.headers.get("apikey") !== "local-mail-replay" ||
          request.headers.get("authorization") !== "Bearer local-mail-replay" ||
          request.url !==
            "https://mail-replay.example.test/rest/v1/rpc/mail_delivery_apply_event"
        ) {
          unexpected.push(request.method);
          throw new Error("Unexpected external fetch in realstack test");
        }

        const args = jsonObjectSchema.parse(await request.json());

        const { data, error } = await serviceClient(replay.url).rpc(
          "mail_delivery_apply_event",
          args,
        );

        return error
          ? Response.json(error, { status: 400 })
          : Response.json(data);
      };

      vi.stubGlobal("fetch", guardMailFetch(transport));
      replay = await openMailReplay(ADMIN_URL);
      db = new Client({ connectionString: replay.url });
      await db.connect();
      files = receiptFiles(db);
    }, MAIL_PART_WAIT_MS);

    afterEach(() => {
      if (unexpected.length > 0) {
        throw new Error("Unexpected external fetch in realstack test");
      }
    });

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db?.end();
      await replay?.close();
    });

    it("p3-webhook: a delivery and then a bounce for a record's message attach to that record in its organization; the bounce suppresses the event's one recipient and the gift stays sent (Q5); the send carried only the mark", async () => {
      const s = await sent("Hook");
      assert.isDefined(s.call);
      expect(s.call.options.tags).toEqual([
        { name: "asym_record", value: "1" },
      ]);
      expect(s.call.options).not.toHaveProperty("customArgs");

      const delivered = await deliver(
        outbound("email.delivered", s.messageId, { to: [s.email], tags: MARK }),
      );

      expect(delivered.status).toBe(200);
      expect(delivered.body).toMatchObject({
        accepted: true,
        tenantId: s.tenant,
        recordId: s.record.id,
      });

      const bounced = await deliver(
        outbound("email.bounced", s.messageId, {
          to: [s.email],
          tags: MARK,
          bounce: { type: "Permanent", message: "Mailbox unavailable." },
        }),
      );

      expect(bounced.status).toBe(200);
      const [r] = await recordsOf(db, s.tenant);
      expect(r).toMatchObject({
        status: "bounced",
        error_code: "email.bounced",
        error_message: "Permanent",
      });
      await expect(suppressionsOf(s.tenant)).resolves.toEqual([
        { email: s.email, suppression_type: "bounce" },
      ]);
      await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
        receipt_status: "sent",
        receipt_send_log_id: s.record.id,
      });
      await expect(eventsOf(s.tenant)).resolves.toBe(2);
      noAddress([delivered.body, bounced.body]);
    });

    it("W8-R42 (item 1): a suppression written by a bounce after a second gift's record was opened is decided afresh at the take-up: no call, that record becomes suppressed, its gift reads suppressed, and the bounced gift stays sent", async () => {
      const s = await sent("BounceThenTakeUp");
      const second = await files.nextGift(s);
      const ended = provider([noAnswer()]);
      const requestedAt = new Date(Date.now() - 5 * 60_000);
      await sendStagedGiftReceipt({
        supabaseAdmin: receiptClient({
          ...receiptClockClient(replay.url, async () =>
            requestedAt.toISOString(),
          ),
          storage: files.storage,
        }),
        tenantId: s.tenant,
        stagedGiftId: second.gift,
        mail: mailDeps(replay.url, ended.send),
      });

      const opened = readRow(
        (await recordsOf(db, s.tenant)).find(
          (r) => r.source_id === second.gift,
        ),
      );

      expect(opened.status).toBe("submitting");
      await db.query(
        `UPDATE public.email_send_logs
            SET status = 'pending', claimed_at = NULL
          WHERE id = $1`,
        [opened.id],
      );

      const bounced = await deliver(
        outbound("email.bounced", s.messageId, {
          to: [s.email],
          tags: MARK,
          bounce: { type: "Permanent", message: "Mailbox unavailable." },
        }),
      );

      expect(bounced.status).toBe(200);
      await expect(suppressionsOf(s.tenant)).resolves.toEqual([
        { email: s.email, suppression_type: "bounce" },
      ]);
      const p = provider();
      await runMailPart({
        supabaseAdmin: fileClient(),
        deps: mailDeps(replay.url, p.send),
        limit: 200,
      });
      expect(
        p.calls.filter((c) =>
          (c.options.idempotencyKey ?? "").includes(s.tenant),
        ),
      ).toHaveLength(0);

      const after = readRow(
        (await recordsOf(db, s.tenant)).find((r) => r.id === opened.id),
      );

      expect(after).toMatchObject({
        status: "suppressed",
        error_code: "suppressed",
        idempotency_key: opened.idempotency_key,
      });
      expect(after.consent).toMatchObject({
        allowed: false,
        reason: "suppressed",
        suppression_type: "bounce",
      });
      noAddress(after);
      await expect(giftReceipt(db, second.gift)).resolves.toMatchObject({
        receipt_status: "suppressed",
        receipt_send_log_id: null,
        last_error_code: "suppressed",
      });
      await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
        receipt_status: "sent",
        receipt_send_log_id: s.record.id,
      });
    });

    it("p3-webhook: the record names the organization; a tag naming another is ignored and the difference is logged without the address", async () => {
      const s = await sent("Governs");
      const other = await side("Elsewhere");
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      try {
        const answer = await deliver(
          outbound("email.complained", s.messageId, {
            to: [s.email],
            tags: { ...MARK, tenant_id: other.tenant },
          }),
        );

        expect(answer.body).toMatchObject({
          accepted: true,
          tenantId: s.tenant,
        });
        await expect(suppressionsOf(other.tenant)).resolves.toEqual([]);
        await expect(eventsOf(other.tenant)).resolves.toBe(0);
        await expect(suppressionsOf(s.tenant)).resolves.toEqual([
          { email: s.email, suppression_type: "spam" },
        ]);
        expect(warn).toHaveBeenCalledWith(
          expect.stringMatching(/organization/i),
          expect.objectContaining({ recordId: s.record.id }),
        );
        noAddress(warn.mock.calls);
      } finally {
        warn.mockRestore();
      }
    });

    it("p3-replay (46): one event delivered twice changes the record once and writes one event row; a complaint and a delivery after a bounce leave it bounced", async () => {
      const s = await sent("Replay");

      const bounce = outbound("email.bounced", s.messageId, {
        to: [s.email],
        tags: MARK,
      });

      const notification = `evt_${randomUUID()}`;
      const first = await deliver(bounce, notification);
      const again = await deliver(bounce, notification);
      expect(first.body).toMatchObject({ accepted: true, duplicate: false });
      expect(again.status).toBe(200);
      expect(again.body).toMatchObject({ accepted: true, duplicate: true });
      await expect(eventsOf(s.tenant)).resolves.toBe(1);
      await deliver(
        outbound("email.complained", s.messageId, {
          to: [s.email],
          tags: MARK,
        }),
      );
      await deliver(
        outbound("email.delivered", s.messageId, { to: [s.email], tags: MARK }),
      );
      const [r] = await recordsOf(db, s.tenant);
      expect(r).toMatchObject({
        status: "bounced",
        error_code: "email.bounced",
      });
      await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
        receipt_status: "sent",
      });
    });

    it("p3-replay (46, 46a): a delivery for a record whose outcome was unknown moves the record and the gift to sent together; a gift that already reads sent keeps its link", async () => {
      const moved = await sent("Unknown");
      await recordStatus(moved.record.id, "unknown");
      await setReceipt(db, moved.gift, "pending", null);
      await deliver(
        outbound("email.delivered", moved.messageId, {
          to: [moved.email],
          tags: MARK,
        }),
      );
      expect((await recordsOf(db, moved.tenant))[0]).toMatchObject({
        status: "sent",
      });
      await expect(giftReceipt(db, moved.gift)).resolves.toMatchObject({
        receipt_status: "sent",
        receipt_send_log_id: moved.record.id,
      });

      const kept = await sent("Kept");
      await recordStatus(kept.record.id, "unknown");
      await setReceipt(db, kept.gift, "sent", null);
      await deliver(
        outbound("email.delivered", kept.messageId, {
          to: [kept.email],
          tags: MARK,
        }),
      );
      expect((await recordsOf(db, kept.tenant))[0]).toMatchObject({
        status: "sent",
      });
      await expect(giftReceipt(db, kept.gift)).resolves.toMatchObject({
        receipt_status: "sent",
        receipt_send_log_id: null,
      });
    });

    it("p3-replay (46b): a staff send for a gift a half-finished write left failed, whose record reads sent, repairs the gift and calls nothing; one whose record reads bounced answers bounced and calls nothing", async () => {
      const s = await sent("Repair");
      await setReceipt(db, s.gift, "failed", null);
      const p = provider([]);
      await expect(receipt(s, p.send)).resolves.toEqual({
        sendLogId: s.record.id,
        status: "already_sent",
      });
      await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
        receipt_status: "sent",
        receipt_send_log_id: s.record.id,
      });

      const b = await sent("BouncedRepair");
      await deliver(
        outbound("email.bounced", b.messageId, { to: [b.email], tags: MARK }),
      );
      await setReceipt(db, b.gift, "failed", null);
      await expect(receipt(b, p.send)).resolves.toEqual({
        sendLogId: b.record.id,
        status: "bounced",
      });
      expect(p.calls).toHaveLength(0);
      await expect(giftReceipt(db, b.gift)).resolves.toMatchObject({
        receipt_status: "sent",
        receipt_send_log_id: b.record.id,
      });
    });

    it("point A: a marked event for a message no record carries yet answers 503 so the provider retries, and writes nothing in the organization; an unmarked one is held and answered 200", async () => {
      const s = await side("Early");
      const earlyMessage = `msg_${randomUUID()}`;
      const unmarkedMessage = `msg_${randomUUID()}`;
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      try {
        const early = await deliver(
          outbound("email.delivered", earlyMessage, {
            to: [s.email],
            tags: MARK,
          }),
        );

        expect(early.status).toBe(503);
        expect(early.body).toMatchObject({
          accepted: false,
          code: "mail_record_not_found",
        });
        await expect(eventsOf(s.tenant)).resolves.toBe(0);

        const unmarked = await deliver(
          outbound("email.delivered", unmarkedMessage, {
            to: [s.email],
            tenant_id: s.tenant,
          }),
        );

        expect(unmarked.status).toBe(200);
        expect(unmarked.body).toMatchObject({ accepted: true, held: true });
        await expect(eventsOf(s.tenant)).resolves.toBe(0);

        const held = await db.query(
          "SELECT count(*)::int AS n FROM private.mail_event_holds WHERE message_id = $1",
          [unmarkedMessage],
        );

        expect(readRow(held.rows[0]).n).toBe(1);
        noAddress([early.body, unmarked.body, warn.mock.calls]);
      } finally {
        warn.mockRestore();
        await db.query(
          "DELETE FROM private.mail_event_holds WHERE message_id = ANY($1)",
          [[earlyMessage, unmarkedMessage]],
        );
      }
    });

    it("Q2: an event naming two recipients writes no suppression and logs why without the address; a bounce text carrying an address is stored without it", async () => {
      const s = await sent("Two");
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      try {
        const answer = await deliver(
          outbound("email.bounced", s.messageId, {
            to: [s.email, "second@example.test"],
            tags: MARK,
            bounce: {
              type: "Permanent",
              message: `550 5.1.1 <${s.email}>: mailbox unavailable`,
            },
          }),
        );

        expect(answer.status).toBe(200);
        await expect(suppressionsOf(s.tenant)).resolves.toEqual([]);
        const [r] = await recordsOf(db, s.tenant);
        expect(readRow(r).status).toBe("bounced");
        noAddress(r);
        expect(warn).toHaveBeenCalledWith(
          expect.stringMatching(/suppression/i),
          expect.objectContaining({ recordId: s.record.id }),
        );
        noAddress(warn.mock.calls);
      } finally {
        warn.mockRestore();
      }
    });

    it("Q4: an unmarked event whose message has a record is governed by the record; a row written before the gateway is attached under its own organization and leaves gateway records and gifts alone", async () => {
      const s = await sent("Unmarked");

      const governed = await deliver(
        outbound("email.bounced", s.messageId, { to: [s.email] }),
      );

      expect(governed.body).toMatchObject({
        accepted: true,
        tenantId: s.tenant,
        recordId: s.record.id,
      });

      const legacy = await side("Legacy");
      const giftBefore = await giftReceipt(db, legacy.gift);
      const legacyMessage = `msg_${randomUUID()}`;

      const legacyRow = readRowId(
        (
          await db.query(
            `INSERT INTO public.email_send_logs
             (tenant_id, idempotency_key, correlation_id, status, resend_message_id)
           VALUES ($1, $2, $3, 'sent', $4) RETURNING id`,
            [
              legacy.tenant,
              `legacy/${randomUUID()}`,
              randomUUID(),
              legacyMessage,
            ],
          )
        ).rows[0],
      );

      const old = await deliver(
        outbound("email.bounced", legacyMessage, { to: [legacy.email] }),
      );

      expect(old.status).toBe(200);
      expect(old.body).toMatchObject({
        accepted: true,
        tenantId: legacy.tenant,
        recordId: legacyRow,
        resolutionSource: "record",
      });

      const rows = (
        await db.query(
          "SELECT status, purpose FROM public.email_send_logs WHERE tenant_id = $1",
          [legacy.tenant],
        )
      ).rows;

      expect(rows).toEqual([{ status: "bounced", purpose: null }]);
      await expect(giftReceipt(db, legacy.gift)).resolves.toEqual(giftBefore);
      expect((await recordsOf(db, s.tenant))[0]).toMatchObject({
        status: "bounced",
      });
    });
  },
);
