import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import {
  EMERGENCY_REASON,
  IDENTITY,
  clearanceCalls,
  clearanceIds,
  grantId,
  grantRow,
  seedClearance,
} from "./harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2678/harness";
import { readColumn, readRows } from "../../../fixtures/pg-results";

import type { Caller } from "../issue-2678/harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2687 WP14: clearance, access grants, emergency access and the sensitive-read record (Phase 10 A7, D)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const id = clearanceIds();
    const calls = clearanceCalls(db, id);
    const { people, ask, must, reveal } = calls;

    const { admin, finance, care, hr, adminB, donor, missionary, operator } =
      people;

    const reads = async () =>
      readRows(
        (
          await db.query(
            `select sensitivity_category, actor_user_id, membership_id, record_ref, action,
                  access_basis, grant_id, reason, origin
             from private.sensitive_read_audit where tenant_id = $1 order by read_at, id`,
            [id.TA],
          )
        ).rows,
      );

    const refused = async (
      who: Caller,
      call: string,
      code: string,
      message?: string,
    ) => {
      const result = await ask(who, call);
      expect(result.code, `${call}: ${result.message}`).toBe(code);

      if (message) {
        expect(result.message).toContain(message);
      }
    };

    const revealed = async (who: Caller, party = id.pK) => {
      const result = await reveal(who, party);
      expect(result.code, result.message).toBeNull();

      return readColumn(result.rows[0], "r");
    };

    const closed = async (who: Caller, party = id.pK) => {
      const before = await reads();
      expect((await reveal(who, party)).code).toBe("42501");
      await expect(reads()).resolves.toEqual(before);
    };

    const expire = async (grant: string) => {
      await db.query(
        `update authz.identity_access_grants
            set requested_at = requested_at - interval '10 days', decided_at = decided_at - interval '10 days',
                granted_at = granted_at - interval '10 days', expires_at = expires_at - interval '10 days'
          where id = $1`,
        [grant],
      );
    };

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await seedClearance(db, id);
    });

    beforeEach(async () => {
      await db.query("savepoint each_test");
    });

    afterEach(async () => {
      await db.query("rollback to savepoint each_test");
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    it("an administrator holds clearance until the organization takes it from the role; then the other administrator rights do not open an identity, and giving it back does", async () => {
      await expect(revealed(admin)).resolves.toEqual({
        party_id: id.pK,
        ...IDENTITY,
        real_photo_asset_id: null,
      });

      await expect(
        must(admin, calls.setRole("tenant_admin", false)),
      ).resolves.toMatchObject({
        role: "tenant_admin",
        holds: false,
        changed: true,
      });
      await closed(admin);

      const level = await ask(
        admin,
        `restrict_worker_publication('${id.TA}', '${id.pK}', 'high_risk', null, null, 'Still an administrator')`,
      );

      expect(level.code, level.message).toBeNull();

      await must(admin, calls.setRole("tenant_admin", true));
      await expect(revealed(admin)).resolves.toMatchObject(IDENTITY);
    });

    it("a staff role holds clearance only once it is given; member care access never gives it and clearance never gives member care access", async () => {
      await closed(care);
      await closed(finance);

      await must(admin, calls.setRole("staff:finance", true));
      await expect(revealed(finance)).resolves.toMatchObject(IDENTITY);
      await closed(care);

      const capabilities = await db.query(
        "select 'care.access' = any(authz.assignment_capabilities($1)) as care_of_finance, 'care.access' = any(authz.assignment_capabilities($2)) as care_of_care",
        [id.mF, id.mC],
      );

      expect(capabilities.rows[0]).toEqual({
        care_of_finance: false,
        care_of_care: true,
      });

      await must(admin, calls.setRole("staff:finance", false));
      await closed(finance);
    });

    it("only who manages members switches a role, with a fresh proof and a reason; each switch writes one record and a repeated one writes none; the breadth counts people", async () => {
      const switches = async () =>
        readRows(
          (
            await db.query(
              "select details from public.audit_logs where tenant_id = $1 and action = 'security_clearance_role_set' order by created_at, id",
              [id.TA],
            )
          ).rows,
        ).map((row) => row.details);

      await expect(
        must(admin, "read_security_clearance()"),
      ).resolves.toMatchObject({ people: 1 });
      await expect(
        must(admin, calls.setRole("staff:finance", true)),
      ).resolves.toMatchObject({ changed: true, people: 2 });
      await expect(
        must(admin, calls.setRole("staff:finance", true)),
      ).resolves.toMatchObject({ changed: false, people: 2 });
      await expect(switches()).resolves.toEqual([
        {
          assignment_id: id.mS,
          role: "staff:finance",
          before: false,
          after: true,
          reason: "Team change",
        },
      ]);

      await refused(finance, calls.setRole("staff:hr", true), "42501");
      await refused(care, calls.setRole("staff:member_care", true), "42501");
      await refused(donor, calls.setRole("staff:hr", true), "42501");
      await refused(admin, calls.setRole("member:donor", true), "22023");
      await refused(
        admin,
        "set_security_clearance_role('staff:hr', true, E'\\u200B ')",
        "22023",
      );
      await db.query(
        "create or replace function private.staff_proof_is_fresh(p_tenant_id uuid, p_user_id uuid, p_session_id uuid) returns boolean language sql as 'select false'",
      );
      await refused(
        admin,
        calls.setRole("staff:hr", true),
        "42501",
        "Staff verification required",
      );
      await refused(finance, calls.emergency(id.pK), "42501");
      await refused(hr, "read_security_clearance()", "42501");
    });

    it("one organization's clearance says nothing about another's", async () => {
      await must(adminB, calls.setRole("staff:finance", true));
      await closed(finance);
      await refused(adminB, calls.request(id.pK), "P0002");
      const foreign = await reveal(adminB, id.pK);
      expect(foreign.code).toBe("42501");
      const mine = grantId(await must(finance, calls.request(id.pK)));
      await refused(adminB, calls.decide(mine, true), "P0002");
      await refused(adminB, calls.end(mine), "P0002");
      await expect(grantRow(db, mine)).resolves.toMatchObject({
        state: "requested",
      });
    });

    it("erasing a worker ends grants and requests, removes their free text and keeps the read record", async () => {
      await db.query(
        "GRANT EXECUTE ON FUNCTION public.erase_person(uuid,uuid,uuid,text), tenant_guard.erase_person(uuid,uuid,uuid,text) TO authenticated",
      );
      const live = grantId(await must(finance, calls.request(id.pK)));
      await must(admin, calls.decide(live, true));
      await revealed(finance);
      const waiting = grantId(await must(hr, calls.request(id.pK)));
      const before = await reads();
      expect(before).toHaveLength(1);

      const erase = `erase_person('${id.TA}', '${id.pK}', '${randomUUID()}', 'Person asked')`;
      await expect(must(admin, erase)).resolves.toMatchObject({
        outcome: "erased",
      });

      for (const key of [live, waiting]) {
        await expect(grantRow(db, key)).resolves.toMatchObject({
          state: "revoked",
          end_cause: "erased",
          reason: "Erased",
        });
      }

      await expect(reads()).resolves.toEqual(before);
      await refused(finance, calls.request(id.pK), "P0002");
      await refused(hr, calls.emergency(id.pK), "P0002");
    });

    it("any staff member asks for one worker; nothing opens until somebody else with clearance allows it, for that worker and that person only", async () => {
      const grant = grantId(await must(finance, calls.request(id.pK, 7)));
      await closed(finance);
      await must(admin, calls.decide(grant, true, 3));
      await expect(revealed(finance)).resolves.toMatchObject(IDENTITY);
      await closed(finance, id.pV);
      await closed(hr);
      const row = await grantRow(db, grant);
      expect(row).toMatchObject({
        grant_type: "requested",
        state: "granted",
        user_id: id.UF,
        membership_id: id.mF,
        decided_by: id.US,
      });

      const length = await db.query(
        "select expires_at - granted_at = interval '3 days' as three_days from authz.identity_access_grants where id = $1",
        [grant],
      );

      expect(length.rows[0]).toEqual({ three_days: true });
      await expire(grant);
      await closed(finance);
    });

    it("access until it is taken back has no end date; the person or somebody with clearance ends it, and nobody else", async () => {
      const first = grantId(await must(finance, calls.request(id.pK, null)));
      await must(admin, calls.decide(first, true, null));
      await expect(grantRow(db, first)).resolves.toMatchObject({
        expires_at: null,
      });
      await refused(hr, calls.end(first), "P0002");
      await expect(revealed(finance)).resolves.toMatchObject(IDENTITY);
      await expect(must(admin, calls.end(first))).resolves.toEqual({
        changed: true,
      });
      await closed(finance);
      await expect(must(admin, calls.end(first))).resolves.toEqual({
        changed: false,
      });
      const second = grantId(await must(finance, calls.request(id.pK)));
      await must(admin, calls.decide(second, true));
      await must(finance, calls.end(second));
      await closed(finance);
      await expect(grantRow(db, second)).resolves.toMatchObject({
        state: "revoked",
        end_cause: "given_up",
      });
    });

    it("a request is decided once, never by who asked, and a refused or withdrawn one opens nothing", async () => {
      const grant = grantId(await must(finance, calls.request(id.pK)));
      await refused(hr, calls.decide(grant, true), "42501");
      await refused(finance, calls.decide(grant, true), "42501");
      await must(admin, calls.setRole("staff:finance", true));
      await refused(finance, calls.decide(grant, true), "55000");
      await must(admin, calls.setRole("staff:finance", false));
      await must(admin, calls.decide(grant, false));
      await refused(admin, calls.decide(grant, true), "55000");
      await closed(finance);
      await expect(grantRow(db, grant)).resolves.toMatchObject({
        state: "denied",
        decided_by: id.US,
        granted_at: null,
      });

      const again = grantId(await must(finance, calls.request(id.pK)));
      await must(finance, calls.end(again));
      await refused(admin, calls.decide(again, true), "55000");
      await closed(finance);
      await refused(
        admin,
        `decide_identity_access('${again}', true, null, false)`,
        "22023",
      );
      await refused(
        admin,
        `decide_identity_access('${again}', true, 3, true)`,
        "22023",
      );
      await refused(
        admin,
        `decide_identity_access('${again}', true, 366, false)`,
        "22023",
      );
    });

    it("the same request again answers with the first; a second open one, a reused id, a blank reason, a donor and an unknown worker are refused", async () => {
      const request = randomUUID();
      const first = await must(finance, calls.request(id.pK, 7, request));
      await expect(
        must(finance, calls.request(id.pK, 7, request)),
      ).resolves.toEqual(first);
      await refused(finance, calls.request(id.pV, 7, request), "55000");
      await refused(finance, calls.request(id.pK), "55000");
      await refused(finance, calls.request(id.pDA), "P0002");
      await refused(finance, calls.request(id.pZ), "P0002");
      await refused(
        finance,
        `request_identity_access('${id.pV}', '${randomUUID()}', '  ', 7)`,
        "22023",
      );
      await refused(finance, calls.request(id.pV, 0), "22023");
      await refused(admin, calls.request(id.pK), "55000");
    });

    it("asking says nothing about whether a legal identity is recorded", async () => {
      const identity = await db.query(
        "select 1 from private.party_restricted where party_id = any($1)",
        [[id.pMA]],
      );

      expect(identity.rows).toHaveLength(0);
      await expect(
        must(finance, calls.request(id.pMA)),
      ).resolves.toHaveProperty("id");
      await expect(must(finance, calls.request(id.pK))).resolves.toHaveProperty(
        "id",
      );
    });

    it("emergency access opens one worker at once for 24 hours, needs a sentence, waits for a review by somebody else, and is over before it is reviewed", async () => {
      await refused(finance, calls.emergency(id.pK, "urgent"), "22023");
      await closed(finance);
      const request = randomUUID();

      const started = await must(
        finance,
        calls.emergency(id.pK, EMERGENCY_REASON, request),
      );

      const grant = grantId(started);
      await expect(
        must(finance, calls.emergency(id.pK, EMERGENCY_REASON, request)),
      ).resolves.toEqual(started);
      await expect(revealed(finance)).resolves.toMatchObject(IDENTITY);
      await closed(finance, id.pV);

      const day = await db.query(
        "select expires_at - granted_at = interval '24 hours' as a_day, reviewed_at from authz.identity_access_grants where id = $1",
        [grant],
      );

      expect(day.rows[0]).toEqual({ a_day: true, reviewed_at: null });

      await expect(
        must(admin, "read_identity_access()"),
      ).resolves.toMatchObject({
        clearance: true,
        queue: {
          reviews: [
            {
              id: grant,
              party_id: id.pK,
              user_id: id.UF,
              reason: EMERGENCY_REASON,
              reads: 1,
              live: true,
            },
          ],
        },
      });
      await refused(admin, calls.review(grant), "55000");
      await expire(grant);
      await closed(finance);
      await refused(hr, calls.review(grant), "42501");
      await must(admin, calls.setRole("staff:finance", true));
      await refused(finance, calls.review(grant), "55000");
      await refused(
        admin,
        `review_identity_emergency('${grant}', ' ')`,
        "22023",
      );
      await expect(must(admin, calls.review(grant))).resolves.toEqual({
        changed: true,
      });
      await refused(admin, calls.review(grant), "55000");
      await expect(grantRow(db, grant)).resolves.toMatchObject({
        reviewed_by: id.US,
      });
    });

    it("a requested grant is not reviewed and a person who already has access starts no emergency", async () => {
      const grant = grantId(await must(finance, calls.request(id.pK)));
      await must(admin, calls.decide(grant, true));
      await refused(finance, calls.emergency(id.pK), "55000");
      await refused(admin, calls.emergency(id.pK), "55000");
      await expire(grant);
      await refused(admin, calls.review(grant), "P0002");
      await expect(grantRow(db, grant)).resolves.toMatchObject({
        reviewed_at: null,
      });
    });

    it("access ends with the membership and does not come back with it; the emergency still waits for its review", async () => {
      const granted = grantId(await must(finance, calls.request(id.pK)));
      await must(admin, calls.decide(granted, true));
      const urgent = grantId(await must(finance, calls.emergency(id.pV)));
      const open = grantId(await must(hr, calls.request(id.pK)));

      await db.query(
        "update authz.memberships set is_active = false, revoked_at = now() where id = any($1::uuid[])",
        [[id.mF, id.mH]],
      );
      await closed(finance);

      for (const grant of [granted, urgent, open]) {
        await expect(grantRow(db, grant)).resolves.toMatchObject({
          state: "revoked",
          end_cause: "membership_ended",
        });
      }

      await db.query(
        "update authz.memberships set is_active = true, revoked_at = null where id = any($1::uuid[])",
        [[id.mF, id.mH]],
      );
      await closed(finance);
      await closed(finance, id.pV);
      await must(admin, calls.review(urgent));
    });

    it("a member who stops being staff loses access", async () => {
      const grant = grantId(await must(finance, calls.request(id.pK)));
      await must(admin, calls.decide(grant, true));
      await db.query(
        "update authz.memberships set role = 'donor', staff_role = null where id = $1",
        [id.mF],
      );
      await closed(finance);
      await expect(grantRow(db, grant)).resolves.toMatchObject({
        state: "revoked",
      });
    });

    it("lowering a restricted worker's level ends open requests and leaves what was allowed", async () => {
      const allowed = grantId(await must(finance, calls.request(id.pK)));
      await must(admin, calls.decide(allowed, true));
      const open = grantId(await must(hr, calls.request(id.pK)));
      const other = grantId(await must(hr, calls.request(id.pV)));

      const lifted = await ask(
        admin,
        `lift_worker_restriction('${id.TA}', '${id.pK}', 'standard', false, 'Came home')`,
      );

      expect(lifted.code, lifted.message).toBeNull();
      await expect(grantRow(db, open)).resolves.toMatchObject({
        state: "revoked",
        end_cause: "level_lowered",
      });
      await expect(grantRow(db, allowed)).resolves.toMatchObject({
        state: "granted",
      });
      await expect(grantRow(db, other)).resolves.toMatchObject({
        state: "requested",
      });
    });

    it("donors, missionaries, platform operators and the staff of a suspended organization open, ask for and start nothing", async () => {
      for (const [who, code] of [
        [donor, "42501"],
        [missionary, "42501"],
        [operator, "22004"],
      ] as const) {
        await closed(who);

        for (const call of [
          calls.request(id.pK),
          calls.emergency(id.pK),
          calls.setRole("staff:hr", true),
          "read_identity_access()",
          "read_security_clearance()",
          "read_sensitive_reads('security', null, null)",
        ]) {
          await refused(who, call, code);
        }
      }

      await db.query(
        "update public.tenants set status = 'suspended' where id = $1",
        [id.TA],
      );
      expect((await reveal(admin, id.pK)).code).toBe("42501");
      expect((await ask(finance, calls.emergency(id.pK))).code).not.toBeNull();
    });

    it("each opening writes one sensitive-read record with its basis and no identity value; a refused one writes none", async () => {
      await revealed(admin);
      const asked = grantId(await must(finance, calls.request(id.pK)));
      await must(admin, calls.decide(asked, true));
      await revealed(finance);
      const urgent = grantId(await must(hr, calls.emergency(id.pK)));
      await revealed(hr);
      await closed(care);
      expect((await reveal(admin, id.pK, "\u200B ")).code).toBe("22023");
      expect((await reveal(admin, id.pMA)).code).toBe("P0002");

      const common = {
        sensitivity_category: "security",
        record_ref: id.pK,
        action: "view",
        reason: "Visa paperwork",
        origin: "reveal_worker_identity",
      };

      const written = await reads();
      expect(written).toEqual([
        {
          ...common,
          actor_user_id: id.US,
          membership_id: id.mS,
          access_basis: "clearance",
          grant_id: null,
        },
        {
          ...common,
          actor_user_id: id.UF,
          membership_id: id.mF,
          access_basis: "requested",
          grant_id: asked,
        },
        {
          ...common,
          actor_user_id: id.UH,
          membership_id: id.mH,
          access_basis: "break_glass",
          grant_id: urgent,
        },
      ]);

      for (const value of Object.values(IDENTITY)) {
        expect(JSON.stringify(written)).not.toContain(value);
      }
    });

    it("the record takes no change or removal from any role, the owner included", async () => {
      await revealed(admin);

      for (const sql of [
        "update private.sensitive_read_audit set reason = 'x'",
        "delete from private.sensitive_read_audit",
        "truncate private.sensitive_read_audit",
      ]) {
        await db.query("savepoint change");
        await expect(db.query(sql)).rejects.toMatchObject({ code: "23514" });
        await db.query("rollback to savepoint change");
      }
    });

    it("security reads are shown to clearance and care reads to member care access, neither to the other", async () => {
      await revealed(admin);
      await db.query(
        `insert into private.sensitive_read_audit
           (tenant_id, sensitivity_category, actor_user_id, membership_id, record_ref, action, access_basis, origin)
         values ($1, 'care', $2, $3, $4, 'view', 'care_access', 'fixture')`,
        [id.TA, id.UC, id.mC, id.pK],
      );

      const page = async (who: Caller, category: string) =>
        await must(who, `read_sensitive_reads('${category}', null, null)`);

      await expect(page(admin, "security")).resolves.toMatchObject({
        reads: [{ user_id: id.US, access_basis: "clearance", party_id: id.pK }],
      });
      await expect(page(care, "care")).resolves.toMatchObject({
        reads: [{ user_id: id.UC, access_basis: "care_access" }],
      });
      await refused(admin, "read_sensitive_reads('care', null, null)", "42501");
      await refused(
        care,
        "read_sensitive_reads('security', null, null)",
        "42501",
      );
      await refused(
        admin,
        "read_sensitive_reads('money', null, null)",
        "22023",
      );
    });

    it("who has no clearance sees only their own access, never the queue", async () => {
      const grant = grantId(await must(finance, calls.request(id.pK)));
      await must(hr, calls.request(id.pV));
      await expect(
        must(finance, "read_identity_access()"),
      ).resolves.toMatchObject({
        clearance: false,
        queue: null,
        own: [{ id: grant, state: "requested" }],
      });
      await must(admin, calls.decide(grant, true));
      await expire(grant);
      await expect(
        must(finance, "read_identity_access()"),
      ).resolves.toMatchObject({ own: [{ id: grant, state: "expired" }] });
    });

    it("no request role reads or writes the tables, and only signed-in callers run the functions", async () => {
      const tables = await db.query(
        `select string_agg(r || ' ' || t || ' ' || p, ', ') as held
           from unnest(array['anon', 'authenticated', 'service_role']) r,
                unnest(array['authz.security_clearance_roles', 'authz.identity_access_grants', 'private.sensitive_read_audit']) t,
                unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']) p
          where has_table_privilege(r, t, p)`,
      );

      expect(tables.rows[0]).toEqual({ held: null });

      const functions = await db.query(
        `select n.nspname || '.' || p.proname as name,
                has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
                has_function_privilege('service_role', p.oid, 'EXECUTE') as service,
                has_function_privilege('authenticated', p.oid, 'EXECUTE') as signed_in
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where p.proname = any($1::text[])`,
        [
          [
            "set_security_clearance_role",
            "read_security_clearance",
            "request_identity_access",
            "decide_identity_access",
            "start_identity_emergency",
            "end_identity_access",
            "review_identity_emergency",
            "read_identity_access",
            "read_sensitive_reads",
            "reveal_worker_identity",
          ],
        ],
      );

      expect(functions.rows).toHaveLength(20);

      for (const row of readRows(functions.rows)) {
        expect(row, String(row.name)).toMatchObject({
          anon: false,
          service: false,
          signed_in: true,
        });
      }

      const inner = await db.query(
        "select has_function_privilege('authenticated', 'public.read_party_restricted(uuid)', 'EXECUTE') as unaudited",
      );

      expect(inner.rows[0]).toEqual({ unaudited: false });
    });
  },
);
