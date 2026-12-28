import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import type { EmailSendResult } from "@asym/email/types";

import { runMailPart } from "../../../../packages/api/src/email/mail-part";
import { sweepOnly } from "./mail-sweep-fixture";
import { removeTenantsAndLogins } from "./money-proofs-lane-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  replica,
  seedTwoTenants,
} from "./wp8a-rest2a-harness";
import type { Side } from "./wp8a-rest2a-harness";
import { receiptFiles, receiptTransport } from "./wp8b-3-mail-file-fixture";
import {
  MAIL_PART_WAIT_MS,
  SENDER,
  accepted,
  holdMailPart,
  mailDeps,
  noAnswer,
  refused,
  releaseMailPart,
  serviceClient,
} from "./wp8b-3-p3-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

const ORGANIZATIONS = 28;
const BUSY_MAILS = 10;
const STEADY_MAILS = 8;
const TIME_FOR = 30;

describe.skipIf(!ADMIN_URL)(
  "AL-2671: one run of the mail schedule reaches every organization in a backlog of more than 25 (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const files = receiptFiles(db);
    const { receiptClient, verifyTransport } = receiptTransport();
    const service = { ...serviceClient(ADMIN_URL), storage: files.storage };
    const sides: Side[] = [];
    const busy: string[] = [];
    const steady: string[] = [];
    const others: string[] = [];
    const usedKeys: (string | undefined)[] = [];

    const tenants = () => sides.map((side) => side.tenant);

    let minutes = 0;

    async function owed(side: Side) {
      minutes += 1;
      const { stagedGiftId } = await files.posted(side);
      await db.query(
        `UPDATE private.receipt_reissues AS q
            SET requested_at = timestamptz '2000-01-01T00:00:00Z' + make_interval(mins => $3)
           FROM public.posted_gifts AS g
          WHERE g.tenant_id = $1 AND g.staged_gift_id = $2
            AND q.tenant_id = g.tenant_id AND q.posted_gift_id = g.id`,
        [side.tenant, stagedGiftId, minutes],
      );

      return stagedGiftId;
    }

    beforeAll(async () => {
      await db.connect();
      await holdMailPart(db);

      while (sides.length < ORGANIZATIONS) {
        await db.query("BEGIN");
        const { A, B } = await seedTwoTenants(db);
        await db.query("COMMIT");
        sides.push(A, B);
      }

      const mails = [
        { gifts: busy, count: BUSY_MAILS },
        { gifts: steady, count: STEADY_MAILS },
      ];

      for (const [n, side] of sides.entries()) {
        const { gifts, count } = mails[n] ?? { gifts: others, count: 1 };

        for (let mail = 0; mail < count; mail += 1) {
          gifts.push(await owed(side));
        }
      }
    }, MAIL_PART_WAIT_MS);

    afterAll(async () => {
      try {
        await db.query("ROLLBACK");

        const { rows } = await db.query<{ id: string }>(
          "SELECT DISTINCT user_id AS id FROM authz.memberships WHERE tenant_id = ANY ($1::uuid[])",
          [tenants()],
        );

        await removeTenantsAndLogins(db, {
          tenants: tenants(),
          users: rows.map((row) => row.id),
        });
        await releaseMailPart(db);
      } finally {
        await db.end();
      }
    }, MAIL_PART_WAIT_MS);

    async function run(answerTo: (apiKey: string) => EmailSendResult) {
      const calls: (string | undefined)[] = [];

      const rpc: typeof service.rpc = async (name, args) =>
        name === "mail_delivery_sweep"
          ? {
              error: null,
              data: await sweepOnly(db, tenants(), Number(args?.p_limit)),
            }
          : await service.rpc(name, args);

      const deps = mailDeps(ADMIN_URL, async (apiKey, options) => {
        calls.push(options.idempotencyKey);

        return answerTo(apiKey);
      });

      const result = await runMailPart({
        supabaseAdmin: receiptClient({ ...service, rpc }, "resend"),
        deps: {
          ...deps,
          readSender: async (tenant) => ({ ...SENDER, apiKey: tenant }),
        },
        budgetMs: TIME_FOR,
        now: () => calls.length,
      });

      verifyTransport();
      usedKeys.push(...calls);

      return result;
    }

    async function giftsWith(status: string) {
      const { rows } = await db.query<{ gift: string }>(
        `SELECT staged_gift_id AS gift FROM public.email_send_logs
          WHERE tenant_id = ANY ($1::uuid[]) AND status = $2
          ORDER BY sent_at, claimed_at`,
        [tenants(), status],
      );

      return rows.map((row) => row.gift);
    }

    it("sends one mail of each organization before a second of any, and leaves the rest when its time is up", async () => {
      await expect(run(accepted)).resolves.toMatchObject({
        listed: TIME_FOR,
        sent: TIME_FOR,
        failures: 0,
        left: 14,
      });
      await expect(giftsWith("sent")).resolves.toEqual([
        busy[0],
        steady[0],
        ...others,
        busy[1],
        steady[1],
      ]);
    }, 120_000);

    it("stops after five mails of an organization whose key the provider refuses, and sends everyone else's", async () => {
      const broken = sides[0]?.tenant;

      await expect(
        run((apiKey) => (apiKey === broken ? refused(401) : accepted())),
      ).resolves.toMatchObject({ called: 11, sent: 6, left: 3 });
      await expect(giftsWith("failed")).resolves.toEqual(busy.slice(2, 7));

      const sent = await giftsWith("sent");
      expect(sent.slice(TIME_FOR)).toEqual(steady.slice(2));
    }, 120_000);

    it("sends the rest in the next run, and every mail had one key of its own", async () => {
      await expect(run(accepted)).resolves.toMatchObject({ sent: 3, left: 0 });

      const sent = await giftsWith("sent");
      const mails = BUSY_MAILS + STEADY_MAILS + others.length;
      expect(sent.slice(-3)).toEqual(busy.slice(7));
      expect(usedKeys).toHaveLength(mails);
      expect(new Set(usedKeys).size).toBe(mails);
    }, 120_000);

    it("ends after 25 mails in a row that nobody answers, whichever organizations they belong to", async () => {
      await db.query("BEGIN");
      await replica(
        db,
        `UPDATE public.email_send_logs
            SET status = 'pending', claimed_at = NULL, sent_at = NULL,
                resend_message_id = NULL, requested_at = now() - interval '1 hour'
          WHERE tenant_id = ANY ($1::uuid[])`,
        [tenants()],
      );
      await db.query("COMMIT");

      await expect(run(noAnswer)).resolves.toMatchObject({
        called: 25,
        sent: 0,
        left: 19,
      });
    }, 120_000);
  },
);
