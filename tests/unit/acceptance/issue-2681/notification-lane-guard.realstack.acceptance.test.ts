import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  assert,
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  laneAdmin,
  laneAttempts,
  laneOrg,
  laneRecord,
  laneRow,
  removeLaneOrgs,
} from "./notification-lane-harness";
import type { LaneOrg } from "./notification-lane-harness";
import { readRow, readRows, readText } from "./postgres-result";

const GUARD = {
  claim: "tenant_guard.claim_eve_notification_record(uuid,uuid,integer)",
  complete:
    "tenant_guard.complete_eve_notification_attempt(uuid,uuid,uuid,text,text,text,text,integer)",
  defer:
    "tenant_guard.defer_eve_notification_attempt(uuid,uuid,uuid,integer,text)",
  expire: "tenant_guard.expire_eve_notification_record(uuid,uuid)",
};

const WRAPPERS = {
  claim: "public.claim_eve_notification_record(uuid,integer)",
  complete:
    "public.complete_eve_notification_attempt(uuid,uuid,text,text,text,text,integer)",
  defer: "public.defer_eve_notification_attempt(uuid,uuid,integer,text)",
  expire: "public.expire_eve_notification_record(uuid)",
};

const LISTS = [
  "public.due_eve_notification_records(integer)",
  "public.expired_eve_notification_records(integer)",
];

const RETIRED = [
  "public.claim_due_eve_notification_records(uuid,timestamptz,integer,integer)",
  "public.complete_eve_notification_attempt(uuid,uuid,uuid,text,text,text,text,timestamptz)",
  "public.defer_eve_notification_attempt(uuid,uuid,uuid,timestamptz,text)",
  "public.expire_eve_notification_records(integer)",
];

const LANE = [...Object.values(GUARD), ...Object.values(WRAPPERS), ...LISTS];

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "migrate supplies TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681: the operator-notification lane is a guarded worker lane anchored on the record (real stack)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const orgs: LaneOrg[] = [];
    let a: LaneOrg;
    let b: LaneOrg;

    const service = (sql: string, params: unknown[]) =>
      asRole(db, "service_role", sql, params);

    beforeAll(async () => {
      await db.connect();
      a = await laneOrg(db, "A");
      b = await laneOrg(db, "B");
      orgs.push(a, b);
    });

    afterAll(async () => {
      try {
        await removeLaneOrgs(db, orgs);
      } finally {
        await db.end();
      }
    });

    async function sameRefusal(
      sql: string,
      foreign: unknown[],
      missing: unknown[],
    ) {
      const viaForeign = await service(sql, foreign);
      const viaMissing = await service(sql, missing);
      expect(viaForeign.error?.code).toBe("42501");
      expect(viaMissing.error?.code).toBe("42501");
      expect(viaForeign.error?.message).toBe(viaMissing.error?.message);
    }

    it("claim through an anchor of A cannot claim B's record, and answers for it as for a record that does not exist", async () => {
      const recordB = await laneRecord(db, b.tenant);
      const before = await laneRow(db, recordB);

      await sameRefusal(
        "SELECT tenant_guard.claim_eve_notification_record($1, $2, 120) AS res",
        [a.tenant, recordB],
        [a.tenant, randomUUID()],
      );

      await expect(laneRow(db, recordB)).resolves.toEqual(before);
      const unknown = randomUUID();

      const viaWrapper = await service(
        "SELECT public.claim_eve_notification_record($1, 120) AS res",
        [unknown],
      );

      expect(viaWrapper.error).toBeNull();
      expect(viaWrapper.rows[0]?.res).toEqual({
        outcome: "unknown_anchor",
        notification_id: unknown,
      });
    });

    it("complete through an anchor of A cannot complete B's record or use B's claim, and answers for B's record as for one that does not exist", async () => {
      const leaseA = randomUUID();
      const leaseB = randomUUID();

      const recordA = await laneRecord(db, a.tenant, {
        status: "sending",
        leaseToken: leaseA,
      });

      const recordB = await laneRecord(db, b.tenant, {
        status: "sending",
        leaseToken: leaseB,
      });

      const beforeA = await laneRow(db, recordA);
      const beforeB = await laneRow(db, recordB);

      await sameRefusal(
        "SELECT tenant_guard.complete_eve_notification_attempt($1, $2, $3, 'delivered', 'msg', 'accepted', NULL, NULL) AS res",
        [a.tenant, recordB, leaseB],
        [a.tenant, randomUUID(), leaseB],
      );

      const withForeignClaim = await service(
        "SELECT public.complete_eve_notification_attempt($1, $2, 'delivered', 'msg', 'accepted', NULL, NULL) AS res",
        [recordA, leaseB],
      );

      expect(withForeignClaim.error?.code).toBe("55000");
      expect(withForeignClaim.error?.message).toContain(
        "stale_eve_notification_lease",
      );

      await expect(laneRow(db, recordA)).resolves.toEqual(beforeA);
      await expect(laneRow(db, recordB)).resolves.toEqual(beforeB);
      await expect(laneAttempts(db, recordA)).resolves.toEqual([]);
      await expect(laneAttempts(db, recordB)).resolves.toEqual([]);
    });

    it("defer through an anchor of A cannot defer B's record or use B's claim, and answers for B's record as for one that does not exist", async () => {
      const leaseA = randomUUID();
      const leaseB = randomUUID();

      const recordA = await laneRecord(db, a.tenant, {
        status: "sending",
        leaseToken: leaseA,
      });

      const recordB = await laneRecord(db, b.tenant, {
        status: "sending",
        leaseToken: leaseB,
      });

      const beforeA = await laneRow(db, recordA);
      const beforeB = await laneRow(db, recordB);
      const later = 3600;

      await sameRefusal(
        "SELECT tenant_guard.defer_eve_notification_attempt($1, $2, $3, $4, 'rate_limited') AS res",
        [a.tenant, recordB, leaseB, later],
        [a.tenant, randomUUID(), leaseB, later],
      );

      const withForeignClaim = await service(
        "SELECT public.defer_eve_notification_attempt($1, $2, $3, 'rate_limited') AS res",
        [recordA, leaseB, later],
      );

      expect(withForeignClaim.error?.code).toBe("55000");
      expect(withForeignClaim.error?.message).toContain(
        "stale_eve_notification_lease",
      );

      await expect(laneRow(db, recordA)).resolves.toEqual(beforeA);
      await expect(laneRow(db, recordB)).resolves.toEqual(beforeB);
    });

    it("expire through an anchor of A cannot remove B's record, and answers for it as for a record that does not exist", async () => {
      const recordB = await laneRecord(db, b.tenant, {
        createdIn: -3 * 86_400,
        deliveryIn: -2 * 86_400,
        retentionIn: -86_400,
      });

      const before = await laneRow(db, recordB);

      await sameRefusal(
        "SELECT tenant_guard.expire_eve_notification_record($1, $2) AS res",
        [a.tenant, recordB],
        [a.tenant, randomUUID()],
      );

      await expect(laneRow(db, recordB)).resolves.toEqual(before);
    });

    it.each(["complete", "defer"] as const)(
      "%s: a report under the row's own token is accepted after the lease ended while no other claim was made, and refused as stale after one",
      async (command) => {
        const report = (record: string, token: string) =>
          command === "complete"
            ? service(
                "SELECT public.complete_eve_notification_attempt($1, $2, 'delivered', 'msg', 'accepted', NULL, NULL) AS res",
                [record, token],
              )
            : service(
                "SELECT public.defer_eve_notification_attempt($1, $2, $3, 'rate_limited') AS res",
                [record, token, 600],
              );

        const lease = randomUUID();

        const lapsed = await laneRecord(db, a.tenant, {
          status: "sending",
          leaseToken: lease,
          leaseIn: -1,
        });

        const accepted = await report(lapsed, lease);
        expect(accepted.error).toBeNull();
        expect(accepted.rows[0]?.res).toMatchObject({
          tenant_id: a.tenant,
          notification_id: lapsed,
        });
        expect((await laneRow(db, lapsed))?.lease_token).toBeNull();

        const reclaimed = await laneRecord(db, a.tenant, {
          status: "sending",
          leaseToken: lease,
          leaseIn: -1,
        });

        const claim = await service(
          "SELECT public.claim_eve_notification_record($1, 120) AS res",
          [reclaimed],
        );

        expect(claim.error).toBeNull();

        const claimed = readRow(claim.rows[0]?.res);

        expect(claimed.claimed).toBe(true);
        const currentLease = readText(readRow(claimed.record).lease_token);
        expect(currentLease).not.toBe(lease);
        const before = await laneRow(db, reclaimed);

        const stale = await report(reclaimed, lease);
        expect(stale.error?.code).toBe("55000");
        expect(stale.error?.message).toContain("stale_eve_notification_lease");
        await expect(laneRow(db, reclaimed)).resolves.toEqual(before);
        expect((await report(reclaimed, currentLease)).error).toBeNull();
      },
    );

    it("AL-2910: the worker's read says an email notice's recipient may get it only while they are a platform operator, administer the organization, have an email address and keep notices switched on; a Discord record has no recipient to judge", async () => {
      const { profile, email } = await laneAdmin(db, a, "Reader");

      const notice = await laneRecord(db, a.tenant, {
        channel: "email",
        recipientProfileId: profile,
      });

      const eligible = async (id: string) => {
        const read = await service(
          "SELECT public.read_eve_notification_worker_context($1) AS res",
          [id],
        );

        expect(read.error).toBeNull();

        return readRow(read.rows[0]?.res).recipient_eligible;
      };

      const changes = [
        [
          "DELETE FROM authz.platform_operators WHERE user_id = $1",
          "INSERT INTO authz.platform_operators (user_id, added_by, reason) VALUES ($1, 'acceptance', 'Notification lane fixture')",
        ],
        [
          "UPDATE authz.memberships SET is_tenant_admin = false WHERE user_id = $1",
          "UPDATE authz.memberships SET is_tenant_admin = true WHERE user_id = $1",
        ],
        [
          "UPDATE auth.users SET email = '  ' WHERE id = (SELECT user_id FROM public.profiles WHERE id = $1)",
          `UPDATE auth.users SET email = '${email}' WHERE id = (SELECT user_id FROM public.profiles WHERE id = $1)`,
        ],
        [
          "UPDATE public.eve_notification_recipient_configs SET enabled = false WHERE profile_id = $1",
          "UPDATE public.eve_notification_recipient_configs SET enabled = true WHERE profile_id = $1",
        ],
        [
          "UPDATE public.eve_notification_recipient_configs SET opted_out = true WHERE profile_id = $1",
          "UPDATE public.eve_notification_recipient_configs SET opted_out = false WHERE profile_id = $1",
        ],
      ] as const;

      await expect(eligible(notice)).resolves.toBe(true);

      for (const [end, restore] of changes) {
        await db.query(end, [profile]);
        await expect(eligible(notice), end).resolves.toBe(false);
        await db.query(restore, [profile]);
        await expect(eligible(notice), restore).resolves.toBe(true);
      }

      await db.query(
        "DELETE FROM public.eve_notification_recipient_configs WHERE profile_id = $1",
        [profile],
      );
      await expect(eligible(notice)).resolves.toBe(false);

      await expect(
        eligible(await laneRecord(db, a.tenant)),
      ).resolves.toBeNull();
    });

    it("a claim tests the due record on the database's clock and leases it for the seconds given from that clock", async () => {
      const record = await laneRecord(db, a.tenant, { nextIn: -1 });
      const notYet = await laneRecord(db, a.tenant, { nextIn: 3600 });

      const later = await service(
        "SELECT public.claim_eve_notification_record($1, 120) AS res",
        [notYet],
      );

      expect(later.rows[0]?.res).toMatchObject({
        tenant_id: a.tenant,
        notification_id: notYet,
        claimed: false,
      });

      const clock = async () => {
        const { at } = readRow(
          (await db.query("SELECT clock_timestamp() AS at")).rows[0],
        );

        assert.instanceOf(at, Date);

        return at.getTime();
      };

      const before = await clock();

      const due = await service(
        "SELECT public.claim_eve_notification_record($1, 120) AS res",
        [record],
      );

      const after = await clock();

      const answer = readRow(due.rows[0]?.res);

      expect(answer.claimed).toBe(true);
      const currentRecord = readRow(answer.record);
      expect(currentRecord.status).toBe("sending");
      const leaseEnds = Date.parse(readText(currentRecord.lease_expires_at));
      expect(leaseEnds).toBeGreaterThanOrEqual(before + 120_000);
      expect(leaseEnds).toBeLessThanOrEqual(after + 120_000);
    });

    it("no role but service_role may execute a function of the lane, and anon and authenticated are refused at the call", async () => {
      const catalog = await db.query(
        `SELECT s.sig,
                to_regprocedure(s.sig) IS NOT NULL AS present,
                CASE WHEN to_regprocedure(s.sig) IS NULL THEN NULL
                     ELSE has_function_privilege('anon', to_regprocedure(s.sig), 'EXECUTE') END AS anon,
                CASE WHEN to_regprocedure(s.sig) IS NULL THEN NULL
                     ELSE has_function_privilege('authenticated', to_regprocedure(s.sig), 'EXECUTE') END AS authenticated,
                CASE WHEN to_regprocedure(s.sig) IS NULL THEN NULL
                     ELSE has_function_privilege('service_role', to_regprocedure(s.sig), 'EXECUTE') END AS service,
                CASE WHEN to_regprocedure(s.sig) IS NULL THEN NULL
                     ELSE EXISTS (
                       SELECT 1 FROM pg_proc AS p, aclexplode(p.proacl) AS acl
                        WHERE p.oid = to_regprocedure(s.sig) AND acl.grantee = 0
                     ) END AS public
           FROM unnest($1::text[]) AS s(sig)
          ORDER BY s.sig`,
        [LANE],
      );

      expect(catalog.rows).toEqual(
        [...LANE].sort().map((sig) => ({
          sig,
          present: true,
          anon: false,
          authenticated: false,
          service: true,
          public: false,
        })),
      );

      const record = await laneRecord(db, a.tenant);
      const token = randomUUID();

      const calls: [string, unknown[]][] = [
        [
          "SELECT tenant_guard.claim_eve_notification_record($1, $2, 120)",
          [a.tenant, record],
        ],
        [
          "SELECT tenant_guard.complete_eve_notification_attempt($1, $2, $3, 'delivered', NULL, 'accepted', NULL, NULL)",
          [a.tenant, record, token],
        ],
        [
          "SELECT tenant_guard.defer_eve_notification_attempt($1, $2, $3, 60, 'rate_limited')",
          [a.tenant, record, token],
        ],
        [
          "SELECT tenant_guard.expire_eve_notification_record($1, $2)",
          [a.tenant, record],
        ],
        ["SELECT public.claim_eve_notification_record($1, 120)", [record]],
        [
          "SELECT public.complete_eve_notification_attempt($1, $2, 'delivered', NULL, 'accepted', NULL, NULL)",
          [record, token],
        ],
        [
          "SELECT public.defer_eve_notification_attempt($1, $2, 60, 'rate_limited')",
          [record, token],
        ],
        ["SELECT public.expire_eve_notification_record($1)", [record]],
        ["SELECT public.due_eve_notification_records(10)", []],
        ["SELECT public.expired_eve_notification_records(10)", []],
      ];

      for (const role of ["anon", "authenticated"] as const) {
        for (const [call, params] of calls) {
          const answer = await asRole(db, role, call, params);
          expect({ role, call, code: answer.error?.code }).toEqual({
            role,
            call,
            code: "42501",
          });
        }
      }

      await expect(laneRow(db, record)).resolves.toMatchObject({
        status: "pending",
        lease_token: null,
      });
    });

    it("service_role cannot pass an organization: no public function of the lane takes one, the four old signatures are gone, and the guard refuses any organization but the anchor's own", async () => {
      const publicLane = await db.query<{ sig: string; names: string[] }>(
        `SELECT p.oid::regprocedure::text AS sig, coalesce(p.proargnames, '{}') AS names
           FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public' AND p.proname LIKE '%eve_notification%'`,
      );

      expect(publicLane.rows.length).toBeGreaterThan(0);

      for (const row of publicLane.rows) {
        expect({
          sig: row.sig,
          tenantArgs: row.names.filter((name) => name.includes("tenant")),
        }).toEqual({ sig: row.sig, tenantArgs: [] });
      }

      const retired = await db.query(
        "SELECT s.sig, to_regprocedure(s.sig) IS NULL AS gone FROM unnest($1::text[]) AS s(sig) ORDER BY s.sig",
        [RETIRED],
      );

      expect(readRows(retired.rows).every((row) => row.gone === true)).toBe(
        true,
      );

      const recordA = await laneRecord(db, a.tenant);
      const before = await laneRow(db, recordA);

      const otherOrg = await service(
        "SELECT tenant_guard.claim_eve_notification_record($1, $2, 120) AS res",
        [b.tenant, recordA],
      );

      expect(otherOrg.error?.code).toBe("42501");
      await expect(laneRow(db, recordA)).resolves.toEqual(before);
    });

    it("each guard function belongs to tenant_guard as a definer with an empty search path, and each wrapper and list is a postgres-owned invoker with an empty search path", async () => {
      const rows = (
        await db.query(
          `SELECT s.sig, pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS definer,
                  p.proconfig AS config
             FROM unnest($1::text[]) AS s(sig)
             LEFT JOIN pg_proc AS p ON p.oid = to_regprocedure(s.sig)
            ORDER BY s.sig`,
          [LANE],
        )
      ).rows;

      expect(rows).toEqual(
        [...LANE].sort().map((sig) => ({
          sig,
          owner: sig.startsWith("tenant_guard.") ? "tenant_guard" : "postgres",
          definer: sig.startsWith("tenant_guard."),
          config: ['search_path=""'],
        })),
      );
    });
  },
);
