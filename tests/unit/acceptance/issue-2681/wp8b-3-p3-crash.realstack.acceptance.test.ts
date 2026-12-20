import { Client } from "pg";
import { receiptFiles } from "./wp8b-3-mail-file-fixture";
import { openMailReplay } from "./wp8b-mail-migration-replay";
import {
  afterAll,
  afterEach,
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
  SENDER,
  accepted,
  giftReceipt,
  mailDeps,
  noAnswer,
  provider,
  recordsOf,
  refused,
  receiptClockClient,
  serviceClient,
} from "./wp8b-3-p3-harness";
import type { MailSide } from "./wp8b-3-p3-harness";
import { sendEmail } from "../../../../packages/email/resend";
import { suppressionAudit } from "../../../../packages/api/src/email/gateway";
import { runMailPart } from "../../../../packages/api/src/email/mail-part";
import { sendStagedGiftReceipt } from "../../../../packages/api/src/giving/receipts";
import { readRow, readRowId, readText } from "./postgres-result";

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new TypeError("Missing required fixture value");
  }

  return value;
}

const transportFailures: unknown[] = [];

afterEach(() => {
  if (transportFailures.length > 0) {
    throw new AggregateError(
      transportFailures.splice(0),
      "Unexpected receipt provider request",
    );
  }
});

registerMailGuard();

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b 3 P3: a send that ended part way is taken up by the mail part, with its own key, or left to a person (real stack)",
  () => {
    let replay: Awaited<ReturnType<typeof openMailReplay>>;
    let db: Client;
    let files: ReturnType<typeof receiptFiles>;
    const side = (label: string) => files.side(label);

    const fileClient = () => ({
      ...serviceClient(replay.url),
      storage: files.storage,
    });

    const send = (
      s: { tenant: string; gift: string },
      deps: ReturnType<typeof mailDeps>,
    ) =>
      sendStagedGiftReceipt({
        supabaseAdmin: receiptClient(
          deps.now
            ? {
                ...receiptClockClient(replay.url, async () =>
                  must(deps.now)().toISOString(),
                ),
                storage: files.storage,
              }
            : fileClient(),
        ),
        tenantId: s.tenant,
        stagedGiftId: s.gift,
        mail: deps,
      });

    const mailPart = (deps: ReturnType<typeof mailDeps>) =>
      runMailPart({
        supabaseAdmin: fileClient(),
        deps,
        limit: 200,
      });

    const callsFor = (p: ReturnType<typeof provider>, s: { tenant: string }) =>
      p.calls.filter((c) =>
        (c.options.idempotencyKey ?? "").includes(s.tenant),
      );

    const ended = async (s: MailSide, requestedMinutes: number) => {
      const requestedAt = new Date(Date.now() - requestedMinutes * 60_000);
      await send(
        s,
        mailDeps(replay.url, provider([noAnswer()]).send, {
          now: () => requestedAt,
        }),
      );
      const [record] = await recordsOf(db, s.tenant);
      expect(record?.status).toBe("submitting");

      return must(record);
    };

    const age = async (
      id: unknown,
      status: "pending" | "submitting",
      claimedMinutes: number | null,
    ) => {
      await db.query(
        `UPDATE public.email_send_logs
            SET status = $2,
                claimed_at = CASE WHEN $3::INTEGER IS NULL THEN NULL
                                  ELSE pg_catalog.clock_timestamp() - pg_catalog.make_interval(mins => $3::INTEGER) END
          WHERE id = $1`,
        [id, status, claimedMinutes],
      );
    };

    const pastTheDay = async (
      id: unknown,
      status: "pending" | "submitting",
      claimedMinutes: number | null,
    ) => {
      await age(id, status, claimedMinutes);
      await db.query(
        `UPDATE public.email_send_logs
            SET requested_at = pg_catalog.clock_timestamp() - INTERVAL '23 hours 30 minutes'
          WHERE id = $1`,
        [id],
      );
    };

    beforeAll(async () => {
      vi.stubGlobal("fetch", () => {
        const error = new Error("Unexpected external fetch in realstack test");

        transportFailures.push(error);
        throw error;
      });
      replay = await openMailReplay(ADMIN_URL);
      db = new Client({ connectionString: replay.url });
      await db.connect();
      files = receiptFiles(db);
    }, 120_000);

    afterAll(async () => {
      vi.unstubAllGlobals();
      await db?.end();
      await replay?.close();
    });

    it.each([
      ["older", "Org  <receipts@example.test>"],
      ["unversioned current", "Org <receipts@example.test>"],
      ["current", "Org <receipts@example.test>"],
    ])(
      "recovers the %s formatter's accepted bytes under the original provider key",
      async (build, acceptedFrom) => {
        const s = await side("Format");
        const sender = { ...SENDER, fromName: "Org " };
        const lost = provider([noAnswer()]);
        await send(s, mailDeps(replay.url, lost.send, { sender }));
        const [record] = await recordsOf(db, s.tenant);
        const current = build === "current";
        expect(record).toMatchObject(
          current
            ? { status: "submitting", metadata: { address_format: 2 } }
            : { status: "submitting" },
        );

        if (!current) {
          await db.query(
            "UPDATE public.email_send_logs SET metadata=metadata-'address_format' WHERE id=$1",
            [must(record).id],
          );
        }

        await age(must(record).id, "submitting", 30);
        const keys: (string | null)[] = [];
        const from: unknown[] = [];

        const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(
          guardMailFetch(async (input, init) => {
            const url = input instanceof Request ? input.url : String(input);

            if (
              url !== "https://api.resend.com/emails" ||
              init?.method !== "POST" ||
              new Headers(init.headers).get("authorization") !==
                `Bearer ${sender.apiKey}`
            ) {
              const error = new Error("Expected a Resend email submission");
              transportFailures.push(error);
              throw error;
            }

            const payload = readRow(JSON.parse(readText(init?.body)));
            keys.push(new Headers(init?.headers).get("Idempotency-Key"));
            from.push(payload.from);

            return payload.from === acceptedFrom
              ? Response.json({ id: `format-${s.tenant}` })
              : Response.json(
                  {
                    name: "invalid_idempotent_request",
                    statusCode: 409,
                    message: "Different payload for this key",
                  },
                  { status: 409 },
                );
          }),
        );

        try {
          const result = await send(
            s,
            mailDeps(replay.url, sendEmail, { sender }),
          );

          expect(result.status).toBe("sent");
          expect(from.at(-1)).toBe(acceptedFrom);

          expect(current ? from : from.slice(-1)).toEqual([acceptedFrom]);
          expect(new Set(keys)).toEqual(
            new Set([must(record).idempotency_key]),
          );
          await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
            receipt_status: "sent",
            receipt_send_log_id: must(record).id,
          });
          await expect(recordsOf(db, s.tenant)).resolves.toHaveLength(1);
        } finally {
          fetcher.mockRestore();
        }
      },
    );

    it("point B, ended before open: a gift whose receipt reads pending and has no record is not sent by the mail part; the staff send opens its record and sends it", async () => {
      const s = await side("BeforeOpen");
      await expect(recordsOf(db, s.tenant)).resolves.toHaveLength(0);
      await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
        receipt_status: "pending",
        receipt_send_log_id: null,
      });
      const p = provider();
      await mailPart(mailDeps(replay.url, p.send));
      expect(callsFor(p, s)).toHaveLength(0);
      await expect(recordsOf(db, s.tenant)).resolves.toHaveLength(0);
      expect((await giftReceipt(db, s.gift)).receipt_status).toBe("pending");
      const staff = provider([accepted()]);
      const answer = await send(s, mailDeps(replay.url, staff.send));
      expect(answer.status).toBe("sent");
      expect(staff.calls).toHaveLength(1);
      const [record] = await recordsOf(db, s.tenant);
      expect(record).toMatchObject({ status: "sent" });
      await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
        receipt_status: "sent",
        receipt_send_log_id: must(record).id,
      });
    });

    it("p3-crash, ended after open and before the call: the mail part sends the pending record once, with the record's key, and the gift reads sent", async () => {
      const s = await side("BeforeCall");
      const record = await ended(s, 5);
      await age(record.id, "pending", null);
      const p = provider([accepted()]);
      const result = await mailPart(mailDeps(replay.url, p.send));
      expect(result.failures).toBe(0);
      const calls = callsFor(p, s);
      expect(calls).toHaveLength(1);
      expect(must(calls[0]).options.idempotencyKey).toBe(
        record.idempotency_key,
      );
      expect(JSON.stringify(must(calls[0]).options.tags)).toBe(
        JSON.stringify([{ name: "asym_record", value: "1" }]),
      );
      const [after] = await recordsOf(db, s.tenant);
      expect(after).toMatchObject({ id: record.id, status: "sent" });
      await expect(recordsOf(db, s.tenant)).resolves.toHaveLength(1);
      await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
        receipt_status: "sent",
        receipt_send_log_id: record.id,
      });
      const again = provider();
      await mailPart(mailDeps(replay.url, again.send));
      expect(callsFor(again, s)).toHaveLength(0);
    });

    it("p3-crash, ended after the call within 24 hours: the mail part repeats the identical request with the same key, and a record claimed a moment ago is left to its sender", async () => {
      const s = await side("AfterCall");
      const record = await ended(s, 60);
      await age(record.id, "submitting", 1);
      const early = provider();
      await mailPart(mailDeps(replay.url, early.send));
      expect(callsFor(early, s)).toHaveLength(0);
      expect((await recordsOf(db, s.tenant))[0]).toMatchObject({
        status: "submitting",
      });
      await age(record.id, "submitting", 30);
      const p = provider([accepted()]);
      await mailPart(mailDeps(replay.url, p.send));
      const calls = callsFor(p, s);
      expect(calls).toHaveLength(1);
      expect(must(calls[0]).options.idempotencyKey).toBe(
        record.idempotency_key,
      );
      const [after] = await recordsOf(db, s.tenant);
      expect(after).toMatchObject({
        id: record.id,
        status: "sent",
        request_digest: record.request_digest,
      });
      expect(Number(must(after).retry_count)).toBe(1);
      expect((await giftReceipt(db, s.gift)).receipt_status).toBe("sent");
    });

    it("p3-crash (Q3), past 24 hours: the record becomes unknown with no call, the gift stays pending, and neither the mail part nor a staff send calls again", async () => {
      const s = await side("PastDay");
      const record = await ended(s, 0);
      await pastTheDay(record.id, "submitting", 23 * 60 + 30);
      const p = provider();
      const result = await mailPart(mailDeps(replay.url, p.send));
      expect(result.expired).toBeGreaterThanOrEqual(1);
      expect(callsFor(p, s)).toHaveLength(0);
      expect((await recordsOf(db, s.tenant))[0]).toMatchObject({
        id: record.id,
        status: "unknown",
        error_code: "outcome_unknown",
      });
      await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
        receipt_status: "pending",
      });
      const later = provider();
      await mailPart(mailDeps(replay.url, later.send));
      expect(callsFor(later, s)).toHaveLength(0);
      const staff = provider();
      const answer = await send(s, mailDeps(replay.url, staff.send));
      expect(answer.status).toBe("unknown");
      expect(staff.calls).toHaveLength(0);
      await expect(recordsOf(db, s.tenant)).resolves.toHaveLength(1);
      expect((await giftReceipt(db, s.gift)).receipt_status).toBe("pending");
    });

    it("p3-crash, a pending record past 23 hours is not taken up either: it becomes unknown with no call, and the gift stays pending", async () => {
      const s = await side("PendingDay");
      const record = await ended(s, 0);
      await pastTheDay(record.id, "pending", null);
      const p = provider();
      await mailPart(mailDeps(replay.url, p.send));
      expect(callsFor(p, s)).toHaveLength(0);
      expect((await recordsOf(db, s.tenant))[0]).toMatchObject({
        id: record.id,
        status: "unknown",
        error_code: "not_taken_up",
      });
      expect((await giftReceipt(db, s.gift)).receipt_status).toBe("pending");
    });

    it("F2: a receipt opened, then its gift refunded in full, is not called at take-up; a pending record leaves the sweep as not_sent and a submitting one as unknown, both gift_refunded; the gift keeps its own status, and a new staff attempt also withholds the refunded receipt", async () => {
      const s = await side("RefundedPending");
      const record = await ended(s, 5);
      await age(record.id, "pending", null);
      const t = await side("RefundedSubmitting");
      const second = await ended(t, 60);
      await age(second.id, "submitting", 30);
      await db.query(
        "UPDATE public.staged_gifts SET status = 'refunded' WHERE id = ANY($1::uuid[])",
        [[s.gift, t.gift]],
      );

      const receipts = [
        await giftReceipt(db, s.gift),
        await giftReceipt(db, t.gift),
      ];

      const p = provider();
      await mailPart(mailDeps(replay.url, p.send));
      expect(callsFor(p, s)).toHaveLength(0);
      expect(callsFor(p, t)).toHaveLength(0);
      await expect(recordsOf(db, s.tenant)).resolves.toMatchObject([
        {
          id: record.id,
          status: "not_sent",
          error_code: "gift_refunded",
          idempotency_key: record.idempotency_key,
        },
      ]);
      await expect(recordsOf(db, t.tenant)).resolves.toMatchObject([
        { id: second.id, status: "unknown", error_code: "gift_refunded" },
      ]);

      const gifts = await db.query(
        "SELECT status FROM public.staged_gifts WHERE id = ANY($1::uuid[])",
        [[s.gift, t.gift]],
      );

      expect(gifts.rows).toEqual([
        { status: "refunded" },
        { status: "refunded" },
      ]);
      expect([
        await giftReceipt(db, s.gift),
        await giftReceipt(db, t.gift),
      ]).toEqual(receipts);
      const again = provider();
      await mailPart(mailDeps(replay.url, again.send));
      expect(callsFor(again, s)).toHaveLength(0);
      expect(callsFor(again, t)).toHaveLength(0);
      const staffAfterUnknown = provider();

      const unknown = await send(
        t,
        mailDeps(replay.url, staffAfterUnknown.send),
      );

      expect(unknown.status).toBe("unknown");
      expect(staffAfterUnknown.calls).toHaveLength(0);
      const staff = provider([accepted()]);
      const answer = await send(s, mailDeps(replay.url, staff.send));
      expect(answer.status).toBe("not_sent");
      expect(staff.calls).toHaveLength(0);
      await expect(recordsOf(db, s.tenant)).resolves.toMatchObject([
        { id: record.id, status: "not_sent", error_code: "gift_refunded" },
        {
          id: answer.sendLogId,
          status: "not_sent",
          error_code: "gift_refunded",
          resend_of: record.id,
          idempotency_key: `${readText(record.idempotency_key)}/after/${readRowId(record)}`,
        },
      ]);
      await expect(giftReceipt(db, s.gift)).resolves.toEqual(receipts[0]);
    });

    it("F3: a refusal on a repeat never reads failed: a record taken back after a call that had no answer gets 401, reads unknown (refused_after_unanswered) under its own key, the gift stays pending, and a staff send answers unknown with no call", async () => {
      const s = await side("RefusedOnRepeat");
      const record = await ended(s, 60);
      await age(record.id, "submitting", 30);
      const p = provider([refused(401)]);
      await mailPart(mailDeps(replay.url, p.send));
      const calls = callsFor(p, s);
      expect(calls).toHaveLength(1);
      expect(must(calls[0]).options.idempotencyKey).toBe(
        record.idempotency_key,
      );
      await expect(recordsOf(db, s.tenant)).resolves.toMatchObject([
        {
          id: record.id,
          status: "unknown",
          error_code: "refused_after_unanswered",
        },
      ]);
      expect((await giftReceipt(db, s.gift)).receipt_status).toBe("pending");
      const staff = provider();
      const answer = await send(s, mailDeps(replay.url, staff.send));
      expect(answer.status).toBe("unknown");
      expect(staff.calls).toHaveLength(0);
      await expect(recordsOf(db, s.tenant)).resolves.toHaveLength(1);
    });

    it("F3: a local refusal on a repeat reads unknown too, and so does a first call's refusal after an attempt the transport reports unanswered; a refusal whose every attempt was answered still reads failed", async () => {
      const local = await side("LocalOnRepeat");
      const localRecord = await ended(local, 60);
      await age(localRecord.id, "submitting", 30);

      const p = provider([
        {
          ...refused(422),
          providerStatus: undefined,
          providerErrorName: undefined,
          refusedLocally: true,
        },
      ]);

      await mailPart(mailDeps(replay.url, p.send));
      expect(callsFor(p, local)).toHaveLength(1);
      expect((await recordsOf(db, local.tenant))[0]).toMatchObject({
        id: localRecord.id,
        status: "unknown",
        error_code: "refused_after_unanswered",
      });

      const timedOut = await side("TimedOutThenRefused");

      const first = await send(
        timedOut,
        mailDeps(
          replay.url,
          provider([{ ...refused(401), retryCount: 1, unansweredAttempts: 1 }])
            .send,
        ),
      );

      expect(first.status).toBe("unknown");
      expect((await recordsOf(db, timedOut.tenant))[0]).toMatchObject({
        status: "unknown",
        error_code: "refused_after_unanswered",
      });
      expect((await giftReceipt(db, timedOut.gift)).receipt_status).toBe(
        "pending",
      );

      const answered = await side("AnsweredThenRefused");

      const second = await send(
        answered,
        mailDeps(
          replay.url,
          provider([{ ...refused(422), retryCount: 1, unansweredAttempts: 0 }])
            .send,
        ),
      );

      expect(second.status).toBe("failed");
      expect((await recordsOf(db, answered.tenant))[0]).toMatchObject({
        status: "failed",
      });
    });

    it("F5: the sweep's limit counts only what the schedule can take up: behind 25 older open notices a pending receipt is listed and sent, and a notice past 23 hours still becomes unknown", async () => {
      const s = await side("BehindNotices");
      const record = await ended(s, 5);
      await age(record.id, "pending", null);
      await db.query(
        `INSERT INTO public.email_send_logs
           (tenant_id, idempotency_key, correlation_id, status, recipient_count,
            message_type, requested_at, retry_count, metadata, purpose,
            source_kind, source_id, recipient_kind, recipient_id, consent,
            request_digest)
         SELECT $1::UUID, 'p3-notice/' || $1::TEXT || '/' || n, pg_catalog.gen_random_uuid()::TEXT,
                'pending', 1, 'transactional',
                pg_catalog.clock_timestamp() - pg_catalog.make_interval(mins => 60 + n),
                0, '{}'::JSONB, 'correction_notice', 'operation_audit_event',
                pg_catalog.gen_random_uuid(), 'profile', pg_catalog.gen_random_uuid(),
                '{"allowed": true}'::JSONB, pg_catalog.repeat('a', 64)
           FROM pg_catalog.generate_series(0, 25) AS n`,
        [s.tenant],
      );
      await db.query(
        `UPDATE public.email_send_logs
            SET requested_at = pg_catalog.clock_timestamp() - INTERVAL '23 hours 30 minutes'
          WHERE tenant_id = $1::UUID AND idempotency_key = 'p3-notice/' || $1::TEXT || '/0'`,
        [s.tenant],
      );
      const p = provider([accepted()]);
      await runMailPart({
        supabaseAdmin: fileClient(),
        deps: mailDeps(replay.url, p.send),
      });
      const calls = callsFor(p, s);
      expect(calls).toHaveLength(1);
      expect(must(calls[0]).options.idempotencyKey).toBe(
        record.idempotency_key,
      );
      const records = await recordsOf(db, s.tenant);
      expect(records.filter((r) => r.purpose === "receipt")).toMatchObject([
        { id: record.id, status: "sent" },
      ]);
      const notices = records.filter((r) => r.purpose === "correction_notice");
      expect(notices).toHaveLength(26);
      expect(
        notices.filter((r) => r.status === "pending").map((r) => r.status),
      ).toHaveLength(25);
      expect(
        notices.filter((r) => r.status === "unknown").map((r) => r.error_code),
      ).toEqual(["not_taken_up"]);
    });

    it("F7: a pending record past 23 hours is not claimed by a staff send that comes before the sweep: no call, and the sweep then makes it unknown", async () => {
      const s = await side("PendingDayStaff");
      const past = new Date(Date.now() - (23 * 60 + 30) * 60_000);
      await send(
        s,
        mailDeps(replay.url, provider([noAnswer()]).send, { now: () => past }),
      );
      const [record] = await recordsOf(db, s.tenant);
      const id = must(record).id;
      await age(id, "pending", null);
      const staff = provider([accepted()]);
      const answer = await send(s, mailDeps(replay.url, staff.send));
      expect(staff.calls).toHaveLength(0);
      expect(answer.status).toBe("in_progress");
      await expect(recordsOf(db, s.tenant)).resolves.toMatchObject([
        { id, status: "pending" },
      ]);
      const p = provider();
      await mailPart(mailDeps(replay.url, p.send));
      expect(callsFor(p, s)).toHaveLength(0);
      await expect(recordsOf(db, s.tenant)).resolves.toMatchObject([
        { id, status: "unknown", error_code: "not_taken_up" },
      ]);
    });

    it("p3-crash (Q2), a changed address: the rebuilt request is not the stored one, so nothing is called, the record becomes unknown and the gift stays pending", async () => {
      const s = await side("Moved");
      const record = await ended(s, 5);
      await age(record.id, "pending", null);
      await db.query("UPDATE public.donors SET email = $2 WHERE id = $1", [
        s.donor,
        `moved-${s.tenant.slice(0, 8)}@example.test`,
      ]);
      const p = provider();
      await mailPart(mailDeps(replay.url, p.send));
      expect(callsFor(p, s)).toHaveLength(0);
      const [after] = await recordsOf(db, s.tenant);
      expect(after).toMatchObject({
        id: record.id,
        status: "unknown",
        error_code: "request_changed",
        request_digest: record.request_digest,
      });
      expect(JSON.stringify(after)).not.toMatch(/@/);
      await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
        receipt_status: "pending",
      });
      const moved = await side("MovedSubmitting");
      const second = await ended(moved, 60);
      await age(second.id, "submitting", 30);
      await db.query("UPDATE public.donors SET email = $2 WHERE id = $1", [
        moved.donor,
        `moved-${moved.tenant.slice(0, 8)}@example.test`,
      ]);
      const q = provider();
      await mailPart(mailDeps(replay.url, q.send));
      expect(callsFor(q, moved)).toHaveLength(0);
      expect((await recordsOf(db, moved.tenant))[0]).toMatchObject({
        status: "unknown",
        error_code: "request_changed",
      });
    });

    it("p3-crash: a gift moved to another donor after its record was opened is not sent, even to the same name and address; the record becomes unknown", async () => {
      const s = await side("Rematched");
      const record = await ended(s, 5);
      await age(record.id, "pending", null);
      await db.query("UPDATE public.donors SET email = $2 WHERE id = $1", [
        s.donor,
        `p3-former-${s.tenant.slice(0, 8)}@example.test`,
      ]);

      const party = readRowId(
        (
          await db.query(
            "INSERT INTO public.parties (tenant_id, display_name) VALUES ($1, 'Giver Rematched') RETURNING id",
            [s.tenant],
          )
        ).rows[0],
      );

      const donor = readRowId(
        (
          await db.query(
            `INSERT INTO public.donors (tenant_id, party_id, name, email)
           VALUES ($1, $2, $3, $4) RETURNING id`,
            [s.tenant, party, "Giver Rematched", s.email],
          )
        ).rows[0],
      );

      await db.query(
        "UPDATE public.staged_gifts SET donor_id = $2 WHERE id = $1",
        [s.gift, donor],
      );
      const p = provider();
      await mailPart(mailDeps(replay.url, p.send));
      expect(callsFor(p, s)).toHaveLength(0);
      expect((await recordsOf(db, s.tenant))[0]).toMatchObject({
        id: record.id,
        status: "unknown",
        recipient_id: s.donor,
      });
    });

    it("W8-R42 (item 1): a do-not-contact set after open and before the take-up is decided afresh: no call, the record becomes suppressed by the road a refusal at open takes, and the gift reads as a refused first send leaves it; an unchanged recipient beside it is sent once under its stored key (D-18: AL-2677 WP4b Wave 3: the suppression audit entry is now the send log id and its details, written through record_mail_suppression_audit, so the check reads recordId)", async () => {
      const s = await side("RefusedLater");
      const record = await ended(s, 5);
      await age(record.id, "pending", null);
      const kept = await side("KeptLater");
      const keptRecord = await ended(kept, 5);
      await age(keptRecord.id, "pending", null);
      const first = await side("RefusedFirst");
      await db.query(
        "UPDATE public.donors SET do_not_contact = true WHERE id = ANY($1::uuid[])",
        [[s.donor, first.donor]],
      );
      await send(first, mailDeps(replay.url, provider().send));
      const audits: NonNullable<Parameters<typeof mailDeps>[2]>["audits"] = [];
      const p = provider([accepted()]);
      await mailPart(mailDeps(replay.url, p.send, { audits }));
      expect(callsFor(p, s)).toHaveLength(0);
      const [after] = await recordsOf(db, s.tenant);
      expect(after).toMatchObject({
        id: record.id,
        status: "suppressed",
        error_code: "do_not_contact",
        error_message: null,
        idempotency_key: record.idempotency_key,
        request_digest: record.request_digest,
      });
      expect(must(after).consent).toMatchObject({
        allowed: false,
        reason: "do_not_contact",
        flags: { do_not_contact: true },
      });
      expect(JSON.stringify(after)).not.toMatch(/@/);
      const secondReceipt = await giftReceipt(db, s.gift);
      const firstReceipt = await giftReceipt(db, first.gift);
      expect(secondReceipt).toEqual(firstReceipt);
      await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
        receipt_status: "suppressed",
        receipt_send_log_id: null,
        last_error_code: "do_not_contact",
      });
      expect(audits.filter((a) => a.recordId === record.id)).toMatchObject([
        { details: { reason: "do_not_contact", recordId: record.id } },
      ]);
      expect(JSON.stringify(audits)).not.toMatch(/@/);
      const keptCalls = callsFor(p, kept);
      expect(keptCalls).toHaveLength(1);
      expect(must(keptCalls[0]).options.idempotencyKey).toBe(
        keptRecord.idempotency_key,
      );
      expect((await recordsOf(db, kept.tenant))[0]).toMatchObject({
        id: keptRecord.id,
        status: "sent",
      });
      await expect(recordsOf(db, s.tenant)).resolves.toHaveLength(1);
      const again = provider();
      await mailPart(mailDeps(replay.url, again.send));
      expect(callsFor(again, s)).toHaveLength(0);
      expect(callsFor(again, kept)).toHaveLength(0);
    });

    it("W8-R42 (item 1): a refusal decided afresh for a send that may already have reached the provider (submitting, left for ten minutes) makes no call; the record becomes unknown, not suppressed, the gift stays pending, and a staff send calls nothing (D-18: AL-2677 WP4b Wave 3 fix W5: the refusal is audited as a suppressed send through record_mail_suppression_audit, as every skipped send is)", async () => {
      const s = await side("RefusedAfterCall");
      const record = await ended(s, 60);
      await age(record.id, "submitting", 30);
      await db.query(
        "UPDATE public.donors SET do_not_contact = true WHERE id = $1",
        [s.donor],
      );
      const p = provider();
      await mailPart({
        ...mailDeps(replay.url, p.send),
        audit: suppressionAudit(serviceClient(replay.url)),
      });
      expect(callsFor(p, s)).toHaveLength(0);
      expect(
        (
          await db.query(
            `SELECT tenant_id, user_id, action, details->>'reason' AS reason
               FROM public.audit_logs
              WHERE resource_type = 'email_send' AND resource_id = $1`,
            [record.id],
          )
        ).rows,
      ).toEqual([
        {
          tenant_id: s.tenant,
          user_id: null,
          action: "email_send_suppressed",
          reason: "do_not_contact",
        },
      ]);
      const [after] = await recordsOf(db, s.tenant);
      expect(after).toMatchObject({
        id: record.id,
        status: "unknown",
        error_code: "refused_after_call",
        error_message: null,
      });
      expect(must(after).consent).toMatchObject({
        allowed: false,
        reason: "do_not_contact",
      });
      expect((await giftReceipt(db, s.gift)).receipt_status).toBe("pending");
      const staff = provider();
      const answer = await send(s, mailDeps(replay.url, staff.send));
      expect(answer.status).toBe("unknown");
      expect(staff.calls).toHaveLength(0);
      await expect(recordsOf(db, s.tenant)).resolves.toHaveLength(1);
    });

    it("W8-R42: a record of one organization whose source is another organization's gift is not rebuilt from that gift, its donor or its profile; nothing is sent, the record is left, and past 23 hours it becomes unknown", async () => {
      const a = await side("OwnOrganization");
      const b = await side("OtherOrganization");
      const record = await ended(a, 5);
      await db.query(
        `UPDATE public.email_send_logs
            SET source_id = $2, staged_gift_id = $2, recipient_id = $3
          WHERE id = $1`,
        [record.id, b.gift, b.donor],
      );
      await age(record.id, "pending", null);
      const otherGift = await giftReceipt(db, b.gift);
      const p = provider();
      const result = await mailPart(mailDeps(replay.url, p.send));
      expect(result.failures).toBeGreaterThanOrEqual(1);
      expect(callsFor(p, a)).toHaveLength(0);
      expect(callsFor(p, b)).toHaveLength(0);
      expect(JSON.stringify(p.calls)).not.toContain(b.email);
      expect((await recordsOf(db, a.tenant))[0]).toMatchObject({
        id: record.id,
        status: "pending",
        source_id: b.gift,
        request_digest: record.request_digest,
      });
      await expect(recordsOf(db, b.tenant)).resolves.toHaveLength(0);
      await expect(giftReceipt(db, b.gift)).resolves.toEqual(otherGift);
      await pastTheDay(record.id, "pending", null);
      const later = provider();
      await mailPart(mailDeps(replay.url, later.send));
      expect(callsFor(later, a)).toHaveLength(0);
      expect(JSON.stringify(later.calls)).not.toContain(b.email);
      expect((await recordsOf(db, a.tenant))[0]).toMatchObject({
        id: record.id,
        status: "unknown",
        error_code: "not_taken_up",
      });
      await expect(giftReceipt(db, b.gift)).resolves.toEqual(otherGift);
    });
  },
);
