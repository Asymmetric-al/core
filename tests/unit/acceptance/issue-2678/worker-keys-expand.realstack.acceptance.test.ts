import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync } from "node:fs";
import path from "node:path";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { fixtureSessionId } from "../shared/provider-session";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  MIG,
  caller,
  checkSql,
  downSql,
  fixtureIds,
  fixtureSql,
  keepAs,
  migration,
  readPgFailure,
} from "./harness";
import { psqlConnection } from "../../../../scripts/lib/psql.mjs";
import {
  captureFingerprint,
  diffFingerprints,
} from "../../../../scripts/release/schema-fingerprint.mjs";
import {
  readRequiredRow,
  readRowId,
  readRows,
  readRow,
  readColumn,
  readText,
} from "../../../fixtures/pg-results";

const EXPAND_SUFFIX = "_wp5_worker_keys_expand";
const VALIDATE_SUFFIX = "_wp5_worker_keys_validate";

const FIVE_TABLES = [
  "donors",
  "posts",
  "follows",
  "follower_requests",
  "missionary_tasks",
] as const;

const DERIVE_FUNCTIONS = [
  "private.derive_ministry_assignment_id()",
  "private.rederive_ministry_assignment_children()",
  "private.repair_ministry_assignment_ids()",
  "private.ministry_assignment_key_report()",
] as const;

const UNOWNED_DONOR_INSERTERS = new Set([
  "private.insert_crm_donor(p_tenant_id uuid, p_party_id uuid, p_name text, p_email text, p_phone text, p_address jsonb)",
  "private.insert_crm_organization_donor(p_tenant_id uuid, p_party_id uuid, p_name text, p_email text, p_phone text, p_address jsonb, p_type text, p_organization text)",
  "private.insert_giver_donor(p_tenant_id uuid, p_party_id uuid, p_name text, p_email text, p_address jsonb)",
  "tenant_guard.money_apply_payment_event(p_event_id uuid)",
]);

const DEAD_CONTRACT_DROP_INSERTERS = new Set([
  "public.atomic_create_post_with_audit(p_tenant_id uuid, p_missionary_id uuid, p_content text, p_media jsonb, p_actor_user_id uuid, p_ip_address text, p_user_agent text, p_title text, p_post_type text, p_visibility text, p_status text)",
  "public.missionary_task_write(p_profile_id uuid, p_tenant_id uuid, p_assignment_id uuid, p_operation text, p_id uuid, p_patch jsonb)",
]);

const LIVE_KEYED_INSERTERS = [
  "private.import_create_person_or_fund(p_tenant_id uuid, p_batch_id uuid, p_row_no bigint)",
  "public.missionary_workspace_task_write(p_tenant_id uuid, p_assignment_id uuid, p_operation text, p_id uuid, p_patch jsonb)",
  "tenant_guard.add_partner(p_tenant_id uuid, p_idempotency_key uuid, p_name text, p_phone text, p_type text, p_frequency text, p_location text, p_request_id uuid)",
  "tenant_guard.save_ministry_update(p_tenant_id uuid, p_post_id uuid, p_title text, p_content text, p_media jsonb, p_visibility text, p_post_type text, p_publish boolean, p_expected_updated_at timestamp with time zone, p_expected_draft boolean)",
  "tenant_guard.submit_ministry_update(p_tenant_id uuid, p_post_id uuid, p_title text, p_content text, p_media jsonb, p_visibility text, p_post_type text, p_publish boolean, p_expected_updated_at timestamp with time zone, p_expected_draft boolean)",
  "tenant_guard.write_missionary_task(p_tenant_id uuid, p_operation text, p_task_id uuid, p_patch jsonb)",
  "tenant_guard.write_update_reader(p_ctx tenant_guard.command_context, p_worker_id uuid, p_donor_id uuid, p_removed boolean, p_hidden boolean)",
] as const;

const WORKSPACE_HOSTED_GRANTS = `
  grant select, insert, update, delete on public.missionary_tasks to service_role;
  grant select on public.donors, public.missionaries, public.account_links, public.parties to service_role`;

function parseInsertClauses(prosrc: string) {
  const pattern =
    /\binsert\s+into\s+(?:"?public"?\s*\.\s*)?"?(donors|posts|follows|follower_requests|missionary_tasks)"?(?:\s+as\s+[a-z_][a-z0-9_]*)?\s*\(([^)]*)\)/gi;

  const matches: { table: string; columns: string[] }[] = [];

  for (const match of prosrc.matchAll(pattern)) {
    const columns = readText(match[2])
      .split(",")
      .map((col) => col.replaceAll('"', "").trim().toLowerCase())
      .filter(Boolean);

    matches.push({ table: readText(match[1]).toLowerCase(), columns });
  }

  return matches;
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2678 / AL-2671 worker-keys expand: written constrained ministry_assignment_id on five tables and Release 10 task writer compatibility",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    async function tx(
      fn: (id: ReturnType<typeof fixtureIds>) => Promise<void>,
    ) {
      const id = fixtureIds();
      await db.query("begin");

      try {
        await db.query(fixtureSql(id));
        await fn(id);
      } finally {
        await db.query("rollback");
      }
    }

    async function attempt(sql: string, params: unknown[] = []) {
      await db.query("savepoint probe");

      try {
        await db.query(sql, params);
        await db.query("release savepoint probe");

        return null;
      } catch (error) {
        await db.query("rollback to savepoint probe");
        const err = readPgFailure(error);

        return {
          code: err.code ?? "?",
          hint: err.hint ?? null,
          constraint: err.constraint ?? null,
          message: err.message ?? String(error),
        };
      }
    }

    async function createLoginlessWorker(tenantId: string, name: string) {
      const partyId = randomUUID();
      const workerId = randomUUID();
      await db.query(
        "insert into public.parties (id, tenant_id, display_name) values ($1, $2, $3)",
        [partyId, tenantId, name],
      );
      await db.query(
        "insert into public.missionaries (id, tenant_id, party_id, profile_id, legal_entity_id) values ($1, $2, $3, null, $2)",
        [workerId, tenantId, partyId],
      );

      return { partyId, workerId };
    }

    it("A1: a worker with no login keeps ministry_assignment_id on donor, follow, follower_request, task and post, and post_author_public_name resolves its public name", () =>
      tx(async (id) => {
        const { workerId } = await createLoginlessWorker(
          id.TA,
          "Worker Without Login",
        );

        const donorId = randomUUID();
        const followId = randomUUID();
        const requestId = randomUUID();
        const taskId = randomUUID();
        const postId = randomUUID();

        const donor = await db.query(
          "insert into public.donors (id, tenant_id, party_id, missionary_id, ministry_assignment_id, name) values ($1, $2, public.donor_party_for_insert($2, null, 'W0 Donor', null), null, $3, 'W0 Donor') returning missionary_id, ministry_assignment_id",
          [donorId, id.TA, workerId],
        );

        expect(donor.rows).toEqual([
          { missionary_id: null, ministry_assignment_id: workerId },
        ]);

        const follow = await db.query(
          "insert into public.follows (id, tenant_id, donor_id, missionary_id, ministry_assignment_id) values ($1, $2, $3, null, $4) returning missionary_id, ministry_assignment_id",
          [followId, id.TA, donorId, workerId],
        );

        expect(follow.rows).toEqual([
          { missionary_id: null, ministry_assignment_id: workerId },
        ]);

        const request = await db.query(
          "insert into public.follower_requests (id, tenant_id, donor_id, missionary_id, ministry_assignment_id) values ($1, $2, $3, null, $4) returning missionary_id, ministry_assignment_id",
          [requestId, id.TA, donorId, workerId],
        );

        expect(request.rows).toEqual([
          { missionary_id: null, ministry_assignment_id: workerId },
        ]);

        const task = await db.query(
          "insert into public.missionary_tasks (id, tenant_id, missionary_id, ministry_assignment_id, title) values ($1, $2, null, $3, 'Loginless task') returning missionary_id, ministry_assignment_id",
          [taskId, id.TA, workerId],
        );

        expect(task.rows).toEqual([
          { missionary_id: null, ministry_assignment_id: workerId },
        ]);

        const post = await db.query(
          "insert into public.posts (id, tenant_id, missionary_id, ministry_assignment_id, title, content) values ($1, $2, null, $3, 'Loginless post', 'Body') returning missionary_id, ministry_assignment_id",
          [postId, id.TA, workerId],
        );

        expect(post.rows).toEqual([
          { missionary_id: null, ministry_assignment_id: workerId },
        ]);

        const authorName = await db.query(
          "select public.post_author_public_name(p) as name from public.posts as p where p.id = $1",
          [postId],
        );

        expect(authorName.rows).toEqual([{ name: "Worker Without Login" }]);
      }));

    it("A2: composite FKs refuse cross-tenant and unknown workers (23503), tenant checks refuse keyed posts and follows without tenant (23514), and unique indexes refuse duplicate donor-worker pairs (23505)", () =>
      tx(async (id) => {
        const { workerId } = await createLoginlessWorker(
          id.TA,
          "Constraint Worker",
        );

        const ghost = randomUUID();

        await expect(
          attempt(
            "update public.donors set ministry_assignment_id = $1 where id = $2",
            [id.mB, id.dA],
          ),
        ).resolves.toMatchObject({
          code: "23503",
          constraint: "donors_assignment_fkey",
        });

        await expect(
          attempt(
            "update public.donors set ministry_assignment_id = $1 where id = $2",
            [ghost, id.dA],
          ),
        ).resolves.toMatchObject({
          code: "23503",
          constraint: "donors_assignment_fkey",
        });

        await expect(
          attempt(
            "insert into public.posts (tenant_id, ministry_assignment_id, title, content) values ($1, $2, 'Cross', 'Body')",
            [id.TA, id.mB],
          ),
        ).resolves.toMatchObject({
          code: "23503",
          constraint: "posts_assignment_fkey",
        });

        await expect(
          attempt(
            "insert into public.follows (tenant_id, donor_id, ministry_assignment_id) values ($1, $2, $3)",
            [id.TA, id.dA, id.mB],
          ),
        ).resolves.toMatchObject({
          code: "23503",
          constraint: "follows_assignment_fkey",
        });

        await expect(
          attempt(
            "insert into public.follower_requests (tenant_id, donor_id, ministry_assignment_id) values ($1, $2, $3)",
            [id.TA, id.dA, id.mB],
          ),
        ).resolves.toMatchObject({
          code: "23503",
          constraint: "follower_requests_assignment_fkey",
        });

        await expect(
          attempt(
            "insert into public.missionary_tasks (tenant_id, title, ministry_assignment_id) values ($1, 'Cross', $2)",
            [id.TA, id.mB],
          ),
        ).resolves.toMatchObject({
          code: "23503",
          constraint: "missionary_tasks_assignment_fkey",
        });

        await expect(
          attempt(
            "insert into public.missionary_tasks (tenant_id, title, ministry_assignment_id) values ($1, 'Ghost', $2)",
            [id.TA, ghost],
          ),
        ).resolves.toMatchObject({
          code: "23503",
          constraint: "missionary_tasks_assignment_fkey",
        });

        await expect(
          attempt(
            "insert into public.posts (tenant_id, ministry_assignment_id, title, content) values (null, $1, 'No tenant', 'Body')",
            [workerId],
          ),
        ).resolves.toMatchObject({
          code: "23514",
          constraint: "posts_assignment_has_tenant",
        });

        await expect(
          attempt(
            "insert into public.follows (tenant_id, donor_id, ministry_assignment_id) values (null, $1, $2)",
            [id.dA, workerId],
          ),
        ).resolves.toMatchObject({
          code: "23514",
          constraint: "follows_assignment_has_tenant",
        });

        await db.query(
          "insert into public.follows (tenant_id, donor_id, ministry_assignment_id) values ($1, $2, $3)",
          [id.TA, id.dA, workerId],
        );

        await expect(
          attempt(
            "insert into public.follows (tenant_id, donor_id, ministry_assignment_id) values ($1, $2, $3)",
            [id.TA, id.dA, workerId],
          ),
        ).resolves.toMatchObject({
          code: "23505",
          constraint: "follows_donor_assignment_key",
        });

        await db.query(
          "insert into public.follower_requests (tenant_id, donor_id, ministry_assignment_id) values ($1, $2, $3)",
          [id.TA, id.dA, workerId],
        );

        await expect(
          attempt(
            "insert into public.follower_requests (tenant_id, donor_id, ministry_assignment_id) values ($1, $2, $3)",
            [id.TA, id.dA, workerId],
          ),
        ).resolves.toMatchObject({
          code: "23505",
          constraint: "follower_requests_donor_assignment_key",
        });
      }));

    it("A3: deleting a worker row referenced by any of the five tables is refused with 23503 (ON DELETE RESTRICT)", () =>
      tx(async (id) => {
        const cases: [string, string, (workerId: string) => unknown[]][] = [
          [
            "donors_assignment_fkey",
            "update public.donors set ministry_assignment_id = $1 where id = $2",
            (workerId) => [workerId, id.dA],
          ],
          [
            "posts_assignment_fkey",
            "insert into public.posts (tenant_id, ministry_assignment_id, title, content) values ($1, $2, 'T', 'B')",
            (workerId) => [id.TA, workerId],
          ],
          [
            "follows_assignment_fkey",
            "insert into public.follows (tenant_id, donor_id, ministry_assignment_id) values ($1, $2, $3)",
            (workerId) => [id.TA, id.dA, workerId],
          ],
          [
            "follower_requests_assignment_fkey",
            "insert into public.follower_requests (tenant_id, donor_id, ministry_assignment_id) values ($1, $2, $3)",
            (workerId) => [id.TA, id.dA, workerId],
          ],
          [
            "missionary_tasks_assignment_fkey",
            "insert into public.missionary_tasks (tenant_id, title, ministry_assignment_id) values ($1, 'T', $2)",
            (workerId) => [id.TA, workerId],
          ],
        ];

        for (const [constraint, insertSql, params] of cases) {
          await db.query("savepoint restrict_case");

          try {
            const { workerId } = await createLoginlessWorker(
              id.TA,
              `Restrict ${constraint}`,
            );

            await db.query(insertSql, params(workerId));

            await expect(
              attempt("delete from public.missionaries where id = $1", [
                workerId,
              ]),
              constraint,
            ).resolves.toMatchObject({ code: "23503", constraint });
          } finally {
            await db.query("rollback to savepoint restrict_case");
            await db.query("release savepoint restrict_case");
          }
        }
      }));

    it("A4, A5 and A6: write_missionary_task, add_partner, save_ministry_update and submit_ministry_update write ministry_assignment_id directly alongside missionary_id and ignore forged keys", () =>
      tx(async (id) => {
        const as = keepAs(db, id);
        const missionary = caller(id, "UM", "mM", "TA");
        const forged = id.m2;

        const createdTask = await as(
          "authenticated",
          missionary,
          `select id, missionary_id, ministry_assignment_id, title
             from public.write_missionary_task('${id.TA}', 'create', null, '${JSON.stringify({ title: "Direct key task", ministry_assignment_id: forged })}'::jsonb)`,
        );

        expect(createdTask.code, createdTask.message).toBeNull();
        expect(createdTask.rows).toHaveLength(1);
        expect(createdTask.rows[0]).toMatchObject({
          missionary_id: id.UM,
          ministry_assignment_id: id.mA,
          title: "Direct key task",
        });

        const partnerKey = randomUUID();
        const requestId = randomUUID();

        const addedPartner = await as(
          "authenticated",
          missionary,
          `select public.add_partner('${id.TA}', '${partnerKey}', 'Direct Partner', null, 'Individual', 'Monthly', 'Kampala', '${requestId}') as r`,
        );

        expect(addedPartner.code, addedPartner.message).toBeNull();

        const donorId = readColumn(addedPartner.rows[0], "r", "donorId");

        expect(donorId).toBeTruthy();

        const donorRow = await db.query(
          "select missionary_id, ministry_assignment_id from public.donors where id = $1",
          [donorId],
        );

        expect(donorRow.rows).toEqual([
          { missionary_id: id.UM, ministry_assignment_id: id.mA },
        ]);

        const savedUpdate = await as(
          "authenticated",
          missionary,
          `select public.save_ministry_update('${id.TA}', null, 'Saved title', 'Saved body', '[]'::jsonb, 'public', 'Update', false, null, null) as r`,
        );

        expect(savedUpdate.code, savedUpdate.message).toBeNull();
        const savedId = readColumn(savedUpdate.rows[0], "r", "id");
        expect(savedId).toBeTruthy();

        const savedPost = await db.query(
          "select missionary_id, ministry_assignment_id, author_user_id from public.posts where id = $1",
          [savedId],
        );

        expect(savedPost.rows).toEqual([
          {
            missionary_id: id.UM,
            ministry_assignment_id: id.mA,
            author_user_id: id.UM,
          },
        ]);

        const submittedUpdate = await as(
          "authenticated",
          missionary,
          `select public.submit_ministry_update('${id.TA}', null, 'Submitted title', 'Submitted body', '[]'::jsonb, 'public', 'Update', true, null, null) as id`,
        );

        expect(submittedUpdate.code, submittedUpdate.message).toBeNull();
        const submittedId = submittedUpdate.rows[0]?.id;
        expect(submittedId).toBeTruthy();

        const submittedPost = await db.query(
          "select missionary_id, ministry_assignment_id, author_user_id from public.posts where id = $1",
          [submittedId],
        );

        expect(submittedPost.rows).toEqual([
          {
            missionary_id: id.UM,
            ministry_assignment_id: id.mA,
            author_user_id: id.UM,
          },
        ]);
      }));

    it("A7 and A8: linking and removing a second login leaves stored keys unchanged on all five tables; while linked, commands refuse with worker_record_not_set_up and missionary_own_tasks still reads by link", () =>
      tx(async (id) => {
        const as = keepAs(db, id);
        const missionary = caller(id, "UM", "mM", "TA");

        const donorId = randomUUID();
        const followId = randomUUID();
        const requestId = randomUUID();
        const taskId = randomUUID();
        const postId = randomUUID();
        const secondLogin = randomUUID();

        await db.query(
          "insert into auth.users (id, email, email_confirmed_at) values ($1::uuid, 'second-login-' || $1::text || '@example.test', now())",
          [secondLogin],
        );
        await db.query(
          "insert into public.donors (id, tenant_id, party_id, missionary_id, ministry_assignment_id, name) values ($1, $2, public.donor_party_for_insert($2, null, 'Partner', null), $3, $4, 'Partner')",
          [donorId, id.TA, id.UM, id.mA],
        );
        await db.query(
          "insert into public.follows (id, tenant_id, donor_id, missionary_id, ministry_assignment_id) values ($1, $2, $3, $4, $5)",
          [followId, id.TA, donorId, id.UM, id.mA],
        );
        await db.query(
          "insert into public.follower_requests (id, tenant_id, donor_id, missionary_id, ministry_assignment_id) values ($1, $2, $3, $4, $5)",
          [requestId, id.TA, donorId, id.UM, id.mA],
        );
        await db.query(
          "insert into public.missionary_tasks (id, tenant_id, missionary_id, ministry_assignment_id, title) values ($1, $2, $3, $4, 'Kept task')",
          [taskId, id.TA, id.UM, id.mA],
        );
        await db.query(
          "insert into public.posts (id, tenant_id, missionary_id, ministry_assignment_id, title, content) values ($1, $2, $3, $4, 'Kept post', 'Body')",
          [postId, id.TA, id.UM, id.mA],
        );

        const keys = async () =>
          readRows(
            (
              await db.query(
                `select
                 (select ministry_assignment_id from public.donors where id = $1) as donor_key,
                 (select ministry_assignment_id from public.follows where id = $2) as follow_key,
                 (select ministry_assignment_id from public.follower_requests where id = $3) as request_key,
                 (select ministry_assignment_id from public.missionary_tasks where id = $4) as task_key,
                 (select ministry_assignment_id from public.posts where id = $5) as post_key`,
                [donorId, followId, requestId, taskId, postId],
              )
            ).rows,
          )[0];

        const expectedKeys = {
          donor_key: id.mA,
          follow_key: id.mA,
          request_key: id.mA,
          task_key: id.mA,
          post_key: id.mA,
        };

        await db.query(
          "insert into public.account_links (tenant_id, user_id, party_id, linked_via) values ($1, $2, $3, 'invitation')",
          [id.TA, secondLogin, id.pMA],
        );

        await expect(keys(), "after linking second login").resolves.toEqual(
          expectedKeys,
        );

        const refusedTask = await as(
          "authenticated",
          missionary,
          `select id from public.write_missionary_task('${id.TA}', 'create', null, '{"title":"Blocked"}'::jsonb)`,
        );

        expect(refusedTask.code).toBe("42501");

        const refusedPartner = await as(
          "authenticated",
          missionary,
          `select public.add_partner('${id.TA}', '${randomUUID()}', 'Blocked Partner', null, 'Individual', 'Monthly', 'Kampala', '${randomUUID()}')`,
        );

        expect(refusedPartner.code).toBe("42501");

        await db.query("savepoint hint_check");

        try {
          const sessionId = await fixtureSessionId(
            db,
            "authenticated",
            id.UM,
            id.TA,
          );

          await db.query("set local role authenticated");
          await db.query(
            `select set_config('request.jwt.claims', $1, true),
                    set_config('request.jwt.claim.sub', '', true),
                    set_config('request.headers', $2, true)`,
            [
              JSON.stringify({
                sub: id.UM,
                role: "authenticated",
                session_id: sessionId,
              }),
              JSON.stringify({
                "x-asym-tenant": id.TA,
                "x-asym-assignment": id.mM,
              }),
            ],
          );

          const taskErr = await attempt(
            "select id from public.write_missionary_task($1, 'create', null, $2::jsonb)",
            [id.TA, JSON.stringify({ title: "Blocked hint" })],
          );

          expect(taskErr).toMatchObject({
            code: "42501",
            hint: "worker_record_not_set_up",
          });

          const partnerErr = await attempt(
            "select public.add_partner($1, $2, 'Blocked Partner', null, 'Individual', 'Monthly', 'Kampala', $3)",
            [id.TA, randomUUID(), randomUUID()],
          );

          expect(partnerErr).toMatchObject({
            code: "42501",
            hint: "worker_record_not_set_up",
          });
        } finally {
          await db.query("rollback to savepoint hint_check");
          await db.query("release savepoint hint_check");
        }

        const readTasks = await as(
          "authenticated",
          missionary,
          "select id from public.missionary_own_tasks()",
        );

        expect(readTasks.code, readTasks.message).toBeNull();
        expect(readTasks.rows.map((r) => r.id)).toContain(taskId);

        await db.query(
          "delete from public.account_links where tenant_id = $1 and user_id = $2",
          [id.TA, secondLogin],
        );

        await expect(keys(), "after removing second login").resolves.toEqual(
          expectedKeys,
        );
      }));

    it("A9: staff_post_authors and post_author_public_name resolve a post with ministry_assignment_id and NULL missionary_id", () =>
      tx(async (id) => {
        const as = keepAs(db, id);

        const { workerId } = await createLoginlessWorker(
          id.TA,
          "Author By Key",
        );

        const postId = randomUUID();
        await db.query(
          "insert into public.posts (id, tenant_id, missionary_id, ministry_assignment_id, title, content) values ($1, $2, null, $3, 'Key only', 'Body')",
          [postId, id.TA, workerId],
        );

        const staffRead = await as(
          "authenticated",
          caller(id, "US", "mS", "TA"),
          `select post_id, author_public_name from public.staff_post_authors(array['${postId}'::uuid])`,
        );

        expect(staffRead.code, staffRead.message).toBeNull();
        expect(staffRead.rows).toEqual([
          { post_id: postId, author_public_name: "Author By Key" },
        ]);

        const serviceRead = await as(
          "service_role",
          {},
          `select p.id, public.post_author_public_name(p) as name from public.posts as p where p.id = '${postId}'`,
        );

        expect(serviceRead.code, serviceRead.message).toBeNull();
        expect(serviceRead.rows).toEqual([
          { id: postId, name: "Author By Key" },
        ]);
      }));

    it("A10: all 14 derive/re-derive triggers and 4 derive-family functions are absent and unreferenced in pg_proc", async () => {
      const triggers = await db.query(
        `select tgrelid::regclass::text as tbl, tgname
           from pg_catalog.pg_trigger
          where not tgisinternal
            and (tgname like 'zz_wp5_assignment_key_%' or tgname like 'wp5_assignment_children_%')
          order by 1, 2`,
      );

      expect(triggers.rows).toEqual([]);

      const fns = await db.query(
        "select f, pg_catalog.to_regprocedure(f) as oid from unnest($1::text[]) as f",
        [[...DERIVE_FUNCTIONS]],
      );

      expect(fns.rows).toEqual(DERIVE_FUNCTIONS.map((f) => ({ f, oid: null })));

      const refs = await db.query(
        `select n.nspname || '.' || p.proname as fn
           from pg_catalog.pg_proc as p
           join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
          where n.nspname not in ('pg_catalog', 'information_schema')
            and p.prosrc ~ '\\m(derive_ministry_assignment_id|rederive_ministry_assignment_children|repair_ministry_assignment_ids|ministry_assignment_key_report)\\M'
          order by 1`,
      );

      expect(refs.rows).toEqual([]);
    });

    it("A11: all five composite FKs are validated with ON DELETE RESTRICT, both tenant checks and both unique indexes exist, and tenant_guard holds INSERT on donors.ministry_assignment_id", async () => {
      const fks = await db.query(
        `select conrelid::regclass::text as tbl,
                conname,
                contype,
                convalidated,
                confdeltype,
                confrelid::regclass::text as ref_tbl,
                array(
                  select a.attname::text
                    from unnest(conkey) with ordinality as k(attnum, ord)
                    join pg_catalog.pg_attribute as a
                      on a.attrelid = conrelid and a.attnum = k.attnum
                   order by k.ord
                ) as cols,
                array(
                  select a.attname::text
                    from unnest(confkey) with ordinality as k(attnum, ord)
                    join pg_catalog.pg_attribute as a
                      on a.attrelid = confrelid and a.attnum = k.attnum
                   order by k.ord
                ) as ref_cols
           from pg_catalog.pg_constraint
          where conname = any($1::text[])
          order by 1, 2`,
        [FIVE_TABLES.map((t) => `${t}_assignment_fkey`)],
      );

      expect(fks.rows).toEqual(
        [...FIVE_TABLES].sort().map((table) => ({
          tbl: table,
          conname: `${table}_assignment_fkey`,
          contype: "f",
          convalidated: true,
          confdeltype: "r",
          ref_tbl: "missionaries",
          cols: ["tenant_id", "ministry_assignment_id"],
          ref_cols: ["tenant_id", "id"],
        })),
      );

      const checks = await db.query(
        `select conrelid::regclass::text as tbl, conname, contype, convalidated
           from pg_catalog.pg_constraint
          where conname in ('posts_assignment_has_tenant', 'follows_assignment_has_tenant')
          order by 1, 2`,
      );

      expect(checks.rows).toEqual([
        {
          tbl: "follows",
          conname: "follows_assignment_has_tenant",
          contype: "c",
          convalidated: true,
        },
        {
          tbl: "posts",
          conname: "posts_assignment_has_tenant",
          contype: "c",
          convalidated: true,
        },
      ]);

      const uniques = await db.query(
        `select c.relname as index_name, i.indisunique, i.indisvalid
           from pg_catalog.pg_index as i
           join pg_catalog.pg_class as c on c.oid = i.indexrelid
           join pg_catalog.pg_namespace as n on n.oid = c.relnamespace
          where n.nspname = 'public'
            and c.relname in ('follows_donor_assignment_key', 'follower_requests_donor_assignment_key')
          order by 1`,
      );

      expect(uniques.rows).toEqual([
        {
          index_name: "follower_requests_donor_assignment_key",
          indisunique: true,
          indisvalid: true,
        },
        {
          index_name: "follows_donor_assignment_key",
          indisunique: true,
          indisvalid: true,
        },
      ]);

      const grant = await db.query(
        "select has_column_privilege('tenant_guard', 'public.donors', 'ministry_assignment_id', 'INSERT') as granted",
      );

      expect(grant.rows).toEqual([{ granted: true }]);
    });

    it("Amendment 1 (catalog): zero functions insert into the five tables without naming ministry_assignment_id except explicit unowned giver-donor inserts and dead contract-drop functions", async () => {
      const { rows } = await db.query<{ sig: string; prosrc: string }>(
        `select n.nspname || '.' || p.proname || '(' || pg_catalog.pg_get_function_identity_arguments(p.oid) || ')' as sig,
                p.prosrc
           from pg_catalog.pg_proc as p
           join pg_catalog.pg_namespace as n on n.oid = p.pronamespace
          where n.nspname not in ('pg_catalog', 'information_schema', 'auth', 'storage', 'extensions', 'realtime', 'vault', 'supabase_migrations')
            and n.nspname !~ '^pg_'
            and p.prosrc ~* 'insert\\s+into\\s+(?:"?public"?\\s*\\.\\s*)?"?(?:donors|posts|follows|follower_requests|missionary_tasks)"?\\M'
          order by 1`,
      );

      const keyedFunctions: string[] = [];
      const violations: string[] = [];

      for (const row of rows) {
        const clauses = parseInsertClauses(row.prosrc);
        expect(
          clauses.length,
          `parsed insert clauses in ${row.sig}`,
        ).toBeGreaterThan(0);

        for (const clause of clauses) {
          if (clause.columns.includes("ministry_assignment_id")) {
            keyedFunctions.push(row.sig);
            continue;
          }

          if (
            UNOWNED_DONOR_INSERTERS.has(row.sig) &&
            clause.table === "donors" &&
            !clause.columns.includes("missionary_id")
          ) {
            continue;
          }

          if (DEAD_CONTRACT_DROP_INSERTERS.has(row.sig)) {
            continue;
          }

          violations.push(
            `${row.sig} inserts into ${clause.table} without ministry_assignment_id (${clause.columns.join(", ")})`,
          );
        }
      }

      expect(violations).toEqual([]);
      expect([...new Set(keyedFunctions)].sort()).toEqual([
        ...LIVE_KEYED_INSERTERS,
      ]);
    });

    it("Amendment 1 (Release 10 writer): public.missionary_workspace_task_write called as service_role writes ministry_assignment_id and is returned by public.missionary_workspace_tasks", () =>
      tx(async (id) => {
        const hasInsert = readRequiredRow(
          (
            await db.query<{ granted: boolean }>(
              "select has_table_privilege('service_role', 'public.missionary_tasks', 'INSERT') as granted",
            )
          ).rows[0],
        ).granted;

        if (!hasInsert) {
          await db.query(WORKSPACE_HOSTED_GRANTS);
        }

        const as = keepAs(db, id);

        const created = await as(
          "service_role",
          {},
          `select id, missionary_id, ministry_assignment_id, title
             from public.missionary_workspace_task_write('${id.TA}', '${id.mM}', 'create', null, '${JSON.stringify({ title: "Release 10 task", ministry_assignment_id: id.m2 })}'::jsonb)`,
        );

        expect(created.code, created.message).toBeNull();
        expect(created.rows).toHaveLength(1);
        expect(created.rows[0]).toMatchObject({
          missionary_id: id.UM,
          ministry_assignment_id: id.mA,
          title: "Release 10 task",
        });

        const taskId = readRowId(created.rows[0]);

        const listed = await as(
          "service_role",
          {},
          `select id, missionary_id, ministry_assignment_id, title
             from public.missionary_workspace_tasks('${id.TA}', '${id.mM}')`,
        );

        expect(listed.code, listed.message).toBeNull();
        expect(listed.rows).toContainEqual(
          expect.objectContaining({
            id: taskId,
            missionary_id: id.UM,
            ministry_assignment_id: id.mA,
            title: "Release 10 task",
          }),
        );
      }));
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2678 / AL-2671 worker-keys expand migration replay on a hosted-defaults scratch database (M1-M4, Amendment 1, and Down roundtrip)",
  () => {
    const dbName = `acc2678w5_${randomUUID().replaceAll("-", "")}`;
    const admin = new Client({ connectionString: ADMIN_URL });
    let db: Client;
    let url = "";
    let created = false;
    let expandFile = "";
    let validateFile = "";

    const psql = (target: string) => {
      const { connection, env } = psqlConnection(url);

      return spawnSync(
        process.env.PSQL_BIN?.trim() || "psql",
        [
          connection,
          "-X",
          "-q",
          "-v",
          "ON_ERROR_STOP=1",
          ...(target.endsWith("/20260214090000_foundation_1_schema.sql")
            ? ["--single-transaction"]
            : []),
          "-f",
          target,
        ],
        { encoding: "utf-8", env, timeout: 120_000 },
      );
    };

    async function prepareMigrationDatabase() {
      expandFile = migration(EXPAND_SUFFIX);
      validateFile = migration(VALIDATE_SUFFIX);
      const version = path.basename(expandFile).slice(0, 14);
      const target = new URL(ADMIN_URL);
      target.pathname = `/${dbName}`;
      url = target.toString();
      await admin.connect();
      await admin.query(`create database ${dbName} template template0`);
      created = true;

      const priorMigrations = readdirSync(MIG)
        .filter((f) => /^\d{14}_.+\.sql$/.test(f) && f.slice(0, 14) < version)
        .sort();

      for (const step of [
        "scripts/sql/supabase-compat-bootstrap.sql",
        "scripts/sql/hosted-default-privileges.sql",
        ...priorMigrations.map((f) => `${MIG}/${f}`),
      ]) {
        const run = psql(step);
        expect(run.status, `replay stopped at ${step}: ${run.stderr}`).toBe(0);
      }

      db = new Client({ connectionString: url });
      await db.connect();
    }

    beforeAll(prepareMigrationDatabase, 900_000);

    afterAll(async () => {
      try {
        await db?.end();
      } finally {
        try {
          if (created) {
            await admin.query(`drop database ${dbName} with (force)`);
          }
        } finally {
          await admin.end();
        }
      }
    });

    it("M2 refuses unkeyed resolvable rows (23502, hint w5_unkeyed_rows), M3 refuses duplicate donor-worker follows (23505), M1+M4 apply cleanly and validate donors_assignment_fkey, Amendment 1 works as service_role with unmodified hosted defaults, and Down restores the pre-expand catalog fingerprint", async () => {
      const baseFingerprint = captureFingerprint({ databaseUrl: url });
      const id = fixtureIds();
      await db.query(fixtureSql(id));

      const donorRowId = randomUUID();
      const postRowId = randomUUID();
      const followRowId = randomUUID();
      const requestRowId = randomUUID();
      const taskRowId = randomUUID();
      const unkeyedTaskId = randomUUID();
      const dupFollowId = randomUUID();

      await db.query(
        "insert into public.donors (id, tenant_id, party_id, missionary_id, ministry_assignment_id, name) values ($1, $2, public.donor_party_for_insert($2, null, 'Populated Donor', null), $3, $4, 'Populated Donor')",
        [donorRowId, id.TA, id.UM, id.mA],
      );
      await db.query(
        "insert into public.posts (id, tenant_id, missionary_id, ministry_assignment_id, title, content) values ($1, $2, $3, $4, 'Populated Post', 'Body')",
        [postRowId, id.TA, id.UM, id.mA],
      );
      await db.query(
        "insert into public.follows (id, tenant_id, donor_id, missionary_id, ministry_assignment_id) values ($1, $2, $3, $4, $5)",
        [followRowId, id.TA, donorRowId, id.UM, id.mA],
      );
      await db.query(
        "insert into public.follower_requests (id, tenant_id, donor_id, missionary_id, ministry_assignment_id) values ($1, $2, $3, $4, $5)",
        [requestRowId, id.TA, donorRowId, id.UM, id.mA],
      );
      await db.query(
        "insert into public.missionary_tasks (id, tenant_id, missionary_id, ministry_assignment_id, title) values ($1, $2, $3, $4, 'Populated Task')",
        [taskRowId, id.TA, id.UM, id.mA],
      );

      await db.query(
        "alter table public.missionary_tasks disable trigger zz_wp5_assignment_key_insert",
      );
      await db.query(
        "insert into public.missionary_tasks (id, tenant_id, missionary_id, ministry_assignment_id, title) values ($1, $2, $3, null, 'Unkeyed Task')",
        [unkeyedTaskId, id.TA, id.UM],
      );
      await db.query(
        "alter table public.missionary_tasks enable trigger zz_wp5_assignment_key_insert",
      );

      const m2 = psql(expandFile);
      expect(m2.status, "M2 must fail with 23502").not.toBe(0);
      expect(m2.stderr).toContain("w5_unkeyed_rows");
      expect(m2.stderr).not.toContain(unkeyedTaskId);
      expect(m2.stderr).not.toContain(id.TA);
      expect(
        diffFingerprints(
          baseFingerprint,
          captureFingerprint({ databaseUrl: url }),
        ),
      ).toMatchObject({ equal: true });

      await db.query("select * from private.repair_ministry_assignment_ids()");

      const repairedKey = await db.query(
        "select ministry_assignment_id from public.missionary_tasks where id = $1",
        [unkeyedTaskId],
      );

      expect(repairedKey.rows).toEqual([{ ministry_assignment_id: id.mA }]);

      await db.query(
        "alter table public.follows disable trigger zz_wp5_assignment_key_insert",
      );
      await db.query(
        "insert into public.follows (id, tenant_id, donor_id, missionary_id, ministry_assignment_id) values ($1, $2, $3, $4, $5)",
        [dupFollowId, id.TA, donorRowId, id.UM2, id.mA],
      );
      await db.query(
        "alter table public.follows enable trigger zz_wp5_assignment_key_insert",
      );

      const m3 = psql(expandFile);
      expect(m3.status, "M3 must fail with 23505 on duplicate follow").not.toBe(
        0,
      );
      expect(m3.stderr).toContain("follows_donor_assignment_key");
      expect(
        diffFingerprints(
          baseFingerprint,
          captureFingerprint({ databaseUrl: url }),
        ),
      ).toMatchObject({ equal: true });

      await db.query("delete from public.follows where id = $1", [dupFollowId]);

      expect(
        Object.values(
          readRow((await db.query(checkSql(expandFile))).rows[0]),
        )[0],
        "expand committed check before apply",
      ).toBe(false);

      const m1 = psql(expandFile);
      expect(m1.status, `M1 expand failed: ${m1.stderr}`).toBe(0);

      expect(
        Object.values(
          readRow((await db.query(checkSql(expandFile))).rows[0]),
        )[0],
        "expand committed check after apply",
      ).toBe(true);

      const storedKeys = await db.query(
        `select
           (select ministry_assignment_id from public.donors where id = $1) as donor_key,
           (select ministry_assignment_id from public.posts where id = $2) as post_key,
           (select ministry_assignment_id from public.follows where id = $3) as follow_key,
           (select ministry_assignment_id from public.follower_requests where id = $4) as request_key,
           (select ministry_assignment_id from public.missionary_tasks where id = $5) as task_key`,
        [donorRowId, postRowId, followRowId, requestRowId, taskRowId],
      );

      expect(storedKeys.rows).toEqual([
        {
          donor_key: id.mA,
          post_key: id.mA,
          follow_key: id.mA,
          request_key: id.mA,
          task_key: id.mA,
        },
      ]);

      const beforeValidate = await db.query(
        "select convalidated from pg_catalog.pg_constraint where conrelid = 'public.donors'::regclass and conname = 'donors_assignment_fkey'",
      );

      expect(beforeValidate.rows).toEqual([{ convalidated: false }]);

      expect(
        Object.values(
          readRow((await db.query(checkSql(validateFile))).rows[0]),
        )[0],
        "validate committed check before apply",
      ).toBe(false);

      const m4 = psql(validateFile);
      expect(m4.status, `M4 validate failed: ${m4.stderr}`).toBe(0);

      expect(
        Object.values(
          readRow((await db.query(checkSql(validateFile))).rows[0]),
        )[0],
        "validate committed check after apply",
      ).toBe(true);

      const afterValidate = await db.query(
        "select convalidated from pg_catalog.pg_constraint where conrelid = 'public.donors'::regclass and conname = 'donors_assignment_fkey'",
      );

      expect(afterValidate.rows).toEqual([{ convalidated: true }]);

      const hostedInsertGrant = await db.query(
        "select has_table_privilege('service_role', 'public.missionary_tasks', 'INSERT') as granted",
      );

      expect(hostedInsertGrant.rows).toEqual([{ granted: true }]);

      await db.query("begin");

      try {
        await db.query("set local role service_role");

        const r10Created = await db.query(
          "select id, missionary_id, ministry_assignment_id, title from public.missionary_workspace_task_write($1, $2, 'create', null, $3::jsonb)",
          [id.TA, id.mM, JSON.stringify({ title: "Hosted R10 task" })],
        );

        expect(r10Created.rows).toHaveLength(1);
        expect(r10Created.rows[0]).toMatchObject({
          missionary_id: id.UM,
          ministry_assignment_id: id.mA,
          title: "Hosted R10 task",
        });

        const r10Read = await db.query(
          "select id, ministry_assignment_id from public.missionary_workspace_tasks($1, $2)",
          [id.TA, id.mM],
        );

        expect(r10Read.rows).toContainEqual({
          id: readRowId(r10Created.rows[0]),
          ministry_assignment_id: id.mA,
        });
      } finally {
        await db.query("rollback");
      }

      await db.query(downSql(validateFile));
      await db.query(downSql(expandFile));

      expect(
        Object.values(
          readRow((await db.query(checkSql(expandFile))).rows[0]),
        )[0],
        "expand committed check after Down",
      ).toBe(false);

      expect(
        diffFingerprints(
          baseFingerprint,
          captureFingerprint({ databaseUrl: url }),
        ),
      ).toMatchObject({
        equal: true,
        missing: [],
        unexpected: [],
        changed: [],
      });
    }, 300_000);
  },
);
