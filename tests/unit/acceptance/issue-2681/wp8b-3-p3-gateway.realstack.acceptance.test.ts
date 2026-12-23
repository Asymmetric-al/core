import { Client } from "pg";
import { receiptFiles } from "./wp8b-3-mail-file-fixture";
import { openMailReplay } from "./wp8b-mail-migration-replay";
import { afterAll, beforeAll, describe, expect, it, test, vi } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  receiptClient,
  registerMailGuard,
  SENDER,
  accepted,
  giftReceipt,
  mailDeps,
  noAnswer,
  provider,
  recordsOf,
  refused,
  serviceClient,
} from "./wp8b-3-p3-harness";
import { EMAIL_CONSENT_RULE_VERSION } from "../../../../packages/api/src/email/consent";
import { sendStagedGiftReceipt } from "../../../../packages/api/src/giving/receipts";

import type { EmailSendResult } from "@asym/email/types";
import type { SuppressionAuditEntry } from "../../../../packages/api/src/email/gateway";
import { readRow, readRowId, readRows, readText } from "./postgres-result";

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new TypeError("Missing required fixture value");
  }

  return value;
}

registerMailGuard();

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 WP8b 3 P3: one delivery record per submission, committed before the provider is called (real stack)",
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
      client: ReturnType<typeof fileClient> = fileClient(),
    ) =>
      sendStagedGiftReceipt({
        supabaseAdmin: receiptClient(client),
        tenantId: s.tenant,
        stagedGiftId: s.gift,
        mail: deps,
      });

    const noAddress = (value: unknown) =>
      expect(JSON.stringify(value)).not.toMatch(/@/);

    const historyOf = async (tenant: string) =>
      readRows(
        (
          await db.query(
            `SELECT email_send_log_id, status, consent_snapshot, consent_snapshot::text AS text
               FROM public.communication_events WHERE tenant_id = $1 ORDER BY created_at, id`,
            [tenant],
          )
        ).rows,
      );

    const snapshotOf = (record: ReturnType<typeof readRow>) => ({
      snapshot_version: 1,
      preferred_language: "en",
      ...readRow(record.consent),
    });

    async function openedOnly(label: string) {
      const s = await side(label);
      const p = provider();
      const client = fileClient();
      await expect(
        send(s, mailDeps(replay.url, p.send), {
          ...client,
          rpc: async (name, params) =>
            name === "mail_delivery_claim_anchored"
              ? {
                  data: null,
                  error: {
                    code: "57P01",
                    message: "stopped before the claim",
                    details: undefined,
                  },
                }
              : await client.rpc(name, params),
        }),
      ).rejects.toThrow("stopped before the claim");
      expect(p.calls).toHaveLength(0);
      expect(must((await recordsOf(db, s.tenant))[0]).status).toBe("pending");

      return s;
    }

    const setFlag = (donor: string, flag: "do_not_contact" | "do_not_email") =>
      db.query(`UPDATE public.donors SET ${flag} = true WHERE id = $1`, [
        donor,
      ]);

    const suppress = async (
      s: { tenant: string; email: string },
      type: string,
      group: string | null = null,
    ) =>
      readRowId(
        (
          await db.query(
            `INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, source, group_id)
             VALUES ($1, $2, $3, 'resend', $4) RETURNING id`,
            [s.tenant, s.email, type, group],
          )
        ).rows[0],
      );

    beforeAll(async () => {
      replay = await openMailReplay(ADMIN_URL);
      db = new Client({ connectionString: replay.url });
      await db.connect();
      files = receiptFiles(db);
    }, 120_000);

    afterAll(async () => {
      await db?.end();
      await replay?.close();
    });

    it("p3-failed-call (1180): a refused call leaves one failed record naming its recipient, its verdict and its template, and the gift reads failed", async () => {
      const s = await side("Failed");
      const p = provider([refused(422)]);
      const answer = await send(s, mailDeps(replay.url, p.send));
      expect(answer.status).toBe("failed");
      expect(p.calls).toHaveLength(1);
      const records = await recordsOf(db, s.tenant);
      expect(records).toHaveLength(1);
      const r = must(records[0]);
      expect(r).toMatchObject({
        status: "failed",
        purpose: "receipt",
        source_kind: "staged_gift",
        source_id: s.gift,
        staged_gift_id: s.gift,
        recipient_kind: "donor",
        recipient_id: s.donor,
        error_code: "validation_error",
      });
      expect(r.consent).toMatchObject({
        allowed: true,
        message_type: "transactional",
      });
      expect(r.request_digest).toMatch(/^[0-9a-f]{64}$/);
      expect(answer.sendLogId).toBe(r.id);
      expect(must(p.calls[0]).options.idempotencyKey).toBe(r.idempotency_key);
      await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
        receipt_status: "failed",
        receipt_send_log_id: r.id,
      });
    });

    it("point D: a call with no answer never reads failed; the record stays submitting and the gift stays pending", async () => {
      const s = await side("NoAnswer");
      const p = provider([noAnswer()]);
      const answer = await send(s, mailDeps(replay.url, p.send));
      expect(answer.status).toBe("in_progress");
      const r = must((await recordsOf(db, s.tenant))[0]);
      expect(r.status).toBe("submitting");
      await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
        receipt_status: "pending",
        receipt_send_log_id: null,
      });
      const thrown = await side("Thrown");
      const q = provider([new Error("socket hang up")]);
      await send(thrown, mailDeps(replay.url, q.send));
      expect(must((await recordsOf(db, thrown.tenant))[0]).status).toBe(
        "submitting",
      );
    });

    it("a key the provider says was used for another body makes the record unknown, and the gift stays pending", async () => {
      const s = await side("Conflict");

      const conflict: EmailSendResult = {
        success: false,
        correlationId: "c",
        recipientCount: 1,
        providerStatus: 409,
        providerErrorName: "invalid_idempotent_request",
        errors: [{ code: "conflict", message: "Same key, different body." }],
      };

      const answer = await send(
        s,
        mailDeps(replay.url, provider([conflict]).send),
      );

      expect(answer.status).toBe("unknown");
      expect(must((await recordsOf(db, s.tenant))[0]).status).toBe("unknown");
      expect((await giftReceipt(db, s.gift)).receipt_status).toBe("pending");
    });

    it("p3-two-senders: two staff sends of one receipt at once make one record and one call", async () => {
      const s = await side("Two");
      let release: () => void = () => undefined;

      const held = new Promise<void>((resolve) => {
        release = resolve;
      });

      const p = provider([
        async () => {
          await held;

          return accepted();
        },
      ]);

      const deps = mailDeps(replay.url, p.send);
      const first = send(s, deps);
      await vi.waitFor(() => expect(p.calls).toHaveLength(1), {
        timeout: 20_000,
      });
      const second = await send(s, deps);
      release();
      const answers = [await first, second].map((a) => a.status).sort();
      expect(answers).toEqual(["in_progress", "sent"]);
      expect(p.calls).toHaveLength(1);
      const records = await recordsOf(db, s.tenant);
      expect(records).toHaveLength(1);
      expect(must(records[0]).status).toBe("sent");
    });

    it("p3-consent: do-not-contact, a bounce and do-not-email suppress with no call; a newsletter opt-out does not stop a receipt", async () => {
      const blocked = await side("Blocked");
      await db.query(
        "UPDATE public.donors SET do_not_contact = true WHERE id = $1",
        [blocked.donor],
      );
      const p = provider();
      const audits: Pick<SuppressionAuditEntry, "recordId" | "details">[] = [];
      expect(
        (await send(blocked, mailDeps(replay.url, p.send, { audits }))).status,
      ).toBe("suppressed");
      const r = must((await recordsOf(db, blocked.tenant))[0]);
      expect(r).toMatchObject({
        status: "suppressed",
        error_code: "do_not_contact",
      });
      expect(r.consent).toMatchObject({
        allowed: false,
        reason: "do_not_contact",
        flags: { do_not_contact: true, do_not_email: false },
      });
      await expect(giftReceipt(db, blocked.gift)).resolves.toMatchObject({
        receipt_status: "suppressed",
        last_error_code: "do_not_contact",
      });
      expect(audits).toHaveLength(1);
      noAddress(audits);

      const bounced = await side("Bounced");

      const suppression = readRowId(
        (
          await db.query(
            `INSERT INTO public.email_suppressions (tenant_id, email, suppression_type, source)
           VALUES ($1, $2, 'bounce', 'resend') RETURNING id`,
            [bounced.tenant, bounced.email],
          )
        ).rows[0],
      );

      expect((await send(bounced, mailDeps(replay.url, p.send))).status).toBe(
        "suppressed",
      );
      expect(
        must((await recordsOf(db, bounced.tenant))[0]).consent,
      ).toMatchObject({
        allowed: false,
        reason: "suppressed",
        suppression_type: "bounce",
        suppressions: [{ id: suppression, type: "bounce" }],
      });

      const optedOut = await side("OptedOut");
      await setFlag(optedOut.donor, "do_not_email");
      expect((await send(optedOut, mailDeps(replay.url, p.send))).status).toBe(
        "suppressed",
      );
      expect(must((await recordsOf(db, optedOut.tenant))[0])).toMatchObject({
        status: "suppressed",
        error_code: "do_not_email",
        consent: {
          allowed: false,
          reason: "do_not_email",
          flags: { do_not_contact: false, do_not_email: true },
        },
      });
      await expect(giftReceipt(db, optedOut.gift)).resolves.toMatchObject({
        receipt_status: "suppressed",
        last_error_code: "do_not_email",
      });
      expect(p.calls).toHaveLength(0);

      const unsubscribed = await side("Unsubscribed");
      await suppress(unsubscribed, "unsubscribe");
      expect(
        (await send(unsubscribed, mailDeps(replay.url, p.send))).status,
      ).toBe("sent");
      expect(p.calls).toHaveLength(1);
    });

    it("AL-555: the history says why do-not-contact, a bounce and do-not-email stopped a receipt, and shows the list opt-out that did not", async () => {
      const p = provider();

      const blocked = await side("WhyBlocked");
      await setFlag(blocked.donor, "do_not_contact");
      const bounced = await side("WhyBounced");
      const bounce = await suppress(bounced, "bounce");
      const optedOut = await side("WhyOptedOut");
      await setFlag(optedOut.donor, "do_not_email");
      const leftList = await side("WhyLeftList");

      const list = readRowId(
        (
          await db.query(
            "INSERT INTO public.email_suppression_groups (tenant_id, name) VALUES ($1, 'News') RETURNING id",
            [leftList.tenant],
          )
        ).rows[0],
      );

      const left = await suppress(leftList, "unsubscribe", list);

      const cases = [
        {
          s: blocked,
          sent: "suppressed",
          status: "suppressed",
          why: {
            allowed: false,
            reason: "do_not_contact",
            flags: { donor_found: true, do_not_contact: true },
          },
        },
        {
          s: bounced,
          sent: "suppressed",
          status: "suppressed",
          why: {
            allowed: false,
            reason: "suppressed",
            suppression_type: "bounce",
            suppressions: [{ id: bounce, type: "bounce" }],
          },
        },
        {
          s: optedOut,
          sent: "suppressed",
          status: "suppressed",
          why: {
            allowed: false,
            reason: "do_not_email",
            message_type: "transactional",
            rule_version: EMAIL_CONSENT_RULE_VERSION,
            flags: { do_not_email: true },
          },
        },
        {
          s: leftList,
          sent: "sent",
          status: "sent",
          why: {
            allowed: true,
            suppressions: [{ id: left, type: "unsubscribe" }],
          },
        },
      ];

      for (const { s, sent, status, why } of cases) {
        expect((await send(s, mailDeps(replay.url, p.send))).status).toBe(sent);
        const record = must((await recordsOf(db, s.tenant))[0]);
        const rows = await historyOf(s.tenant);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          email_send_log_id: record.id,
          status,
          consent_snapshot: why,
        });
        expect(must(rows[0]).consent_snapshot).toEqual(snapshotOf(record));
        noAddress(rows);
      }

      expect(p.calls).toHaveLength(1);
    });

    it("AL-555: an opt-out after a send leaves the old snapshot as it was, and the next mail has the new value", async () => {
      const s = await side("LaterOptOut");
      const p = provider();
      await send(s, mailDeps(replay.url, p.send));
      const [before] = await historyOf(s.tenant);
      expect(must(before).consent_snapshot).toMatchObject({
        flags: { do_not_email: false },
      });

      await setFlag(s.donor, "do_not_email");
      const next = await files.nextGift(s);
      await send(
        { tenant: s.tenant, gift: next.gift },
        mailDeps(replay.url, p.send),
      );

      const rows = await historyOf(s.tenant);
      expect(rows).toHaveLength(2);
      expect(rows[0]).toEqual(before);
      expect(must(rows[1]).consent_snapshot).toMatchObject({
        allowed: false,
        reason: "do_not_email",
        flags: { do_not_email: true },
      });
      expect(p.calls).toHaveLength(1);
    });

    it("AL-555: a receipt opened as allowed and refused at the next attempt reads suppressed with both answers", async () => {
      const s = await openedOnly("LateRefusal");
      const opened = must((await recordsOf(db, s.tenant))[0]);
      await setFlag(s.donor, "do_not_contact");
      const p = provider();
      expect((await send(s, mailDeps(replay.url, p.send))).status).toBe(
        "suppressed",
      );

      const record = must((await recordsOf(db, s.tenant))[0]);
      expect(record).toMatchObject({
        id: opened.id,
        status: "suppressed",
        consent: { reason: "do_not_contact", at_open: opened.consent },
      });
      await expect(historyOf(s.tenant)).resolves.toMatchObject([
        { status: "suppressed", consent_snapshot: snapshotOf(record) },
      ]);
      expect(p.calls).toHaveLength(0);
    });

    it("AL-555: a receipt still allowed at the next attempt keeps the evaluation that let it go", async () => {
      const s = await openedOnly("LateAllowed");
      const opened = must((await recordsOf(db, s.tenant))[0]);
      const left = await suppress(s, "unsubscribe");
      const p = provider();
      expect((await send(s, mailDeps(replay.url, p.send))).status).toBe("sent");

      const record = must((await recordsOf(db, s.tenant))[0]);
      expect(record.consent).toMatchObject({
        allowed: true,
        suppressions: [{ id: left, type: "unsubscribe" }],
        at_open: opened.consent,
      });
      await expect(historyOf(s.tenant)).resolves.toMatchObject([
        { consent_snapshot: snapshotOf(record) },
      ]);
      expect(p.calls).toHaveLength(1);
    });

    it("AL-555: a refusal after a call that may have gone out leaves the snapshot alone and the record unknown", async () => {
      const s = await side("RefusedAfterCall");
      await send(s, mailDeps(replay.url, provider([noAnswer()]).send));
      const before = must((await historyOf(s.tenant))[0]);
      await db.query(
        "UPDATE public.email_send_logs SET claimed_at = now() - interval '11 minutes' WHERE tenant_id = $1",
        [s.tenant],
      );
      await setFlag(s.donor, "do_not_contact");
      const p = provider();
      await send(s, mailDeps(replay.url, p.send));

      expect(must((await recordsOf(db, s.tenant))[0])).toMatchObject({
        status: "unknown",
        error_code: "refused_after_call",
      });
      await expect(historyOf(s.tenant)).resolves.toEqual([
        { ...before, status: "unknown" },
      ]);
      expect(p.calls).toHaveLength(0);
    });

    it("AL-555: when the history cannot be written, the receipt stays pending and nothing is called", async () => {
      const s = await openedOnly("HistoryFails");
      const before = await historyOf(s.tenant);
      await suppress(s, "unsubscribe");
      const p = provider();
      await db.query(
        "ALTER TABLE public.communication_events ADD CONSTRAINT forced_failure CHECK (false) NOT VALID",
      );

      try {
        await expect(send(s, mailDeps(replay.url, p.send))).rejects.toThrow(
          "forced_failure",
        );
      } finally {
        await db.query(
          "ALTER TABLE public.communication_events DROP CONSTRAINT forced_failure",
        );
      }

      expect(p.calls).toHaveLength(0);
      expect(must((await recordsOf(db, s.tenant))[0])).toMatchObject({
        status: "pending",
        consent: { suppressions: [] },
      });
      await expect(historyOf(s.tenant)).resolves.toEqual(before);
    });

    it("p3-missing-sender: with no sender the record reads not_sent and nothing is called; once connected the next send follows it", async () => {
      const s = await side("NoSender");
      const p = provider();
      await expect(
        send(s, mailDeps(replay.url, p.send, { sender: null })),
      ).rejects.toMatchObject({ status: 409 });
      expect(p.calls).toHaveLength(0);
      const first = must((await recordsOf(db, s.tenant))[0]);
      expect(first).toMatchObject({
        status: "not_sent",
        error_code: "sender_missing",
      });
      expect((await send(s, mailDeps(replay.url, p.send))).status).toBe("sent");
      const records = await recordsOf(db, s.tenant);
      expect(records).toHaveLength(2);
      expect(records[1]).toMatchObject({ status: "sent", resend_of: first.id });
      expect(must(records[1]).idempotency_key).toBe(
        `${readText(first.idempotency_key)}/after/${readRowId(first)}`,
      );
    });

    it("p3-other-org: one organization cannot open, claim or settle a record for another's gift, donor or record", async () => {
      const a = await side("OrgA");
      const b = await side("OrgB");
      const client = fileClient();

      const request = {
        purpose: "receipt",
        submission_key: `donation-receipt/${b.tenant}/${a.donation}/${a.gift}`,
        source_kind: "staged_gift",
        source_id: a.gift,
        staged_gift_id: a.gift,
        recipient_kind: "donor",
        recipient_id: a.donor,
        consent: { allowed: true },
        sender_ready: true,
        request_digest: "a".repeat(64),
      };

      expect(
        (
          await client.rpc("mail_delivery_open_anchored", {
            p_expected_tenant_id: b.tenant,
            p_request: request,
            p_source_id: a.gift,
          })
        ).error,
      ).toMatchObject({ code: "42501", message: "mail_anchor_not_found" });

      const ownGiftOtherDonor = {
        ...request,
        submission_key: `donation-receipt/${b.tenant}/${b.donation}/${b.gift}`,
        source_id: b.gift,
        staged_gift_id: b.gift,
      };

      expect(
        (
          await client.rpc("mail_delivery_open_anchored", {
            p_expected_tenant_id: b.tenant,
            p_request: ownGiftOtherDonor,
            p_source_id: b.gift,
          })
        ).error,
      ).toMatchObject({ code: "42501", message: "mail_anchor_not_found" });
      await expect(recordsOf(db, b.tenant)).resolves.toHaveLength(0);
      await send(a, mailDeps(replay.url, provider([refused(422)]).send));
      const record = must((await recordsOf(db, a.tenant))[0]);
      expect(
        (
          await client.rpc("mail_delivery_claim_anchored", {
            p_expected_tenant_id: b.tenant,
            p_id: record.id,
            p_source_id: a.gift,
            p_request_digest: record.request_digest,
            p_consent: null,
            p_refusal_message: null,
            p_take_up: false,
            p_withhold: null,
          })
        ).error,
      ).toMatchObject({ code: "42501", message: "mail_anchor_not_found" });
      expect(
        (
          await client.rpc("mail_delivery_settle_anchored", {
            p_expected_tenant_id: b.tenant,
            p_id: record.id,
            p_source_id: a.gift,
            p_outcome: "sent",
            p_claimed_at: null,
            p_message_id: "msg_other",
            p_error_code: null,
            p_error_message: null,
          })
        ).error,
      ).toMatchObject({ code: "42501", message: "mail_anchor_not_found" });
      expect(must((await recordsOf(db, a.tenant))[0]).status).toBe("failed");
    });

    it("p3-resend (40) and Q1 on a failed receipt: the staff send opens its own record with its own key, sends, and says so", async () => {
      const s = await side("Resend");
      const p = provider([refused(422), accepted()]);
      expect((await send(s, mailDeps(replay.url, p.send))).status).toBe(
        "failed",
      );
      const again = await send(s, mailDeps(replay.url, p.send));
      expect(again.status).toBe("sent");
      expect(p.calls).toHaveLength(2);
      const pair = await recordsOf(db, s.tenant);
      const failed = must(pair[0]);
      const resent = must(pair[1]);
      expect(failed.status).toBe("failed");
      expect(resent).toMatchObject({ status: "sent", resend_of: failed.id });
      expect(must(p.calls[1]).options.idempotencyKey).toBe(
        resent.idempotency_key,
      );
      expect(resent.idempotency_key).not.toBe(failed.idempotency_key);
      expect(again.sendLogId).toBe(resent.id);
      await expect(giftReceipt(db, s.gift)).resolves.toMatchObject({
        receipt_status: "sent",
        receipt_send_log_id: resent.id,
      });
    });

    it("Q1 on a sent receipt: the staff send answers already sent and makes no call and no record", async () => {
      const s = await side("Already");
      const p = provider();
      expect((await send(s, mailDeps(replay.url, p.send))).status).toBe("sent");
      const again = await send(s, mailDeps(replay.url, p.send));
      expect(again.status).toBe("already_sent");
      expect(p.calls).toHaveLength(1);
      const records = await recordsOf(db, s.tenant);
      expect(records).toHaveLength(1);
      expect(again.sendLogId).toBe(must(records[0]).id);
    });

    it("Q2: the record, its verdict, its error text and the gateway's audit hold no address; the call carries only the record mark", async () => {
      const s = await side("NoAddress");

      const leaky: EmailSendResult = {
        success: false,
        correlationId: "c",
        recipientCount: 1,
        providerStatus: 422,
        providerErrorName: "validation_error",
        errors: [
          { code: "validation_error", message: `Invalid to: ${s.email}` },
        ],
      };

      const p = provider([leaky]);
      await send(s, mailDeps(replay.url, p.send));

      const raw = (
        await db.query<{ row: string }>(
          "SELECT row_to_json(l)::text AS row FROM public.email_send_logs AS l WHERE tenant_id = $1",
          [s.tenant],
        )
      ).rows.map((row) => row.row);

      expect(raw).toHaveLength(1);
      expect(raw[0]).not.toContain("@");
      expect((await giftReceipt(db, s.gift)).last_error_message).not.toContain(
        "@",
      );
      expect(must(p.calls[0]).options.to).toMatchObject({ email: s.email });
      expect(must(p.calls[0]).options.tags).toEqual([
        { name: "asym_record", value: "1" },
      ]);
      expect(must(p.calls[0]).options.customArgs).toBeUndefined();
      expect(JSON.stringify(must(p.calls[0]).options.tags)).not.toContain(
        s.tenant,
      );
      await expect(
        db.query(
          `INSERT INTO public.email_send_logs
             (tenant_id, idempotency_key, correlation_id, status, purpose, source_kind, source_id,
              staged_gift_id, recipient_kind, recipient_id, consent, request_digest, metadata)
           VALUES ($1, 'k-address', 'c', 'pending', 'receipt', 'staged_gift', $2, $2, 'donor', $3,
                   '{"allowed": true}', repeat('a', 64), jsonb_build_object('to', $4::text))`,
          [s.tenant, s.gift, s.donor, s.email],
        ),
      ).rejects.toMatchObject({ code: "23514" });
    });

    it("a second gift of one donor gets its own record and key", async () => {
      const s = await side("TwoGifts");
      const other = await files.nextGift(s);
      const p = provider();
      await send(s, mailDeps(replay.url, p.send));
      await send(
        { tenant: s.tenant, gift: other.gift },
        mailDeps(replay.url, p.send),
      );
      expect(p.calls).toHaveLength(2);
      expect(new Set(p.calls.map((c) => c.options.idempotencyKey)).size).toBe(
        2,
      );
      expect(SENDER.fromEmail).toBe(must(p.calls[0]).options.from.email);
    });
  },
);
