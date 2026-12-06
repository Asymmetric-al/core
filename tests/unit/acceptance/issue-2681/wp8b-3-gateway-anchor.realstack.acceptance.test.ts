import { randomUUID } from "node:crypto";
import pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  mailSide,
  provider,
  type MailSide,
} from "./wp8b-3-p3-harness";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies the local database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "stored mail gateway anchors (20261229010000_mail_gateway_anchors.sql)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    let a: MailSide, b: MailSide;
    beforeAll(() => db.connect());
    afterAll(() => db.end());
    beforeEach(async () => {
      await db.query("BEGIN");
      a = await mailSide(db, "AnchorA");
      b = await mailSide(db, "AnchorB");
    });
    afterEach(async () => {
      await db.query("ROLLBACK");
    });

    async function call(fn: string, args: unknown[]) {
      await db.query("SAVEPOINT rpc");
      try {
        await db.query("SET LOCAL ROLE service_role");
        const sql = args.map((_, i) => "$" + (i + 1)).join(",");
        const { rows } = await db.query(
          "SELECT public." + fn + "(" + sql + ") AS result",
          args,
        );
        await db.query("RESET ROLE");
        await db.query("RELEASE SAVEPOINT rpc");
        return rows[0].result;
      } catch (err) {
        await db.query("ROLLBACK TO SAVEPOINT rpc");
        await db.query("RELEASE SAVEPOINT rpc");
        throw err;
      }
    }
    const denied = { code: "42501", message: "mail_anchor_not_found" };
    function request(s: MailSide) {
      return {
        purpose: "receipt",
        source_kind: "staged_gift",
        source_id: s.gift,
        staged_gift_id: s.gift,
        recipient_kind: "donor",
        recipient_id: s.donor,
        submission_key: "receipt/" + s.gift,
        consent: { allowed: true },
        sender_ready: true,
        request_digest: "recorded",
      };
    }
    const open = (s: MailSide, patch: Record<string, unknown> = {}) =>
      call("mail_delivery_open_anchored", [
        s.gift,
        { ...request(s), ...patch },
      ]);
    const claim = (id: string, source: string) =>
      call("mail_delivery_claim_anchored", [
        id,
        source,
        "recorded",
        null,
        null,
        null,
        false,
      ]);
    const settle = (id: string, source: string, stamp: string) =>
      call("mail_delivery_settle_anchored", [
        id,
        source,
        "sent",
        "provider-message",
        null,
        null,
        stamp,
      ]);
    const repair = (gift: string, src: string) =>
      call("mail_delivery_repair_anchored", [gift, "receipt", src]);
    async function ledger() {
      return (
        await db.query(
          "SELECT id,tenant_id,status,resend_message_id FROM public.email_send_logs WHERE tenant_id=ANY($1::uuid[]) ORDER BY id",
          [[a.tenant, b.tenant]],
        )
      ).rows;
    }
    it("opens only for the stored gift, its donation and donor", async () => {
      const mail = provider();
      for (const patch of [
        { recipient_id: b.donor },
        { staged_gift_id: b.gift },
        { source_id: b.gift },
        { source_id: randomUUID() },
        { resend_of: randomUUID() },
        { artifact_id: randomUUID() },
        { template_version_id: randomUUID() },
      ]) {
        await expect(open(a, patch)).rejects.toMatchObject(denied);
      }
      expect(await ledger()).toEqual([]);
      expect(mail.calls).toHaveLength(0);
      const own = await open(a);
      expect(await ledger()).toEqual([
        {
          id: own.id,
          tenant_id: a.tenant,
          status: "pending",
          resend_message_id: null,
        },
      ]);
    });
    it("claims and settles only the named delivery and its own source, then repairs only the same gift", async () => {
      const r = await open(a);
      const before = await ledger();
      for (const other of [b.gift, randomUUID()]) {
        await expect(claim(r.id, other)).rejects.toMatchObject(denied);
      }
      expect(await ledger()).toEqual(before);
      const leased = await claim(r.id, a.gift);
      expect(leased.claimed).toBe(true);
      const pending = await ledger();
      for (const other of [b.gift, randomUUID()]) {
        await expect(
          settle(r.id, other, leased.claimed_at),
        ).rejects.toMatchObject(denied);
      }
      expect(await ledger()).toEqual(pending);
      const mail = provider();
      await mail.send("fixture", {
        to: { email: a.email },
        from: { email: "receipts@example.test" },
        subject: "Receipt",
        html: "receipt",
        idempotencyKey: r.id,
      });
      expect(mail.calls).toHaveLength(1);
      expect(await settle(r.id, a.gift, leased.claimed_at)).toMatchObject({
        status: "sent",
        current_claim: true,
      });
      expect(
        (
          await db.query(
            "UPDATE public.staged_gifts SET receipt_status='pending',receipt_send_log_id=NULL WHERE id=$1 RETURNING id",
            [a.gift],
          )
        ).rowCount,
      ).toBe(1);
      for (const other of [b.gift, randomUUID()])
        await expect(repair(a.gift, other)).rejects.toMatchObject(denied);
      expect(await repair(a.gift, a.gift)).toMatchObject({
        repaired: true,
        id: r.id,
      });
      expect(
        (
          await db.query(
            "SELECT receipt_send_log_id FROM public.staged_gifts WHERE id=$1",
            [b.gift],
          )
        ).rows,
      ).toEqual([{ receipt_send_log_id: null }]);
    });
  },
);
