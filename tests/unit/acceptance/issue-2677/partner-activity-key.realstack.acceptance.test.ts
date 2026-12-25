import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { readColumn, readRow } from "../../../fixtures/pg-results";
import { addPartnerHarness } from "../issue-2678/add-partner.harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const WRAPPER =
  "public.record_missionary_partner_activity(uuid,uuid,text,text,text,timestamptz,uuid)";

const COMMAND =
  "tenant_guard.record_missionary_partner_activity(uuid,uuid,text,text,text,timestamptz,uuid)";

describe.skipIf(!ADMIN_URL)(
  "ISM-06 (#3339): a partner note retried under its submission key after an unconfirmed answer is stored once; a new key is a new note",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const other = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => Promise.all([db.connect(), other.connect()]));

    afterAll(() => Promise.all([db.end(), other.end()]));

    const { tx, partner, attempt, caller } = addPartnerHarness(db);

    const record = (
      tenant: string,
      donor: string,
      key: string | null,
      note: string,
      type = "call",
    ) =>
      `select coalesce((select to_jsonb(a) from public.record_missionary_partner_activity('${tenant}', '${donor}', '${type}', 'Logged Call', '${note}', clock_timestamp(), ${key ? `'${key}'` : "null"}) a), 'null'::jsonb) r`;

    const activities = async (donor: string) =>
      (
        await db.query<{ id: string; description: string }>(
          "select id, description from public.donor_activities where donor_id = $1 order by created_at, id",
          [donor],
        )
      ).rows;

    it("the keyed overload is a tenant_guard-owned definer behind a postgres-owned invoker, EXECUTE for authenticated only, and the six-argument pair stays for the running release", async () => {
      const r = await db.query(
        `select p.oid::regprocedure::text fn, p.prosecdef, pg_get_userbyid(p.proowner) owner, p.proconfig,
                has_function_privilege('anon', p.oid, 'EXECUTE') anon,
                has_function_privilege('service_role', p.oid, 'EXECUTE') service,
                has_function_privilege('authenticated', p.oid, 'EXECUTE') signed_in
           from pg_proc p where p.oid in (to_regprocedure($1), to_regprocedure($2)) order by 1`,
        [WRAPPER, COMMAND],
      );

      expect(r.rows).toEqual([
        {
          fn: "record_missionary_partner_activity(uuid,uuid,text,text,text,timestamp with time zone,uuid)",
          prosecdef: false,
          owner: "postgres",
          proconfig: ['search_path=""'],
          anon: false,
          service: false,
          signed_in: true,
        },
        {
          fn: "tenant_guard.record_missionary_partner_activity(uuid,uuid,text,text,text,timestamp with time zone,uuid)",
          prosecdef: true,
          owner: "tenant_guard",
          proconfig: ['search_path=""'],
          anon: false,
          service: false,
          signed_in: true,
        },
      ]);

      expect(
        (
          await db.query(
            `select to_regprocedure('public.record_missionary_partner_activity(uuid,uuid,text,text,text,timestamptz)') is not null wrapper,
                    to_regprocedure('tenant_guard.record_missionary_partner_activity(uuid,uuid,text,text,text,timestamptz)') is not null command`,
          )
        ).rows,
      ).toEqual([{ wrapper: true, command: true }]);
    });

    it("commit, lost answer, retry: the same key and note answer the stored row and write nothing; a second intended note under a new key is stored; another note or caller under a used key is 23505; no key keeps today's behaviour", () =>
      tx(async (id) => {
        const as = caller(id, "UM", "mM", "TA");
        const added = await attempt(id, as, partner(id.TA, randomUUID()));
        expect(added.code).toBeNull();
        const donor = String(readRow(added.r).donorId);
        const key = randomUUID();

        const first = await attempt(
          id,
          as,
          record(id.TA, donor, key, "Called"),
        );

        expect(first.code).toBeNull();
        const stored = readRow(first.r);
        expect(stored).toMatchObject({
          donor_id: donor,
          description: "Called",
        });

        const retry = await attempt(
          id,
          as,
          record(id.TA, donor, key, "Called"),
        );

        expect(retry.code).toBeNull();
        expect(readColumn(retry.r, "id")).toBe(stored.id);
        expect(readColumn(retry.r, "date")).toBe(stored.date);
        await expect(activities(donor)).resolves.toEqual([
          { id: stored.id, description: "Called" },
        ]);

        const second = await attempt(
          id,
          as,
          record(id.TA, donor, randomUUID(), "Called"),
        );

        expect(second.code).toBeNull();
        expect(readColumn(second.r, "id")).not.toBe(stored.id);
        await expect(activities(donor)).resolves.toHaveLength(2);

        const otherNote = await attempt(
          id,
          as,
          record(id.TA, donor, key, "Called back"),
        );

        expect(otherNote).toMatchObject({
          code: "23505",
          hint: "partner_activity_key",
        });

        const otherType = await attempt(
          id,
          as,
          record(id.TA, donor, key, "Called", "meeting"),
        );

        expect(otherType).toMatchObject({
          code: "23505",
          hint: "partner_activity_key",
        });

        const otherCaller = await attempt(
          id,
          caller(id, "UM2", "mM2", "TA"),
          record(id.TA, donor, key, "Called"),
        );

        expect(otherCaller).toMatchObject({
          code: "23505",
          hint: "partner_activity_key",
          r: null,
        });
        await expect(activities(donor)).resolves.toHaveLength(2);

        const unkeyed = await attempt(
          id,
          as,
          record(id.TA, donor, null, "Called"),
        );

        const unkeyedAgain = await attempt(
          id,
          as,
          record(id.TA, donor, null, "Called"),
        );

        expect([unkeyed.code, unkeyedAgain.code]).toEqual([null, null]);
        await expect(activities(donor)).resolves.toHaveLength(4);

        const logs = await db.query(
          `select action, resource_type, resource_id, actor_user_id, status, command_payload ? 'sha256' digest,
                  command_payload::text like '%Called%' plain_note
             from public.crm_command_logs where tenant_id = $1 and idempotency_key = $2`,
          [id.TA, key],
        );

        expect(logs.rows).toEqual([
          {
            action: "missionary.partner.activity.create",
            resource_type: "donor_activity",
            resource_id: stored.id,
            actor_user_id: id.UM,
            status: "succeeded",
            digest: true,
            plain_note: false,
          },
        ]);
      }));

    it("a key replay re-applies the partner's visibility: once the partner is restricted, the stored note is not answered", () =>
      tx(async (id) => {
        const as = caller(id, "UM", "mM", "TA");
        const added = await attempt(id, as, partner(id.TA, randomUUID()));
        const donor = String(readRow(added.r).donorId);
        const key = randomUUID();

        const first = await attempt(
          id,
          as,
          record(id.TA, donor, key, "Visited"),
        );

        expect(first.code).toBeNull();

        await db.query(
          "update public.donors set giving_preferences = '{\"defaultAnonymousToRecipient\": true}'::jsonb where id = $1",
          [donor],
        );

        const replay = await attempt(
          id,
          as,
          record(id.TA, donor, key, "Visited"),
        );

        expect(replay).toMatchObject({ code: null, r: null });
      }));

    it("the same words for another partner under a used key are refused and nothing is written", () =>
      tx(async (id) => {
        const as = caller(id, "UM", "mM", "TA");
        const one = await attempt(id, as, partner(id.TA, randomUUID()));

        const two = await attempt(
          id,
          as,
          partner(id.TA, randomUUID(), { name: "Partner Two" }),
        );

        const first = String(readRow(one.r).donorId);
        const second = String(readRow(two.r).donorId);
        const key = randomUUID();

        await expect(
          attempt(id, as, record(id.TA, first, key, "Called")),
        ).resolves.toMatchObject({ code: null });
        await expect(
          attempt(id, as, record(id.TA, second, key, "Called")),
        ).resolves.toEqual({
          code: "23505",
          hint: "partner_activity_key",
          r: null,
        });
        await expect(activities(first)).resolves.toHaveLength(1);
        await expect(activities(second)).resolves.toEqual([]);
      }));

    it("a key used by another command is refused, and the note is not stored", () =>
      tx(async (id) => {
        const as = caller(id, "UM", "mM", "TA");
        const key = randomUUID();
        const added = await attempt(id, as, partner(id.TA, key));
        const donor = String(readRow(added.r).donorId);

        await expect(
          attempt(id, as, record(id.TA, donor, key, "Called")),
        ).resolves.toMatchObject({
          code: "23505",
          hint: "partner_activity_key",
        });
        await expect(activities(donor)).resolves.toEqual([]);
      }));

    it("a key belongs to one organization: the same key is free in another one, and neither reaches the other's note or partner", () =>
      tx(async (id) => {
        const inA = caller(id, "UM", "mM", "TA");
        const inB = caller(id, "UM", "mMB", "TB");
        const a = await attempt(id, inA, partner(id.TA, randomUUID()));
        const b = await attempt(id, inB, partner(id.TB, randomUUID()));
        const donorA = String(readRow(a.r).donorId);
        const donorB = String(readRow(b.r).donorId);
        const key = randomUUID();

        const storedA = await attempt(
          id,
          inA,
          record(id.TA, donorA, key, "Called"),
        );

        const across = await attempt(
          id,
          inB,
          record(id.TB, donorA, key, "Called"),
        );

        expect(across).toEqual({ code: null, hint: null, r: null });

        const storedB = await attempt(
          id,
          inB,
          record(id.TB, donorB, key, "Called"),
        );

        expect(storedB.code).toBeNull();
        expect(readColumn(storedB.r, "id")).not.toBe(
          readColumn(storedA.r, "id"),
        );
        await expect(activities(donorA)).resolves.toHaveLength(1);
        await expect(activities(donorB)).resolves.toHaveLength(1);

        const wrongTenant = await attempt(
          id,
          inB,
          record(id.TA, donorA, key, "Called"),
        );

        expect(wrongTenant).toMatchObject({ code: "42501", r: null });
      }));

    it("staff, a donor and a missionary without the assignment are refused, with a used key or a free one", () =>
      tx(async (id) => {
        const as = caller(id, "UM", "mM", "TA");
        const added = await attempt(id, as, partner(id.TA, randomUUID()));
        const donor = String(readRow(added.r).donorId);
        const key = randomUUID();
        await attempt(id, as, record(id.TA, donor, key, "Called"));

        for (const [user, membership] of [
          ["US", "mS"],
          ["UDA", "mDA"],
          ["UM", "mM2"],
        ] as const) {
          for (const sent of [key, randomUUID()]) {
            await expect(
              attempt(
                id,
                caller(id, user, membership, "TA"),
                record(id.TA, donor, sent, "Called"),
              ),
              `${user} ${membership}`,
            ).resolves.toMatchObject({ code: "42501", r: null });
          }
        }

        await expect(activities(donor)).resolves.toHaveLength(1);
      }));

    it("two tries at the same moment wait for each other: the key is locked until the first one ends", () =>
      tx(async (id) => {
        const as = caller(id, "UM", "mM", "TA");
        const added = await attempt(id, as, partner(id.TA, randomUUID()));
        const donor = String(readRow(added.r).donorId);
        const key = randomUUID();

        const free = async () =>
          (
            await other.query<{ free: boolean }>(
              "select pg_try_advisory_xact_lock(hashtext('record_missionary_partner_activity'), hashtext($1::text || ':' || $2::text)) free",
              [id.TA, key],
            )
          ).rows[0]?.free;

        await expect(free()).resolves.toBe(true);
        await attempt(id, as, record(id.TA, donor, key, "Called"));
        await expect(free()).resolves.toBe(false);
      }));
  },
);
