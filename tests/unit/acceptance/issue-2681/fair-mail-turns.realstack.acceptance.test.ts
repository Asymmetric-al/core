import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { z } from "zod";

import {
  MAIL_PART_LIMIT,
  runMailPart,
} from "../../../../packages/api/src/email/mail-part";
import { receiptProjectionDigest } from "../../../../packages/api/src/receipt-files/publication";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  attempt,
  inTx,
  outcomeOf,
  replica,
  role,
  seedTwoTenants,
  worker,
} from "./wp8a-rest2a-harness";
import type { Side } from "./wp8a-rest2a-harness";
import { receiptFiles, receiptTransport } from "./wp8b-3-mail-file-fixture";
import {
  MAIL_PART_WAIT_MS,
  holdMailPart,
  mailDeps,
  provider,
  releaseMailPart,
  serviceClient,
} from "./wp8b-3-p3-harness";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const BULK = MAIL_PART_LIMIT + 5;
const QUIET = 3;
const PROJECT = receiptProjectionDigest([[1, "Project"]]);
const PARTNER = receiptProjectionDigest([[1, "Field partner"]]);

const LISTS = ["rows", "reissues", "receipt_requests", "targets"] as const;

const listedMail = z.array(
  z.looseObject({ tenant_id: z.string(), staged_gift_id: z.string() }),
);

const sweepAnswer = z.object({
  rows: listedMail,
  reissues: listedMail,
  receipt_requests: listedMail,
  targets: listedMail,
});

describe.skipIf(!ADMIN_URL)(
  "AL-2671 FR-33: every organization's due receipt mail gets a turn in the first run of the mail schedule (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const files = receiptFiles(db);
    const { receiptClient, verifyTransport } = receiptTransport();
    const service = { ...serviceClient(ADMIN_URL), storage: files.storage };
    const tenants: string[] = [];
    const workers: string[] = [];
    let bulk: Side;
    let quiet: Side;
    let older: string[] = [];
    let newer: string[] = [];

    async function committed(work: () => Promise<void>) {
      await db.query("BEGIN");

      try {
        await work();
        await db.query("COMMIT");
      } catch (error) {
        await db.query("ROLLBACK");
        throw error;
      }
    }

    async function owed(side: Side, count: number, since: string) {
      await db.query("BEGIN");
      const missionary = await worker(db, side, "standard");
      await db.query("COMMIT");
      workers.push(missionary);
      const gifts: string[] = [];

      while (gifts.length < count) {
        const gift = await files.posted(side, { missionary });
        files.projections.set(gift.key, PARTNER);
        await db.query(
          `UPDATE private.receipt_reissues AS q
              SET requested_at = $3::timestamptz + make_interval(mins => $4)
             FROM public.posted_gifts AS g
            WHERE g.tenant_id = $1 AND g.staged_gift_id = $2
              AND q.tenant_id = g.tenant_id AND q.posted_gift_id = g.id`,
          [side.tenant, gift.stagedGiftId, since, gifts.length],
        );
        gifts.push(gift.stagedGiftId);
      }

      return gifts;
    }

    beforeAll(async () => {
      await db.connect();
      await holdMailPart(db);
      await committed(async () => {
        ({ A: bulk, B: quiet } = await seedTwoTenants(db));
      });
      tenants.push(bulk.tenant, quiet.tenant);
      older = await owed(bulk, BULK, "2000-01-01T00:00:00Z");
      newer = await owed(quiet, QUIET, "2000-06-01T00:00:00Z");
    }, MAIL_PART_WAIT_MS);

    afterAll(async () => {
      try {
        await db.query("ROLLBACK");

        const { rows } = await db.query<{ id: string }>(
          "SELECT DISTINCT user_id AS id FROM authz.memberships WHERE tenant_id = ANY ($1::uuid[])",
          [tenants],
        );

        await removeTenantsAndLogins(db, {
          tenants,
          users: rows.map((row) => row.id),
        });
        await releaseMailPart(db);
      } finally {
        await db.end();
      }
    });

    async function setAsideOthers() {
      const mine = [bulk.tenant, quiet.tenant];
      await replica(
        db,
        `UPDATE private.receipt_reissues
            SET mail_disposition = 'held', active_dispatch_id = NULL
          WHERE tenant_id <> ALL ($1::uuid[])`,
        [mine],
      );
      await replica(
        db,
        `UPDATE public.email_send_logs SET status = 'failed'
          WHERE status IN ('pending', 'submitting') AND tenant_id <> ALL ($1::uuid[])`,
        [mine],
      );
    }

    async function answerTo(limit: number) {
      await role(db, null);
      await db.query("SELECT set_config('app.current_tenant_id', '', true)");
      await role(db, "service_role");

      const answer = outcomeOf(
        await attempt(
          db,
          "SELECT public.mail_delivery_sweep($1, 'receipt', 'staged_gift') AS r",
          [limit],
        ),
      );

      await role(db, null);

      return sweepAnswer.parse(answer);
    }

    async function sweep(limit = MAIL_PART_LIMIT) {
      const swept = await answerTo(limit);

      return Object.fromEntries(
        LISTS.map((list) => [
          list,
          swept[list].map((mail) => mail.staged_gift_id),
        ]),
      );
    }

    const holdReceipt = (session: Client, gift: string | undefined) =>
      session.query(
        `SELECT q.id FROM private.receipt_reissues AS q
           JOIN public.posted_gifts AS g ON g.tenant_id = q.tenant_id AND g.id = q.posted_gift_id
          WHERE g.staged_gift_id = $1
            FOR UPDATE OF q`,
        [gift],
      );

    const inTurns = (first: string[], second: string[], limit: number) =>
      Array.from({ length: BULK }, (_, turn) => [first[turn], second[turn]])
        .flat()
        .filter((id) => id !== undefined)
        .slice(0, limit);

    async function noTargets() {
      await replica(
        db,
        "UPDATE private.receipt_reissues SET mail_disposition = 'opened' WHERE tenant_id = ANY ($1::uuid[])",
        [[bulk.tenant, quiet.tenant]],
      );
    }

    async function askFor(gifts: string[]) {
      await replica(
        db,
        `WITH asked AS (
           INSERT INTO public.workflow_dispatch_requests (
             id, tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, status
           )
           SELECT gen_random_uuid(), s.tenant_id, 'contributions', 'contributions/receipt-resend.requested',
                  'staged_gift', s.id::text, 'receipt-resend/single/' || s.id, 'dispatched'
             FROM public.staged_gifts AS s
            WHERE s.id = ANY ($1::uuid[])
           RETURNING id, tenant_id, subject_id
         )
         UPDATE private.receipt_reissues AS q
            SET active_dispatch_id = a.id,
                dispatch_until = now() - interval '20 hours' + make_interval(mins => o.n::integer)
           FROM asked AS a
           JOIN unnest($1::uuid[]) WITH ORDINALITY AS o(id, n) ON o.id::text = a.subject_id
           JOIN public.posted_gifts AS g ON g.staged_gift_id = o.id
          WHERE q.tenant_id = g.tenant_id AND q.posted_gift_id = g.id`,
        [gifts],
      );
    }

    async function withoutFile(gifts: string[]) {
      await replica(
        db,
        `UPDATE public.gift_receipt_files AS r
            SET status = 'pending', pending_reason = 'render_failed', sha256 = NULL,
                byte_size = NULL, rendered_at = NULL
           FROM public.gift_receipt_facts AS f, public.posted_gifts AS g
          WHERE f.tenant_id = r.tenant_id AND f.id = r.facts_id
            AND g.tenant_id = f.tenant_id AND g.id = f.posted_gift_id
            AND g.staged_gift_id = ANY ($1::uuid[])`,
        [gifts],
      );
    }

    async function issueAgain() {
      await db.query(
        `UPDATE public.parties AS p SET do_not_publish = true
           FROM public.missionaries AS m
          WHERE m.id = ANY ($1::uuid[]) AND p.tenant_id = m.tenant_id AND p.id = m.party_id`,
        [workers],
      );
      await db.query("SELECT private.process_receipt_reissues(1000)");

      const { rows } = await db.query<{ gift: string; facts: string }>(
        `SELECT g.staged_gift_id AS gift, q.successor_facts_id AS facts
           FROM private.receipt_reissues AS q
           JOIN public.posted_gifts AS g ON g.tenant_id = q.tenant_id AND g.id = q.posted_gift_id
          WHERE q.previous_facts_id IS NOT NULL AND q.tenant_id = ANY ($1::uuid[])`,
        [[bulk.tenant, quiet.tenant]],
      );

      const facts = new Map(rows.map((row) => [row.gift, row.facts]));
      const gifts = [...older, ...newer];

      for (const [n, gift] of gifts.entries()) {
        const side = n < BULK ? bulk : quiet;

        const file = await files.readyFile(side.tenant, gift, facts.get(gift));

        files.projections.set(file.storage_key, PROJECT);
      }

      await replica(
        db,
        `UPDATE private.receipt_reissues AS q
            SET requested_at = timestamptz '2000-01-01T00:00:00Z' + make_interval(mins => o.n::integer)
           FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, n)
           JOIN public.posted_gifts AS g ON g.staged_gift_id = o.id
          WHERE q.tenant_id = g.tenant_id AND q.posted_gift_id = g.id AND q.previous_facts_id IS NOT NULL`,
        [gifts],
      );
    }

    async function refundPart(gifts: string[]) {
      await replica(
        db,
        `UPDATE public.donations AS d SET refund_amount = 1
           FROM public.staged_gifts AS s
          WHERE s.id = ANY ($1::uuid[]) AND d.tenant_id = s.tenant_id AND d.id = s.donation_id`,
        [gifts],
      );
    }

    async function setReissues(
      gifts: string[],
      change: string,
      status: string,
    ) {
      await replica(
        db,
        `UPDATE private.receipt_reissues AS q SET ${change}
           FROM public.posted_gifts AS g
          WHERE g.staged_gift_id = ANY ($1::uuid[]) AND q.previous_facts_id IS NOT NULL
            AND q.tenant_id = g.tenant_id AND q.posted_gift_id = g.id`,
        [gifts],
      );
      await replica(
        db,
        "UPDATE public.staged_gifts SET receipt_status = $2 WHERE id = ANY ($1::uuid[])",
        [gifts, status],
      );
    }

    it("new receipts: an organization with a few newer mails is listed from the second place although another has more older ones than a run takes", () =>
      inTx(db, async () => {
        await setAsideOthers();

        const swept = await sweep();

        expect(swept.targets).toEqual(inTurns(older, newer, MAIL_PART_LIMIT));
      }));

    it("new receipts: a mail that cannot go out yet does not use up its organization's turn", () =>
      inTx(db, async () => {
        await setAsideOthers();
        await withoutFile(newer.slice(0, 2));

        await expect(sweep(2)).resolves.toMatchObject({
          targets: [older[0], newer[2]],
        });
      }));

    it("new receipts: a mail whose gift was refunded in part since does not use up its organization's turn although its file is ready", () =>
      inTx(db, async () => {
        await setAsideOthers();
        await refundPart(newer.slice(0, 1));

        await expect(sweep(2)).resolves.toMatchObject({
          targets: [older[0], newer[1]],
        });
      }));

    it("new receipts: a mail another session holds is left for later and does not use up its organization's turn", async () => {
      const other = new Client({ connectionString: ADMIN_URL });
      await other.connect();

      try {
        await other.query("BEGIN");
        await holdReceipt(other, newer[0]);

        await inTx(db, async () => {
          await setAsideOthers();

          await expect(sweep(2)).resolves.toMatchObject({
            targets: [older[0], newer[1]],
          });
        });
      } finally {
        await other.end();
      }
    });

    it("new receipts: an organization alone fills the whole run, oldest first, and a mail that waits for its next attempt is not listed", () =>
      inTx(db, async () => {
        await setAsideOthers();
        await withoutFile(newer);
        await db.query(
          `UPDATE private.receipt_reissues AS q SET next_attempt_at = now() + interval '30 minutes'
             FROM public.posted_gifts AS g
            WHERE g.staged_gift_id = $1 AND q.tenant_id = g.tenant_id AND q.posted_gift_id = g.id`,
          [older[0]],
        );

        await expect(sweep()).resolves.toMatchObject({
          targets: older.slice(1, MAIL_PART_LIMIT + 1),
        });
      }));

    it("mails left unfinished: an organization with a few newer ones is listed from the second place although another has more older ones than a run takes", () =>
      inTx(db, async () => {
        await setAsideOthers();
        await noTargets();
        await replica(
          db,
          `INSERT INTO public.email_send_logs (
             tenant_id, idempotency_key, correlation_id, purpose, source_kind, source_id,
             staged_gift_id, recipient_kind, recipient_id, status, claimed_at, consent, requested_at
           )
           SELECT s.tenant_id, 'donation-receipt/' || s.id, s.id::text, 'receipt', 'staged_gift', s.id,
                  s.id, 'donor', s.donor_id,
                  CASE WHEN n % 2 = 0 THEN 'submitting' ELSE 'pending' END,
                  CASE WHEN n % 2 = 0 THEN now() - interval '11 minutes' END,
                  '{"allowed":true}'::jsonb,
                  now() - interval '20 hours' + make_interval(mins => n::integer)
             FROM unnest($1::uuid[]) WITH ORDINALITY AS g(id, n)
             JOIN public.staged_gifts AS s ON s.id = g.id`,
          [[...older, ...newer]],
        );

        await expect(sweep()).resolves.toMatchObject({
          rows: inTurns(older, newer, MAIL_PART_LIMIT),
          targets: [],
        });
      }));

    it("receipts that staff asked for: an organization with a few newer requests is listed from the second place although another has more older ones than a run takes", () =>
      inTx(db, async () => {
        await setAsideOthers();
        await noTargets();
        await askFor([...older, ...newer]);

        await expect(sweep()).resolves.toMatchObject({
          receipt_requests: inTurns(older, newer, MAIL_PART_LIMIT),
        });
      }));

    it("receipts that staff asked for: a request another session holds does not use up its organization's turn", async () => {
      const other = new Client({ connectionString: ADMIN_URL });
      await other.connect();

      try {
        await committed(() => askFor(inTurns(older, newer, 4)));
        await other.query("BEGIN");
        await holdReceipt(other, newer[0]);

        await inTx(db, async () => {
          await setAsideOthers();

          await expect(sweep(2)).resolves.toMatchObject({
            receipt_requests: [older[0], newer[1]],
          });
        });
      } finally {
        await other.end();
        await committed(async () => {
          await replica(
            db,
            "UPDATE private.receipt_reissues SET active_dispatch_id = NULL, dispatch_until = NULL WHERE tenant_id = ANY ($1::uuid[])",
            [tenants],
          );
          await replica(
            db,
            "DELETE FROM public.workflow_dispatch_requests WHERE tenant_id = ANY ($1::uuid[])",
            [tenants],
          );
        });
      }
    });

    it("receipts that staff asked for: one that has expired is ended and is its organization's turn", () =>
      inTx(db, async () => {
        await setAsideOthers();
        await noTargets();
        await askFor([...older.slice(0, 2), ...newer.slice(0, 1)]);
        await replica(
          db,
          "UPDATE public.workflow_dispatch_requests SET status = 'dead_letter' WHERE subject_id = $1",
          [older[0]],
        );

        await expect(sweep(2)).resolves.toMatchObject({
          receipt_requests: [newer[0]],
        });
        await expect(
          db.query(
            "SELECT tenant_id FROM private.receipt_reissues WHERE dispatch_error = 'receipt_request_expired' AND tenant_id = ANY ($1::uuid[])",
            [tenants],
          ),
        ).resolves.toMatchObject({ rows: [{ tenant_id: bulk.tenant }] });
      }));

    it("receipts issued again after a worker is hidden: an organization with a few newer ones is listed from the second place although another has more older ones than a run takes", () =>
      inTx(db, async () => {
        await setAsideOthers();
        await issueAgain();

        await expect(sweep()).resolves.toMatchObject({
          reissues: inTurns(older, newer, MAIL_PART_LIMIT),
          targets: [],
        });
      }));

    it("receipts issued again: one that cannot go out yet does not use up its organization's turn", () =>
      inTx(db, async () => {
        await setAsideOthers();
        await issueAgain();
        await setReissues(
          newer.slice(0, 1),
          "mail_reason = 'money'",
          "pending",
        );
        await refundPart(newer.slice(0, 1));

        await expect(sweep(2)).resolves.toMatchObject({
          reissues: [older[0], newer[1]],
        });
      }));

    it("receipts issued again: one that is settled for staff is its organization's turn", () =>
      inTx(db, async () => {
        await setAsideOthers();
        await issueAgain();
        await setReissues(older.slice(0, 1), "mail_reason = 'label'", "sent");

        await expect(sweep(2)).resolves.toMatchObject({
          reissues: [newer[0]],
        });
      }));

    it("receipts issued again: those whose first mail stays uncertain take no place from another organization's", () =>
      inTx(db, async () => {
        await setAsideOthers();
        await issueAgain();
        await setReissues(older, "mail_disposition = 'uncertain'", "failed");

        await expect(sweep(QUIET)).resolves.toMatchObject({ reissues: newer });
      }));

    it("a run with six places sends all three mails of the quiet organization and the three oldest of the busy one", async () => {
      const mail = provider();
      const places = 2 * QUIET;

      const rpc: typeof service.rpc = async (name, args) => {
        if (name !== "mail_delivery_sweep") {
          return await service.rpc(name, args);
        }

        expect(args).toMatchObject({ p_limit: places });

        const data = await inTx(db, async () => {
          await setAsideOthers();

          return await answerTo(places);
        });

        return { error: null, data };
      };

      const result = await runMailPart({
        supabaseAdmin: receiptClient({ ...service, rpc }, "resend"),
        deps: mailDeps(ADMIN_URL, mail.send),
        limit: places,
      });

      verifyTransport();
      expect(result).toMatchObject({ failures: 0, deferred: 0, sent: places });

      const { rows } = await db.query<{ gift: string }>(
        `SELECT staged_gift_id AS gift FROM public.email_send_logs
          WHERE tenant_id = ANY ($1::uuid[]) AND status = 'sent'
          ORDER BY sent_at`,
        [[bulk.tenant, quiet.tenant]],
      );

      expect(rows.map((row) => row.gift)).toEqual(
        inTurns(older, newer, places),
      );
    }, 120_000);
  },
);
