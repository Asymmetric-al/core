import { randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { IN_MIGRATE_JOB } from "../../helpers/migrate-jobs";
import { fixtureSessionId } from "../shared/provider-session";

const ADMIN_URL = process.env.TENANT_GUARD_IT_ADMIN_DATABASE_URL ?? "";

it.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate job requires TENANT_GUARD_IT_ADMIN_DATABASE_URL",
  () => expect(ADMIN_URL).not.toBe(""),
);

type Ctx = { userId: string; tenantId: string; assignmentId: string };
type Outcome<T> =
  { ok: true; rows: T[] } | { ok: false; code?: string; message: string };
type Row = Record<string, unknown>;

const OLD_COLUMNS = [
  "donor_giving_preferences",
  "donor_is_restricted_party",
] as const;

const READERS = [
  {
    fn: "public.missionary_own_tasks()",
    owner: "postgres",
    definer: true,
    volatility: "s",
  },
  {
    fn: "public.missionary_own_follower_requests()",
    owner: "postgres",
    definer: true,
    volatility: "s",
  },
  {
    fn: "tenant_guard.decide_follower_request(uuid,text,uuid,text,text)",
    owner: "tenant_guard",
    definer: true,
    volatility: "v",
  },
  {
    fn: "public.decide_follower_request(uuid,text,uuid,text,text)",
    owner: "postgres",
    definer: false,
    volatility: "v",
  },
] as const;

describe.skipIf(!ADMIN_URL)(
  "AL-2671 lane A4b: the task and follower-request readers return only whether a donor is named, never why a donor is withheld (real stack)",
  () => {
    const db = new pg.Client({ connectionString: ADMIN_URL });
    let seq = 0;
    const id = {
      tenant: randomUUID(),
      entity: randomUUID(),
      userA: randomUUID(),
      userB: randomUUID(),
      memA: randomUUID(),
      memB: randomUUID(),
      partyA: randomUUID(),
      partyB: randomUUID(),
      partyNamed: randomUUID(),
      partyAnon: randomUUID(),
      partyRestricted: randomUUID(),
      partyOther: randomUUID(),
      workerA: randomUUID(),
      workerB: randomUUID(),
      donorNamed: randomUUID(),
      donorAnon: randomUUID(),
      donorRestricted: randomUUID(),
      donorOther: randomUUID(),
      taskNamed: randomUUID(),
      taskAnon: randomUUID(),
      taskRestricted: randomUUID(),
      taskOther: randomUUID(),
      taskNone: randomUUID(),
      requestNamed: randomUUID(),
      requestAnon: randomUUID(),
      requestRestricted: randomUUID(),
      requestOther: randomUUID(),
    };
    const ctxA: Ctx = {
      userId: id.userA,
      tenantId: id.tenant,
      assignmentId: id.memA,
    };

    const identity = {
      named: {
        name: "Named Partner",
        email: "named@a4b.test",
        avatar: "https://cdn.example/named.png",
      },
      other: {
        name: "Other Worker Partner",
        email: "other@a4b.test",
        avatar: "https://cdn.example/other.png",
      },
    };

    async function asCaller<T extends pg.QueryResultRow>(
      ctx: Ctx,
      sql: string,
      params: unknown[] = [],
      keep = true,
    ): Promise<Outcome<T>> {
      const sp = `sp_a4b_${++seq}`;
      await db.query(`SAVEPOINT ${sp}`);
      try {
        const sessionId = await fixtureSessionId(
          db,
          "authenticated",
          ctx.userId,
        );
        await db.query("SET LOCAL ROLE authenticated");
        await db.query(
          "SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true), set_config('request.headers', $3, true)",
          [
            ctx.userId,
            JSON.stringify({
              sub: ctx.userId,
              role: "authenticated",
              session_id: sessionId,
            }),
            JSON.stringify({
              "x-asym-tenant": ctx.tenantId,
              "x-asym-assignment": ctx.assignmentId,
            }),
          ],
        );
        const res = await db.query<T>(sql, params);
        await db.query("RESET ROLE");
        if (keep) await db.query(`RELEASE SAVEPOINT ${sp}`);
        else {
          await db.query(`ROLLBACK TO SAVEPOINT ${sp}`);
          await db.query(`RELEASE SAVEPOINT ${sp}`);
        }
        return { ok: true, rows: res.rows };
      } catch (err) {
        await db.query(`ROLLBACK TO SAVEPOINT ${sp}`);
        await db.query(`RELEASE SAVEPOINT ${sp}`);
        const e = err as { code?: string; message?: string };
        return { ok: false, code: e.code, message: e.message ?? String(err) };
      }
    }

    function rowsOf<T>(outcome: Outcome<T>): T[] {
      expect(outcome.ok, outcome.ok ? "" : outcome.message).toBe(true);
      return outcome.ok ? outcome.rows : [];
    }

    async function tasks() {
      const rows = rowsOf(
        await asCaller<Row>(
          ctxA,
          "SELECT * FROM public.missionary_own_tasks()",
        ),
      );
      return new Map(rows.map((row) => [row.id as string, row]));
    }

    async function requests() {
      const rows = rowsOf(
        await asCaller<Row>(
          ctxA,
          "SELECT * FROM public.missionary_own_follower_requests()",
        ),
      );
      return new Map(rows.map((row) => [row.id as string, row]));
    }

    async function decided(requestId: string) {
      const rows = rowsOf(
        await asCaller<Row>(
          ctxA,
          "SELECT * FROM public.decide_follower_request($1, 'update', $2, 'approved', 'view')",
          [id.tenant, requestId],
          false,
        ),
      );
      expect(rows, `decide_follower_request(${requestId})`).toHaveLength(1);
      return rows[0]!;
    }

    const withoutIds = (row: Row | undefined) => {
      expect(row).toBeDefined();
      const { id: _id, donor_id: _donorId, ...rest } = row!;
      return rest;
    };

    const naming = (row: Row | undefined) => ({
      donor_named_to_worker: row?.donor_named_to_worker,
      donor_giving_preferences: row?.donor_giving_preferences,
      donor_is_restricted_party: row?.donor_is_restricted_party,
    });

    const named = {
      donor_named_to_worker: true,
      donor_giving_preferences: null,
      donor_is_restricted_party: null,
    };
    const withheld = {
      donor_named_to_worker: false,
      donor_giving_preferences: null,
      donor_is_restricted_party: null,
    };

    beforeAll(async () => {
      await db.connect();
      await db.query("BEGIN");
      await db.query(
        `INSERT INTO public.tenants (id, name, slug, status)
         VALUES ($1::uuid, 'A4b Naming', 'a4b-naming-' || $1::text, 'active')`,
        [id.tenant],
      );
      await db.query(
        `INSERT INTO public.legal_entities (id, tenant_id, name, country_code, currency, legal_name)
         VALUES ($1, $2, 'LE A4b', 'US', 'usd', 'LE A4b')`,
        [id.entity, id.tenant],
      );
      const users = [id.userA, id.userB];
      await db.query(
        "INSERT INTO auth.users (id, email) SELECT u, u::text || '@a4b.test' FROM unnest($1::uuid[]) AS u",
        [users],
      );
      await db.query(
        `INSERT INTO public.profiles (id, user_id, email, first_name, last_name, full_name, display_name)
         SELECT u, u, u::text || '@a4b.test', 'A4b', 'Worker', 'A4b Worker', 'A4b Worker'
           FROM unnest($1::uuid[]) AS u
         ON CONFLICT (id) DO UPDATE SET user_id = EXCLUDED.user_id`,
        [users],
      );
      await db.query(
        `INSERT INTO authz.memberships (id, user_id, tenant_id, role, is_active)
         VALUES ($1, $3, $5, 'missionary', true),
                ($2, $4, $5, 'missionary', true)`,
        [id.memA, id.memB, id.userA, id.userB, id.tenant],
      );
      await db.query(
        `INSERT INTO public.parties (id, tenant_id, display_name, security_level, public_alias)
         VALUES ($1, $7, 'Worker A', 'standard', NULL),
                ($2, $7, 'Worker B', 'standard', NULL),
                ($3, $7, 'Named Partner', 'standard', NULL),
                ($4, $7, 'Anonymous Partner', 'standard', NULL),
                ($5, $7, 'Restricted Partner', 'restricted', 'Restricted Alias'),
                ($6, $7, 'Other Worker Partner', 'standard', NULL)`,
        [
          id.partyA,
          id.partyB,
          id.partyNamed,
          id.partyAnon,
          id.partyRestricted,
          id.partyOther,
          id.tenant,
        ],
      );
      await db.query(
        `INSERT INTO public.account_links (tenant_id, user_id, party_id, linked_via)
         VALUES ($1, $2, $4, 'profile_backfill'),
                ($1, $3, $5, 'profile_backfill')`,
        [id.tenant, id.userA, id.userB, id.partyA, id.partyB],
      );
      await db.query(
        `INSERT INTO public.missionaries (id, tenant_id, profile_id, party_id, legal_entity_id, bio, location, health_status)
         VALUES ($1, $3, $4, $6, $8, 'Bio A', 'Lima', 'healthy'),
                ($2, $3, $5, $7, $8, 'Bio B', 'Quito', 'healthy')`,
        [
          id.workerA,
          id.workerB,
          id.tenant,
          id.userA,
          id.userB,
          id.partyA,
          id.partyB,
          id.entity,
        ],
      );
      await db.query(
        `INSERT INTO public.donors (id, tenant_id, party_id, missionary_id, ministry_assignment_id, name, email, avatar_url, giving_preferences)
         VALUES ($1, $5, $6, $10, $12, $14, $15, $16, '{"defaultAnonymousToRecipient": false}'::jsonb),
                ($2, $5, $7, $10, $12, 'Anonymous Partner Name', 'anon@a4b.test', 'https://cdn.example/anon.png', '{"defaultAnonymousToRecipient": true}'::jsonb),
                ($3, $5, $8, $10, $12, 'Restricted Partner Name', 'restricted@a4b.test', 'https://cdn.example/restricted.png', '{"defaultAnonymousToRecipient": false}'::jsonb),
                ($4, $5, $9, $11, $13, $17, $18, $19, '{"defaultAnonymousToRecipient": false}'::jsonb)`,
        [
          id.donorNamed,
          id.donorAnon,
          id.donorRestricted,
          id.donorOther,
          id.tenant,
          id.partyNamed,
          id.partyAnon,
          id.partyRestricted,
          id.partyOther,
          id.userA,
          id.userB,
          id.workerA,
          id.workerB,
          identity.named.name,
          identity.named.email,
          identity.named.avatar,
          identity.other.name,
          identity.other.email,
          identity.other.avatar,
        ],
      );
      await db.query(
        `INSERT INTO public.missionary_tasks (id, tenant_id, missionary_id, ministry_assignment_id, donor_id, title, description, task_type, status, priority, sort_key, due_date, created_at, updated_at)
         SELECT t.id, $1, $2, $3, t.donor_id, 'Follow up', 'Same task', 'call', 'pending', 'medium', 1,
                '2026-12-20T00:00:00Z', '2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z'
           FROM unnest($4::uuid[], $5::uuid[]) AS t(id, donor_id)`,
        [
          id.tenant,
          id.userA,
          id.workerA,
          [
            id.taskNamed,
            id.taskAnon,
            id.taskRestricted,
            id.taskOther,
            id.taskNone,
          ],
          [
            id.donorNamed,
            id.donorAnon,
            id.donorRestricted,
            id.donorOther,
            null,
          ],
        ],
      );
      await db.query(
        `INSERT INTO public.follower_requests (id, tenant_id, donor_id, missionary_id, ministry_assignment_id, status, access_level, created_at, updated_at)
         SELECT r.id, $1, r.donor_id, $2, $3, 'pending', 'view', '2026-12-03T00:00:00Z', '2026-12-04T00:00:00Z'
           FROM unnest($4::uuid[], $5::uuid[]) AS r(id, donor_id)`,
        [
          id.tenant,
          id.userA,
          id.workerA,
          [
            id.requestNamed,
            id.requestAnon,
            id.requestRestricted,
            id.requestOther,
          ],
          [id.donorNamed, id.donorAnon, id.donorRestricted, id.donorOther],
        ],
      );
    });

    afterAll(async () => {
      try {
        await db.query("ROLLBACK");
      } finally {
        await db.end();
      }
    });

    it("the task reader names the same donors as before: its own named donor only, with the donor id of every own donor kept", async () => {
      const rows = await tasks();
      const identityOf = (taskId: string) => {
        const row = rows.get(taskId);
        expect(row, `task ${taskId}`).toBeDefined();
        return {
          donor_id: row?.donor_id,
          donor_name: row?.donor_name,
          donor_email: row?.donor_email,
          donor_avatar_url: row?.donor_avatar_url,
        };
      };
      expect(identityOf(id.taskNamed), "(a) own donor, named").toEqual({
        donor_id: id.donorNamed,
        donor_name: identity.named.name,
        donor_email: identity.named.email,
        donor_avatar_url: identity.named.avatar,
      });
      expect(identityOf(id.taskAnon), "(b) own donor, anonymous").toEqual({
        donor_id: id.donorAnon,
        donor_name: null,
        donor_email: null,
        donor_avatar_url: null,
      });
      expect(
        identityOf(id.taskRestricted),
        "(c) own donor, restricted",
      ).toEqual({
        donor_id: id.donorRestricted,
        donor_name: null,
        donor_email: null,
        donor_avatar_url: null,
      });
      expect(
        identityOf(id.taskOther),
        "(d) a donor who belongs to another worker",
      ).toEqual({
        donor_id: null,
        donor_name: null,
        donor_email: null,
        donor_avatar_url: null,
      });
      expect(identityOf(id.taskNone), "a task with no donor").toEqual({
        donor_id: null,
        donor_name: null,
        donor_email: null,
        donor_avatar_url: null,
      });
    });

    it("the task reader returns donor_named_to_worker true exactly where it names the donor, and both old columns null in every row", async () => {
      const rows = await tasks();
      expect(naming(rows.get(id.taskNamed)), "(a)").toEqual(named);
      expect(naming(rows.get(id.taskAnon)), "(b)").toEqual(withheld);
      expect(naming(rows.get(id.taskRestricted)), "(c)").toEqual(withheld);
      expect(naming(rows.get(id.taskOther)), "(d)").toEqual(withheld);
      expect(naming(rows.get(id.taskNone)), "no donor").toEqual(withheld);
      for (const row of rows.values()) {
        for (const column of OLD_COLUMNS) {
          expect(row[column], `${row.id as string}.${column}`).toBeNull();
        }
        expect(row.donor_named_to_worker === true).toBe(
          row.donor_name !== null,
        );
      }
    });

    it("the task reader's rows for an anonymous and a restricted own donor are equal in every column but the ids", async () => {
      const rows = await tasks();
      expect(withoutIds(rows.get(id.taskRestricted))).toEqual(
        withoutIds(rows.get(id.taskAnon)),
      );
    });

    it("the follower-request reader names the same donors as before: any named donor, the worker's own or not, and no id for a withheld one", async () => {
      const rows = await requests();
      const identityOf = (requestId: string) => {
        const row = rows.get(requestId);
        expect(row, `request ${requestId}`).toBeDefined();
        return {
          donor_id: row?.donor_id,
          donor_name: row?.donor_name,
          donor_avatar_url: row?.donor_avatar_url,
          donor_total_given: row?.donor_total_given,
        };
      };
      expect(identityOf(id.requestNamed), "(e) named").toEqual({
        donor_id: id.donorNamed,
        donor_name: identity.named.name,
        donor_avatar_url: identity.named.avatar,
        donor_total_given: "0",
      });
      expect(
        identityOf(id.requestOther),
        "(e) named, another worker's donor: no own-donor condition",
      ).toEqual({
        donor_id: id.donorOther,
        donor_name: identity.other.name,
        donor_avatar_url: identity.other.avatar,
        donor_total_given: "0",
      });
      for (const requestId of [id.requestAnon, id.requestRestricted]) {
        expect(identityOf(requestId), "(e) withheld").toEqual({
          donor_id: null,
          donor_name: null,
          donor_avatar_url: null,
          donor_total_given: "0",
        });
      }
    });

    it("the follower-request reader returns donor_named_to_worker true exactly where it names the donor, and both old columns null in every row", async () => {
      const rows = await requests();
      expect(naming(rows.get(id.requestNamed))).toEqual(named);
      expect(naming(rows.get(id.requestOther))).toEqual(named);
      expect(naming(rows.get(id.requestAnon))).toEqual(withheld);
      expect(naming(rows.get(id.requestRestricted))).toEqual(withheld);
      for (const row of rows.values()) {
        for (const column of OLD_COLUMNS) {
          expect(row[column], `${row.id as string}.${column}`).toBeNull();
        }
        expect(row.donor_named_to_worker === true).toBe(
          row.donor_name !== null,
        );
      }
    });

    it("the follower-request reader's rows for an anonymous and a restricted donor are equal in every column but the ids", async () => {
      const rows = await requests();
      expect(withoutIds(rows.get(id.requestRestricted))).toEqual(
        withoutIds(rows.get(id.requestAnon)),
      );
    });

    it("deciding a follower request names the same donors as before and returns only the flag: true exactly where it names, both old columns null", async () => {
      const byRequest = new Map<string, Row>();
      for (const requestId of [
        id.requestNamed,
        id.requestOther,
        id.requestAnon,
        id.requestRestricted,
      ]) {
        byRequest.set(requestId, await decided(requestId));
      }
      expect(byRequest.get(id.requestNamed)).toMatchObject({
        donor_id: id.donorNamed,
        donor_name: identity.named.name,
        donor_avatar_url: identity.named.avatar,
        status: "approved",
        ...named,
      });
      expect(byRequest.get(id.requestOther)).toMatchObject({
        donor_id: id.donorOther,
        donor_name: identity.other.name,
        donor_avatar_url: identity.other.avatar,
        ...named,
      });
      for (const requestId of [id.requestAnon, id.requestRestricted]) {
        expect(byRequest.get(requestId)).toMatchObject({
          donor_id: null,
          donor_name: null,
          donor_avatar_url: null,
          status: "approved",
          ...withheld,
        });
      }
      expect(withoutIds(byRequest.get(id.requestRestricted))).toEqual(
        withoutIds(byRequest.get(id.requestAnon)),
      );
    });

    it("keeps each function's signature, owner, grants, security, volatility, parallel mark and search path, with the flag added after the two old columns", async () => {
      const attrs = await db.query<{
        fn: string;
        owner: string;
        definer: boolean;
        volatility: string;
        parallel: string;
        config: string[] | null;
        acl: string;
        result: string;
      }>(
        `SELECT p.oid::regprocedure::text AS fn,
                pg_catalog.pg_get_userbyid(p.proowner) AS owner,
                p.prosecdef AS definer,
                p.provolatile::text AS volatility,
                p.proparallel::text AS parallel,
                p.proconfig AS config,
                p.proacl::text AS acl,
                pg_catalog.pg_get_function_result(p.oid) AS result
           FROM pg_catalog.pg_proc AS p
          WHERE p.oid = ANY ($1::regprocedure[])`,
        [READERS.map((reader) => reader.fn)],
      );
      expect(attrs.rows).toHaveLength(READERS.length);
      for (const reader of READERS) {
        const row = attrs.rows.find(
          (candidate) =>
            candidate.fn.replace(/^public\./, "") ===
            reader.fn.replace(/^public\./, ""),
        );
        expect(row, reader.fn).toBeDefined();
        expect(row).toMatchObject({
          owner: reader.owner,
          definer: reader.definer,
          volatility: reader.volatility,
          parallel: "u",
          config: ['search_path=""'],
          acl: `{${reader.owner}=X/${reader.owner},authenticated=X/${reader.owner}}`,
        });
        expect(row!.result).toMatch(
          /donor_giving_preferences jsonb, donor_is_restricted_party boolean, donor_named_to_worker boolean\)$/,
        );
      }
    });
  },
);
