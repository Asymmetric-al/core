import { randomUUID } from "node:crypto";

import { Client } from "pg";
import type { QueryResult } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { evaluateEmailConsent } from "../../../../packages/api/src/email/consent";
import { readRow, readRowId, readRows } from "./postgres-result";
import { openMailReplay } from "./wp8b-mail-migration-replay";
import { sendPriorBuildReceipt } from "./wp8b-3-legacy-receipt-fixture";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  MAIL_PART_WAIT_MS,
  holdMailPart,
  mailDeps,
  mailSide,
  provider,
  receiptClient,
  recordsOf,
  registerMailGuard,
  releaseMailPart,
  removeMailSides,
  serviceClient,
} from "./wp8b-3-p3-harness";
import type { MailSide } from "./wp8b-3-p3-harness";

const MIGRATION = "20270268054000_al2350_list_opt_out_scope.sql";
const ROLLBACK = `rollback_${MIGRATION}`;

const list = async (db: Client, tenant: string, name: string = randomUUID()) =>
  readRowId(
    (
      await db.query(
        "INSERT INTO public.email_suppression_groups (tenant_id,name) VALUES ($1,$2) RETURNING id",
        [tenant, name],
      )
    ).rows[0],
  );

const optOut = (
  db: Client,
  tenant: string,
  email: string,
  group: string | null,
) =>
  db.query(
    "INSERT INTO public.email_suppressions (tenant_id,email,suppression_type,group_id,source) VALUES ($1,$2,'unsubscribe',$3,'import')",
    [tenant, email, group],
  );

const optOutsOf = async (db: Client, tenant: string) =>
  readRows(
    (
      await db.query(
        "SELECT email,suppression_type,group_id FROM public.email_suppressions WHERE tenant_id=$1 ORDER BY suppression_type,group_id NULLS LAST",
        [tenant],
      )
    ).rows,
  );

const leaveLists = (db: Client, tenant: string, email: string, count: number) =>
  db.query(
    `WITH lists AS (
       INSERT INTO public.email_suppression_groups (tenant_id,name)
       SELECT $1,'List '||n FROM generate_series(1,$3::int) n RETURNING id)
     INSERT INTO public.email_suppressions (tenant_id,email,suppression_type,group_id)
     SELECT $1,$2,'unsubscribe',id FROM lists`,
    [tenant, email, count],
  );

registerMailGuard();

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job supplies its database",
  () => expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2350: an opt-out from one email list on PostgreSQL",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const sides: MailSide[] = [];

    const side = async (label: string) => {
      const created = await mailSide(db, label);
      sides.push(created);

      return created;
    };

    const undone = async (work: () => Promise<void>) => {
      await db.query("BEGIN");

      try {
        await work();
      } finally {
        await db.query("ROLLBACK");
      }
    };

    const refusal = async (work: () => Promise<QueryResult>) => {
      await db.query("SAVEPOINT refused");

      try {
        await work();

        return null;
      } catch (error) {
        return readRow(error);
      } finally {
        await db.query("ROLLBACK TO SAVEPOINT refused");
      }
    };

    const ask = (
      s: MailSide,
      suppressionGroupId: string | null,
      messageType: "marketing" | "transactional" = "marketing",
    ) =>
      evaluateEmailConsent({
        supabaseAdmin: receiptClient(serviceClient(ADMIN_URL), "consent"),
        tenantId: s.tenant,
        email: s.email.toUpperCase(),
        donorId: s.donor,
        messageType,
        suppressionGroupId,
      });

    const stopped = {
      allowed: false,
      reason: "suppressed",
      suppressionType: "unsubscribe",
    };

    beforeAll(async () => {
      await db.connect();
      await holdMailPart(db);
    }, MAIL_PART_WAIT_MS);

    afterAll(async () => {
      await removeMailSides(db, sides);
      await releaseMailPart(db);
      await db.end();
    });

    it("one address holds an opt-out from each of two lists and one from all marketing, and never the same one twice", async () => {
      const s = await side("ManyLists");

      await undone(async () => {
        const prayer = await list(db, s.tenant);
        const building = await list(db, s.tenant);

        for (const group of [prayer, building, null]) {
          await optOut(db, s.tenant, s.email, group);
          await expect(
            refusal(() =>
              optOut(db, s.tenant, ` ${s.email.toUpperCase()} `, group),
            ),
          ).resolves.toMatchObject({ code: "23505" });
        }

        await expect(optOutsOf(db, s.tenant)).resolves.toHaveLength(3);
      });
    });

    it("an opt-out names a list of its own organization or none", async () => {
      const s = await side("OwnList");
      const other = await side("OtherList");

      await undone(async () => {
        for (const group of [await list(db, other.tenant), randomUUID()]) {
          await expect(
            refusal(() => optOut(db, s.tenant, s.email, group)),
          ).resolves.toMatchObject({
            code: "23503",
            constraint: "email_suppressions_group_id_fkey",
          });
        }
      });
    });

    it("the gate stops the list that was left and lets another list through, until the address leaves all marketing", async () => {
      const s = await side("Gate");
      const other = await side("GateElsewhere");
      const prayer = await list(db, s.tenant);
      const building = await list(db, s.tenant);
      const foreign = await list(db, other.tenant);
      await optOut(db, s.tenant, s.email, prayer);

      await expect(ask(s, prayer)).resolves.toEqual(stopped);
      await expect(ask(s, building)).resolves.toEqual({ allowed: true });
      await expect(ask(s, null)).resolves.toEqual(stopped);
      await expect(ask(s, foreign)).resolves.toEqual(stopped);
      await expect(ask(s, randomUUID())).resolves.toEqual(stopped);
      await expect(ask(s, prayer, "transactional")).resolves.toEqual({
        allowed: true,
      });

      await optOut(db, s.tenant, s.email, null);

      await expect(ask(s, building)).resolves.toEqual(stopped);
      await expect(ask(s, building, "transactional")).resolves.toEqual({
        allowed: true,
      });
    });

    it("a bounce and a complaint are still written once each, beside the opt-outs, and stop every list and receipts", async () => {
      const s = await side("Events");
      const prayer = await list(db, s.tenant);
      const building = await list(db, s.tenant);
      const p = provider();
      await sendPriorBuildReceipt({
        supabaseAdmin: receiptClient(serviceClient(ADMIN_URL)),
        tenantId: s.tenant,
        stagedGiftId: s.gift,
        mail: mailDeps(ADMIN_URL, p.send),
      });
      const [log] = await recordsOf(db, s.tenant);
      await optOut(db, s.tenant, s.email, prayer);

      for (const type of [
        "email.bounced",
        "email.bounced",
        "email.complained",
        "email.complained",
      ]) {
        const answer = await db.query(
          "SELECT public.mail_delivery_apply_event($1::jsonb) AS result",
          [
            JSON.stringify({
              event_id: randomUUID(),
              type,
              message_id: readRow(log).resend_message_id,
              occurred_at: new Date().toISOString(),
              recipients: [s.email],
            }),
          ],
        );

        expect(readRow(answer.rows[0]).result).toMatchObject({
          suppression: "written",
        });
      }

      await expect(optOutsOf(db, s.tenant)).resolves.toMatchObject([
        { suppression_type: "bounce", group_id: null },
        { suppression_type: "spam", group_id: null },
        { suppression_type: "unsubscribe", group_id: prayer },
      ]);
      const bounceOrSpam: unknown = expect.stringMatching(/^(bounce|spam)$/);

      await expect(ask(s, building)).resolves.toMatchObject({
        allowed: false,
        suppressionType: bounceOrSpam,
      });
      await expect(ask(s, null, "transactional")).resolves.toMatchObject({
        allowed: false,
        suppressionType: bounceOrSpam,
      });
    });

    it.each([
      ["private.mail_suppressions_normalize()"],
      ["private.mail_addresses_scrub(500, 15)"],
    ])(
      "%s merges two spellings of one opt-out and keeps the opt-outs from other lists",
      async (command) => {
        const s = await side("Spellings");

        await undone(async () => {
          const prayer = await list(db, s.tenant);
          const building = await list(db, s.tenant);
          await db.query("SET LOCAL session_replication_role = replica");

          for (const [email, group] of [
            [s.email, prayer],
            [s.email.toUpperCase(), prayer],
            [` ${s.email.toUpperCase()}`, building],
            [` ${s.email}`, null],
            [`${s.email} `, null],
          ] as const) {
            await optOut(db, s.tenant, email, group);
          }

          await db.query("SET LOCAL session_replication_role = origin");
          await db.query(`SELECT ${command}`);

          const rows = await optOutsOf(db, s.tenant);
          expect(rows.map((row) => row.email)).toEqual([
            s.email,
            s.email,
            s.email,
          ]);
          expect(new Set(rows.map((row) => row.group_id))).toEqual(
            new Set([prayer, building, null]),
          );
        });
      },
    );

    it("a deleted list leaves its opt-outs stopping all marketing, and is kept while an address on it already left all marketing", async () => {
      const s = await side("DeletedList");

      await undone(async () => {
        const prayer = await list(db, s.tenant);
        await optOut(db, s.tenant, s.email, prayer);

        const remove = () =>
          db.query("DELETE FROM public.email_suppression_groups WHERE id=$1", [
            prayer,
          ]);

        await db.query("SAVEPOINT one_list");
        await optOut(db, s.tenant, s.email, null);
        await expect(refusal(remove)).resolves.toMatchObject({ code: "23505" });
        await db.query("ROLLBACK TO SAVEPOINT one_list");

        await remove();
        await expect(optOutsOf(db, s.tenant)).resolves.toEqual([
          { email: s.email, suppression_type: "unsubscribe", group_id: null },
        ]);
      });
    });

    it("leaving 150 lists stops no receipt and no invitation; past the 150 blocks the gate reads, both refuse", async () => {
      const s = await side("FullAddress");
      await leaveLists(db, s.tenant, s.email, 150);

      const invited = async () => {
        await db.query("BEGIN");

        try {
          await db.query(
            "SELECT set_config('app.current_tenant_id',$1::text,true)",
            [s.tenant],
          );

          return readRow(
            (
              await db.query(
                "SELECT private.member_invitation_handoff_allowed($1,$2) AS allowed",
                [s.tenant, s.email],
              )
            ).rows[0],
          ).allowed;
        } finally {
          await db.query("ROLLBACK");
        }
      };

      await expect(ask(s, null, "transactional")).resolves.toEqual({
        allowed: true,
      });
      await expect(invited()).resolves.toBe(true);

      await optOut(db, s.tenant, s.email, null);

      await expect(ask(s, null, "transactional")).rejects.toThrow(
        "more rows carry the address than the read takes",
      );
      await expect(invited()).resolves.toBe(false);
    });
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2350: the migration on a database that already holds opt-outs",
  () => {
    let replay: Awaited<ReturnType<typeof openMailReplay>>;
    const db = () => new Client({ connectionString: replay.url });

    beforeAll(async () => {
      replay = await openMailReplay(ADMIN_URL, MIGRATION);
    }, 240_000);

    afterAll(async () => {
      await replay?.close();
    });

    it("keeps every row and every function's owner and grants, and its rollback restores what was there or changes nothing", async () => {
      const client = db();
      await client.connect();

      try {
        const tenant = randomUUID();
        await client.query(
          "INSERT INTO public.tenants (id,name,slug) VALUES ($1::uuid,'Upgrade',$1::uuid::text)",
          [tenant],
        );
        const prayer = await list(client, tenant);
        const building = await list(client, tenant);
        await optOut(client, tenant, "older@example.test", null);
        await optOut(client, tenant, "listed@example.test", prayer);
        await client.query(
          "INSERT INTO public.email_suppressions (tenant_id,email,suppression_type,source,reason) SELECT $1,'older@example.test',t,'resend','Permanent' FROM unnest(ARRAY['bounce','spam','manual']) t",
          [tenant],
        );

        const rows = async () =>
          readRows(
            (
              await client.query(
                "SELECT to_jsonb(s) AS row FROM public.email_suppressions s ORDER BY id",
              )
            ).rows,
          );

        const functions = async () =>
          readRows(
            (
              await client.query(
                `SELECT p.oid::regprocedure::text AS name, p.proowner::regrole::text AS owner,
                        p.proacl::text AS grants, p.prosecdef, p.provolatile, p.proparallel, p.proconfig,
                        pg_get_functiondef(p.oid) AS body
                   FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
                  WHERE n.nspname IN ('public','private','tenant_guard','authz') AND p.prokind='f'
                    AND position('email_suppressions' IN p.prosrc)>0 ORDER BY 1`,
              )
            ).rows,
          );

        const rules = async () =>
          readRows(
            (
              await client.query(
                `SELECT pg_get_indexdef(indexrelid) AS rule FROM pg_index
                  WHERE indrelid IN ('public.email_suppressions'::regclass,'public.email_suppression_groups'::regclass)
                 UNION ALL
                 SELECT conname||' '||convalidated||' '||pg_get_constraintdef(oid) FROM pg_constraint
                  WHERE conrelid='public.email_suppressions'::regclass ORDER BY 1`,
              )
            ).rows,
          );

        const before = {
          rows: await rows(),
          functions: await functions(),
          rules: await rules(),
        };

        const withoutBody = (all: typeof before.functions) =>
          all.map(({ body: _body, ...rest }) => rest);

        replay.apply(MIGRATION);

        await expect(rows()).resolves.toEqual(before.rows);
        const after = await functions();
        expect(withoutBody(after)).toEqual(withoutBody(before.functions));
        expect(new Set(after.map(({ name }) => name))).toEqual(
          new Set([
            "private.mail_addresses_scrub(integer,integer)",
            "private.mail_suppressions_normalize()",
            "private.member_invitation_handoff_allowed(uuid,text)",
            "mail_delivery_apply_event(jsonb)",
            "staff_receipt_delivery_states(uuid[],boolean)",
          ]),
        );
        expect(
          after.filter(
            ({ body }, index) => body === before.functions[index]?.body,
          ),
        ).toEqual([]);

        await optOut(client, tenant, "listed@example.test", building);
        const both = { rows: await rows(), rules: await rules() };
        expect(() => replay.apply(ROLLBACK)).toThrow(/duplicate key|unique/i);
        await expect(rows()).resolves.toEqual(both.rows);
        await expect(rules()).resolves.toEqual(both.rules);
        await expect(functions()).resolves.toEqual(after);

        await client.query(
          "DELETE FROM public.email_suppressions WHERE tenant_id=$1 AND group_id=$2",
          [tenant, building],
        );
        replay.apply(ROLLBACK);
        await expect(rows()).resolves.toEqual(before.rows);
        await expect(functions()).resolves.toEqual(before.functions);
        await expect(rules()).resolves.toEqual(before.rules);
      } finally {
        await client.end();
      }
    });
  },
);
