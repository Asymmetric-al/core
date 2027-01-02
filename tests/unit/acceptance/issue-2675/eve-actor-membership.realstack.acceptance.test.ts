/**
 * AL-2675 real-stack acceptance (council round 2 on WP2a, R1; plan 5.1, 5.5,
 * 7.4): the SQL that re-checks an actor the application hands it reads
 * membership, as the application has since WP2a
 * (20261118093000_eve_actor_checks_read_membership.sql).
 *
 * The application sends the actor role `admin` for a live staff row with the
 * tenant-administrator flag, whatever the profile says. Each case is called
 * as the service role, exactly as the application calls the command, with the
 * actor role the application would send. CI's `migrate` job runs this file
 * (tests/unit/acceptance/issue-26[78][0-9]/*.realstack.acceptance.test.ts).
 *
 * Amended by AL-2675 (WP2c, part 1; record section 9 and D-18;
 * 20261119135600_wp2c_eve_actor_checks_operator_list.sql): the three cases
 * that kept the `super_admin` actor on the profile "until WP2c" now prove the
 * operator list and a live row in the tenant, and the triggers on the
 * notification recipients and the two grant tables read membership.
 *
 * Amended by AL-2681 (the Eve human commands, A;
 * 20261224010000_eve_retention_human_commands.sql): the retention hold is a
 * human command, called on the person's own session with no actor role and
 * no organization: the request names the tenant, and the selected assignment
 * is the person's staff row there when they hold one. The database reads
 * eve.manage from that assignment, which only a live staff row with the flag
 * holds, whatever the profile says; the operator list alone grants nothing.
 * The calls with no actor role and with the super_admin actor role are gone
 * with the arguments that carried them.
 *
 * Runs against TENANT_GUARD_IT_ADMIN_DATABASE_URL; without it the block
 * skips, except in the CI `migrate` job, where it fails. Every check runs in
 * its own transaction, rolled back.
 */
import { z } from "zod";
import {
  readBoolean,
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { ADMIN_URL, IN_MIGRATE_JOB } from "./harness";
import {
  createProviderSession,
  fixtureSessionId,
} from "../shared/provider-session";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)("Eve actor checks read membership (R1)", () => {
  const db = new Client({ connectionString: ADMIN_URL });
  const TA = randomUUID();
  const TB = randomUUID();

  /** Profile ids equal login ids: the sign-up trigger creates them that way. */
  const people = {
    superAdminFlagged: randomUUID(),
    staffProfileFlagged: randomUUID(),
    otherTenantProfileFlagged: randomUUID(),
    unflagged: randomUUID(),
    adminOfB: randomUUID(),
    revoked: randomUUID(),
    platformOwner: randomUUID(),
    platformOwnerNoTenant: randomUUID(),
  };

  type Person = keyof typeof people;

  /**
   * [profile role, profile tenant column, staff row: tenant, flagged, live].
   * A non-null profile tenant also names the explicitly seeded donor membership.
   */
  const fixture: Record<
    Person,
    [string, string | null, [string, boolean, boolean] | null]
  > = {
    superAdminFlagged: ["super_admin", TA, [TA, true, true]],
    staffProfileFlagged: ["staff", TA, [TA, true, true]],
    otherTenantProfileFlagged: ["admin", TB, [TA, true, true]],
    unflagged: ["admin", TA, [TA, false, true]],
    adminOfB: ["admin", TB, [TB, true, true]],
    revoked: ["admin", TA, [TA, true, false]],
    platformOwner: ["super_admin", TA, null],
    platformOwnerNoTenant: ["super_admin", null, null],
  };

  beforeAll(() => db.connect());

  afterAll(() => db.end());

  async function tx(fn: () => Promise<void>) {
    await db.query("begin");

    try {
      // Hosted Supabase's default privileges give service_role write access
      // to public tables; the compat bootstrap mirrors only SELECT.
      await db.query(
        "grant update on public.profiles to service_role; grant insert on public.audit_logs to service_role",
      );
      await db.query(
        "insert into public.tenants (id, name, slug) values ($1::uuid, 'r1 A', 'r1-' || $1::text), ($2::uuid, 'r1 B', 'r1-' || $2::text)",
        [TA, TB],
      );

      for (const [key, [role, tenant, staff]] of Object.entries(fixture)) {
        const id = readText(readRow(people)[key]);
        await db.query(
          "insert into auth.users (id, email, raw_app_meta_data) values ($1, $2, jsonb_build_object('tenant_id', $3::text))",
          [id, `${key}-${id}@example.invalid`, tenant ?? TA],
        );
        await db.query(
          "update public.profiles set role = $2, tenant_id = $3 where id = $1",
          [id, role, tenant],
        );

        if (tenant !== null) {
          await db.query(
            "insert into authz.memberships (user_id, tenant_id, role) values ($1, $2, 'donor')",
            [id, tenant],
          );
        }

        if (staff) {
          const [staffTenant, flagged, live] = staff;
          await db.query(
            "insert into authz.memberships (user_id, tenant_id, role, staff_role, is_tenant_admin, is_active) values ($1, $2, 'staff', 'development', $3, true)",
            [id, staffTenant, flagged],
          );

          if (!live) {
            await db.query(
              "update authz.memberships set is_active = false where user_id = $1 and role = 'staff'",
              [id],
            );
          }
        }
      }

      await fn();
    } finally {
      await db.query("rollback");
    }
  }

  /** Runs `sql` as the service role, as the application does; returns the error, if any. */
  async function asService(sql: string, params: unknown[]) {
    await db.query("savepoint call");

    try {
      await db.query("set local role service_role");
      await db.query(
        `select set_config('request.jwt.claims', '{"role":"service_role"}', true),
                set_config('request.jwt.claim.role', 'service_role', true)`,
      );
      await db.query(sql, params);
      await db.query("reset role");
      await db.query("release savepoint call");

      return null;
    } catch (error) {
      await db.query("rollback to savepoint call");
      await db.query("reset role");

      return readText(readRow(error).message ?? String(error));
    }
  }

  async function safetyControl(
    person: Person,
    tenant: string,
    role: string,
    mode: "disable" | "clear_emergency" | "emergency_off",
  ) {
    const state = await db.query(
      "select state_version from public.eve_governance_state where id = 'global'",
    );

    return await asService(
      `select public.set_eve_release_safety_control($1::uuid, $6::text, $2::bigint,
         'incident drill', gen_random_uuid(), $3::text, $4::uuid, $5::text,
         'authenticated_admin', $3::text)`,
      [
        tenant,
        readRow(state.rows[0]).state_version,
        people[person],
        people[person],
        role,
        mode,
      ],
    );
  }

  const emergencyOff = (person: Person, tenant: string, role = "admin") =>
    safetyControl(person, tenant, role, "emergency_off");

  const emergencyIsOff = async () =>
    readBoolean(
      readRow(
        (
          await db.query(
            "select emergency_off from public.eve_governance_state where id = 'global'",
          )
        ).rows[0],
      ).emergency_off,
    );

  async function hold(person: Person, tenant: string) {
    const user = people[person];

    const staffRow = z
      .string()
      .optional()
      .parse(
        readRows(
          (
            await db.query(
              "select id from authz.memberships where user_id = $1 and tenant_id = $2 and role = 'staff'",
              [user, tenant],
            )
          ).rows,
        )[0]?.id,
      );

    const session = await fixtureSessionId(db, "authenticated", user, tenant);
    await db.query("savepoint call");

    try {
      await db.query(
        `select set_config('request.jwt.claims', $1, true),
                set_config('request.jwt.claim.sub', '', true),
                set_config('request.headers', $2, true)`,
        [
          JSON.stringify({
            session_id: session,
            sub: user,
            role: "authenticated",
            aal: "aal2",
          }),
          JSON.stringify({
            "x-asym-tenant": tenant,
            "x-asym-assignment": staffRow || undefined,
          }),
        ],
      );
      await db.query("set local role authenticated");
      await db.query(
        "select public.set_eve_retention_hold('incident', 'category', 'audit_record', 'incident drill')",
      );
      await db.query("reset role");
      await db.query("release savepoint call");

      return null;
    } catch (error) {
      await db.query("rollback to savepoint call");
      await db.query("reset role");

      return readText(readRow(error).code ?? String(error));
    }
  }

  /** Puts a person on the platform operator list (WP2c), as the operator script would. */
  const onList = (person: Person) =>
    db.query(
      "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'acceptance', 'R1 fixture')",
      [people[person]],
    );

  const holds = async (person: Person) =>
    readInteger(
      readRow(
        (
          await db.query(
            "select count(*)::int as n from public.eve_retention_holds where set_by_profile_id = $1",
            [people[person]],
          )
        ).rows[0],
      ).n,
    );

  describe("emergency off (set_eve_release_safety_control)", () => {
    it.each([
      ["a person whose profile role is super_admin", "superAdminFlagged"],
      ["an administrator whose profile role is staff", "staffProfileFlagged"],
      [
        "an administrator whose profile names another tenant",
        "otherTenantProfileFlagged",
      ],
    ] as const)(
      "refuses release 10’s admin service call by %s despite the live flagged row",
      (_who, person) =>
        tx(async () => {
          await expect(emergencyIsOff()).resolves.toBe(false);
          await expect(emergencyOff(person, TA)).resolves.toMatch(
            /eve_launch_safety_permission_required/,
          );
          await expect(emergencyIsOff()).resolves.toBe(false);
        }),
    );

    it.each([
      ["a staff row without the flag", "unflagged", TA],
      ["an administrator of another tenant", "adminOfB", TA],
      ["a revoked row", "revoked", TA],
    ] as const)(
      "is refused to %s, and nothing changes",
      (_who, person, tenant) =>
        tx(async () => {
          await expect(emergencyOff(person, tenant)).resolves.toMatch(
            /eve_launch_profile_tenant_mismatch/,
          );
          await expect(emergencyIsOff()).resolves.toBe(false);
        }),
    );

    it("requires a second-factor operator for disable, independent of profile role, and since AL-2681 C refuses clear to everyone on this path", () =>
      tx(async () => {
        const state = async () =>
          readRow(
            (
              await db.query(
                "select state_version::int as version, release_enabled, emergency_off from public.eve_governance_state where id = 'global'",
              )
            ).rows[0],
          );

        const session = async (person: Person, aal: string) => {
          await db.query("savepoint operator_session");

          try {
            const sessionId = await createProviderSession(db, people[person]);
            await db.query("set local role authenticated");
            await db.query(
              "select set_config('request.jwt.claims', $1, true)",
              [
                JSON.stringify({
                  session_id: sessionId,
                  role: "authenticated",
                  sub: people[person],
                  aal,
                }),
              ],
            );

            return readRow(
              (
                await db.query(
                  "select public.platform_operator_session() as session",
                )
              ).rows[0],
            ).session;
          } finally {
            await db.query("rollback to savepoint operator_session");
            await db.query("release savepoint operator_session");
          }
        };

        await onList("staffProfileFlagged");
        await expect(emergencyOff("superAdminFlagged", TA)).resolves.toMatch(
          /eve_launch_safety_permission_required/,
        );
        await expect(
          emergencyOff("staffProfileFlagged", TA, "super_admin"),
        ).resolves.toBeNull();

        for (const mode of ["disable"] as const) {
          const before = await state();

          const operatorMessage: unknown = expect.stringContaining(
            "not a platform operator",
          );

          await expect(
            session("superAdminFlagged", "aal2"),
          ).rejects.toMatchObject({
            code: "42501",
            message: operatorMessage,
          });
          await expect(
            safetyControl("superAdminFlagged", TA, "super_admin", mode),
          ).resolves.toMatch(/eve_launch_profile_tenant_mismatch/);

          const factorMessage: unknown =
            expect.stringContaining("second factor");

          await expect(
            session("staffProfileFlagged", "aal1"),
          ).rejects.toMatchObject({
            code: "42501",
            message: factorMessage,
          });
          await expect(
            safetyControl("staffProfileFlagged", TA, "admin", mode),
          ).resolves.toMatch(/eve_launch_safety_permission_required/);
          await expect(state()).resolves.toEqual(before);
          await expect(session("staffProfileFlagged", "aal2")).resolves.toEqual(
            {
              operator_id: people.staffProfileFlagged,
            },
          );
          await expect(
            safetyControl("staffProfileFlagged", TA, "super_admin", mode),
          ).resolves.toBeNull();
          await expect(state()).resolves.toEqual({
            version: readInteger(before.version) + 1,
            release_enabled: false,
            emergency_off: mode === "disable",
          });
        }

        const disabled = await state();

        for (const [person, role] of [
          ["superAdminFlagged", "super_admin"],
          ["staffProfileFlagged", "admin"],
          ["staffProfileFlagged", "super_admin"],
        ] as const) {
          await expect(
            safetyControl(person, TA, role, "clear_emergency"),
          ).resolves.toMatch(/invalid_eve_release_safety_control/);
        }

        await expect(state()).resolves.toEqual(disabled);
      }));

    // Rewritten by AL-2675 (WP2c, part 1; record section 9 and D-18): the
    // super_admin actor role is a platform operator now. WP2a kept it on the
    // profile's role and tenant until WP2c; it is judged by the operator list
    // and a live row in the tenant, and the profile no longer decides.
    it("judges the super_admin actor role by the operator list and a live row in the tenant (WP2c)", () =>
      tx(async () => {
        // A super_admin profile that is not on the list is refused.
        await expect(
          emergencyOff("platformOwner", TA, "super_admin"),
        ).resolves.toMatch(/eve_launch_profile_tenant_mismatch/);
        // On the list, with no live row in the tenant: refused.
        await onList("platformOwnerNoTenant");
        await expect(
          emergencyOff("platformOwnerNoTenant", TA, "super_admin"),
        ).resolves.toMatch(/eve_launch_profile_tenant_mismatch/);
        await expect(emergencyIsOff()).resolves.toBe(false);
        // On the list with a live row there, whatever the profile says.
        await onList("staffProfileFlagged");
        await expect(
          emergencyOff("staffProfileFlagged", TA, "super_admin"),
        ).resolves.toBeNull();
        await expect(emergencyIsOff()).resolves.toBe(true);
      }));
  });

  describe("a retention hold (set_eve_retention_hold, a human command since AL-2681; D-18, AL-2910 under ADR-0241:23: every caller below is on the operator list with an aal2 session, so each answer turns on the staff row alone)", () => {
    it.each([
      ["a person whose profile role is super_admin", "superAdminFlagged"],
      ["an administrator whose profile role is staff", "staffProfileFlagged"],
      [
        "an administrator whose profile names another tenant",
        "otherTenantProfileFlagged",
      ],
    ] as const)(
      "is placed by %s who holds a live flagged staff row",
      (_who, person) =>
        tx(async () => {
          await onList(person);
          await expect(hold(person, TA)).resolves.toBeNull();
          await expect(holds(person)).resolves.toBe(1);
        }),
    );

    it.each([
      ["a staff row without the flag", "unflagged"],
      ["an administrator of another tenant", "adminOfB"],
      ["a revoked row", "revoked"],
    ] as const)("is refused to %s, and nothing changes", (_who, person) =>
      tx(async () => {
        await onList(person);
        await expect(hold(person, TA)).resolves.toBe("42501");
        await expect(holds(person)).resolves.toBe(0);
      }),
    );

    it("refuses a platform operator with no flagged staff row in the tenant, on the list or not", () =>
      tx(async () => {
        await expect(hold("platformOwner", TA)).resolves.toBe("42501");
        await onList("platformOwner");
        await onList("platformOwnerNoTenant");
        await expect(hold("platformOwner", TA)).resolves.toBe("42501");
        await expect(hold("platformOwnerNoTenant", TA)).resolves.toBe("42501");
        await expect(holds("platformOwner")).resolves.toBe(0);
        await expect(holds("platformOwnerNoTenant")).resolves.toBe(0);
      }));
  });

  describe("the policy actor and the assistant-memory owner", () => {
    it("requires a listed login for platform budget authority", () =>
      tx(async () => {
        const allowed = async (role: string | null) =>
          readBoolean(
            readRow(
              (
                await db.query(
                  "select public.has_eve_policy_permission($1, $2, $3, 'budget.emergency_override') as allowed",
                  [TA, people.platformOwner, role],
                )
              ).rows[0],
            ).allowed,
          );

        await expect(allowed("super_admin")).resolves.toBe(false);
        await expect(allowed(null)).resolves.toBe(false);
        await onList("platformOwner");
        await expect(allowed("admin")).resolves.toBe(false);
        await expect(allowed("super_admin")).resolves.toBe(true);
        await db.query(
          "insert into public.eve_policy_permission_grants (tenant_id, profile_id, granted_by_profile_id, permission) values ($1, $2, $3, 'budget.emergency_override')",
          [TA, people.platformOwner, people.staffProfileFlagged],
        );
        await expect(allowed("admin")).resolves.toBe(true);
      }));

    // Both are executable by their owner only: the commands that reach them
    // (policy approvals, the budget override, the assistant-memory commands)
    // are definers owned by postgres. Call them as the owner.
    async function check(fn: string, person: Person, tenant: string) {
      await db.query("savepoint own");

      try {
        await db.query(`select public.${fn}($1::uuid, $2::uuid)`, [
          tenant,
          people[person],
        ]);
        await db.query("release savepoint own");

        return null;
      } catch (error) {
        await db.query("rollback to savepoint own");

        return readText(readRow(error).message ?? String(error));
      }
    }

    it.each([
      "assert_eve_policy_actor_tenant",
      "assert_eve_admin_memory_owner",
    ])(
      "%s admits a live member whose profile names another tenant, and refuses a revoked row and a stranger",
      (fn) =>
        tx(async () => {
          await expect(
            check(fn, "otherTenantProfileFlagged", TA),
          ).resolves.toBeNull();
          await expect(check(fn, "unflagged", TA)).resolves.toBeNull();
          await expect(check(fn, "adminOfB", TA)).resolves.toMatch(/_mismatch/);
          await db.query(
            "update authz.memberships set is_active = false where user_id = $1",
            [people.revoked],
          );
          await expect(check(fn, "revoked", TA)).resolves.toMatch(/_mismatch/);
        }),
    );

    // Rewritten by AL-2675 (WP2c, part 1; record D-18). WP2a kept a
    // super_admin profile with no tenant as a policy actor in every tenant
    // until WP2c. The branch is gone, not moved to the operator list: an
    // operator acts in a tenant only through a live row there (plan 12 WP2c,
    // "Nothing in this package admits an operator to a tenant's data"), and a
    // live row passes the membership test already.
    it("no longer admits a platform owner with no row in the tenant as the policy actor, on the operator list or not (WP2c)", () =>
      tx(async () => {
        for (const listed of [false, true]) {
          if (listed) {
            await onList("platformOwnerNoTenant");
          }

          await expect(
            check(
              "assert_eve_policy_actor_tenant",
              "platformOwnerNoTenant",
              TA,
            ),
          ).resolves.toMatch(/eve_policy_actor_tenant_mismatch/);
          await expect(
            check("assert_eve_admin_memory_owner", "platformOwnerNoTenant", TA),
          ).resolves.toMatch(/eve_admin_memory_owner_tenant_mismatch/);
        }

        // A super_admin profile with a live row in the tenant passes by the row.
        await expect(
          check("assert_eve_policy_actor_tenant", "platformOwner", TA),
        ).resolves.toBeNull();
      }));
  });

  describe("the notification recipient and the two grant tables (WP2c)", () => {
    async function write(sql: string, params: unknown[]) {
      await db.query("savepoint w");

      try {
        await db.query(sql, params);
        await db.query("release savepoint w");

        return null;
      } catch (error) {
        await db.query("rollback to savepoint w");

        return readText(readRow(error).message ?? String(error));
      }
    }

    const recipient = (person: Person, tenant = TA) =>
      write(
        "insert into public.eve_notification_recipient_configs (tenant_id, profile_id) values ($1, $2)",
        [tenant, people[person]],
      );

    const aiGrant = (person: Person, tenant = TA) =>
      write(
        "insert into public.eve_ai_settings_grants (tenant_id, profile_id) values ($1, $2)",
        [tenant, people[person]],
      );

    const policyGrant = (person: Person, granter: Person, tenant = TA) =>
      write(
        "insert into public.eve_policy_permission_grants (tenant_id, profile_id, permission, granted_by_profile_id) values ($1, $2, 'approval.policy.manage', $3)",
        [tenant, people[person], people[granter]],
      );

    it("AL-2910: admits as a notification recipient a platform operator who is a live administrator of the tenant with an email, whatever the profile says, and refuses the same administrator until they are on the operator list", () =>
      tx(async () => {
        for (const person of [
          "staffProfileFlagged",
          "otherTenantProfileFlagged",
          "superAdminFlagged",
        ] as const) {
          await expect(recipient(person), person).resolves.toMatch(
            /eve_notification_platform_owner_required/,
          );
          await onList(person);
          expect([person, await recipient(person)]).toEqual([person, null]);
        }
      }));

    it("refuses as a notification recipient an operator who is a super_admin profile, a member without the flag, a revoked row, another tenant's administrator, or one with no email", () =>
      tx(async () => {
        for (const person of [
          "platformOwner",
          "unflagged",
          "revoked",
          "adminOfB",
          "staffProfileFlagged",
        ] as const) {
          await onList(person);
        }

        await db.query("update auth.users set email = null where id = $1", [
          people.staffProfileFlagged,
        ]);

        for (const person of [
          "platformOwner",
          "unflagged",
          "revoked",
          "adminOfB",
          "staffProfileFlagged",
        ] as const) {
          expect([person, await recipient(person)]).toEqual([
            person,
            expect.stringMatching(/eve_notification_platform_owner_required/),
          ]);
        }
      }));

    async function triggerFixture(table: string, validate: string) {
      await db.query(
        `create temp table checked_row (like public.${table} including defaults) on commit drop`,
      );
      await db.query(
        `create trigger validate before insert or update on checked_row for each row execute function public.${validate}()`,
      );
    }

    it.each(["enabled = true", "opted_out = false"])(
      "rechecks the notification recipient for %s",
      (change) =>
        tx(async () => {
          await onList("staffProfileFlagged");
          await triggerFixture(
            "eve_notification_recipient_configs",
            "validate_eve_notification_recipient",
          );
          await db.query(
            "insert into checked_row (tenant_id, profile_id) values ($1, $2)",
            [TA, people.staffProfileFlagged],
          );
          await db.query(
            "update authz.memberships set is_tenant_admin = false where user_id = $1",
            [people.staffProfileFlagged],
          );
          await expect(
            write(`update checked_row set ${change}`, []),
          ).resolves.toMatch(/eve_notification_platform_owner_required/);
        }),
    );

    it("requires a nonblank recipient email", () =>
      tx(async () => {
        await onList("staffProfileFlagged");
        await db.query("update auth.users set email = '   ' where id = $1", [
          people.staffProfileFlagged,
        ]);
        await expect(recipient("staffProfileFlagged")).resolves.toMatch(
          /eve_notification_platform_owner_required/,
        );
      }));

    it("rechecks membership before enabling AI settings", () =>
      tx(async () => {
        await triggerFixture(
          "eve_ai_settings_grants",
          "enforce_eve_ai_settings_grant_tenant",
        );
        await db.query(
          "insert into checked_row (tenant_id, profile_id, is_active) values ($1, $2, false)",
          [TA, people.unflagged],
        );
        await db.query(
          "update authz.memberships set is_active = false where user_id = $1",
          [people.unflagged],
        );
        await expect(
          write("update checked_row set is_active = true", []),
        ).resolves.toMatch(/eve_ai_settings_grant_profile_tenant_mismatch/);
      }));

    it.each(["unflagged", "staffProfileFlagged"] as const)(
      "rechecks policy activation and permission changes after %s leaves",
      (person) =>
        tx(async () => {
          await triggerFixture(
            "eve_policy_permission_grants",
            "enforce_eve_policy_permission_tenant",
          );
          await db.query(
            "insert into checked_row (tenant_id, profile_id, granted_by_profile_id, permission, is_active) values ($1, $2, $3, 'approval.policy.manage', false)",
            [TA, people.unflagged, people.staffProfileFlagged],
          );
          await db.query(
            "update authz.memberships set is_active = false where user_id = $1",
            [people[person]],
          );

          for (const change of [
            "is_active = true",
            "permission = 'budget.emergency_override'",
          ]) {
            await expect(
              write(`update checked_row set ${change}`, []),
            ).resolves.toMatch(/eve_policy_permission_profile_tenant_mismatch/);
          }
        }),
    );

    /** Revokes every row of the `revoked` person, whose fixture includes a live donor row. */
    const revokeAll = () =>
      db.query(
        "update authz.memberships set is_active = false where user_id = $1",
        [people.revoked],
      );

    it("admits an AI-settings grant for a live member of the tenant, and refuses one for a person with no live row there", () =>
      tx(async () => {
        await revokeAll();
        await expect(aiGrant("otherTenantProfileFlagged")).resolves.toBeNull();
        await expect(aiGrant("unflagged")).resolves.toBeNull();

        for (const person of [
          "adminOfB",
          "revoked",
          "platformOwnerNoTenant",
        ] as const) {
          expect([person, await aiGrant(person)]).toEqual([
            person,
            expect.stringMatching(
              /eve_ai_settings_grant_profile_tenant_mismatch/,
            ),
          ]);
        }
      }));

    // As WP2a's contribution triggers do (NR-49): a reference an update leaves
    // unchanged is not judged again, so a later revocation never freezes a
    // grant, which must stay possible to switch off.
    it("lets a grant of a person revoked since be switched off, and judges a changed grantee again", () =>
      tx(async () => {
        await expect(aiGrant("unflagged")).resolves.toBeNull();
        await expect(
          policyGrant("unflagged", "staffProfileFlagged"),
        ).resolves.toBeNull();
        await db.query(
          "update authz.memberships set is_active = false where user_id = $1",
          [people.unflagged],
        );
        await expect(
          write(
            "update public.eve_ai_settings_grants set is_active = false where profile_id = $1",
            [people.unflagged],
          ),
        ).resolves.toBeNull();
        await expect(
          write(
            "update public.eve_policy_permission_grants set is_active = false where profile_id = $1",
            [people.unflagged],
          ),
        ).resolves.toBeNull();
        await expect(
          write(
            "update public.eve_ai_settings_grants set profile_id = $2 where profile_id = $1",
            [people.unflagged, people.adminOfB],
          ),
        ).resolves.toMatch(/eve_ai_settings_grant_profile_tenant_mismatch/);
      }));

    it("admits a policy-permission grant when the grantee and the granter are live members of the tenant, and refuses it otherwise", () =>
      tx(async () => {
        await revokeAll();
        await expect(
          policyGrant("otherTenantProfileFlagged", "staffProfileFlagged"),
        ).resolves.toBeNull();

        for (const [grantee, granter] of [
          ["adminOfB", "staffProfileFlagged"],
          ["unflagged", "adminOfB"],
          ["revoked", "staffProfileFlagged"],
        ] as const) {
          expect([
            grantee,
            granter,
            await policyGrant(grantee, granter),
          ]).toEqual([
            grantee,
            granter,
            expect.stringMatching(
              /eve_policy_permission_profile_tenant_mismatch/,
            ),
          ]);
        }
      }));
  });

  describe("a person's own profile edit (atomic_update_profile_with_audit)", () => {
    const edit = (person: Person, tenant: string) =>
      asService(
        `select public.atomic_update_profile_with_audit($1::uuid, $2::uuid, $1::uuid,
           '{"first_name": "Edited"}'::jsonb)`,
        [people[person], tenant],
      );

    const firstName = async (person: Person) =>
      z
        .string()
        .nullable()
        .parse(
          readRow(
            (
              await db.query(
                "select first_name from public.profiles where id = $1",
                [people[person]],
              )
            ).rows[0],
          ).first_name,
        );

    it("edits the profile of a live member whose profile names another tenant", () =>
      tx(async () => {
        await expect(edit("otherTenantProfileFlagged", TA)).resolves.toBeNull();
        await expect(firstName("otherTenantProfileFlagged")).resolves.toBe(
          "Edited",
        );
      }));

    it("reports the profile of someone with no live row in the tenant as not found", () =>
      tx(async () => {
        await expect(edit("adminOfB", TA)).resolves.toMatch(
          /Profile not found/,
        );
        await expect(firstName("adminOfB")).resolves.not.toBe("Edited");
      }));

    // Council round 2 on WP2a, R8c: the profile still names the tenant, so
    // the old test (the profile's tenant column) let a revoked member edit.
    it("refuses a person whose membership in the tenant is revoked", () =>
      tx(async () => {
        await db.query(
          "update authz.memberships set is_active = false where user_id = $1",
          [people.revoked],
        );
        await expect(edit("revoked", TA)).resolves.toMatch(/Profile not found/);
        await expect(firstName("revoked")).resolves.not.toBe("Edited");
      }));
  });

  describe("AL-2910: inside a signed-in request the super_admin actor role is the operator's own second-factor session", () => {
    async function within<T>(
      person: Person | null,
      aal: string,
      run: () => Promise<T>,
    ) {
      await db.query("savepoint signed_in");

      try {
        if (person) {
          await db.query("select set_config('request.jwt.claims', $1, true)", [
            JSON.stringify({ role: "authenticated", sub: people[person], aal }),
          ]);
        }

        return await run();
      } finally {
        await db.query("rollback to savepoint signed_in");
        await db.query("release savepoint signed_in");
      }
    }

    const permitted = async (profile: Person, role: string) =>
      readBoolean(
        readRow(
          (
            await db.query(
              "select public.has_eve_policy_permission($1, $2, $3, 'budget.emergency_override') as allowed",
              [TA, people[profile], role],
            )
          ).rows[0],
        ).allowed,
      );

    async function launchProfile(profile: Person) {
      await db.query("savepoint launch_profile");

      try {
        await db.query(
          "select public.assert_eve_launch_profile($1, $2, 'super_admin')",
          [TA, people[profile]],
        );
        await db.query("release savepoint launch_profile");

        return null;
      } catch (error) {
        await db.query("rollback to savepoint launch_profile");

        return readText(readRow(error).message ?? String(error));
      }
    }

    it("grants platform budget authority to a listed operator only on that operator's own aal2 session, and keeps the service key's call", () =>
      tx(async () => {
        await onList("platformOwner");

        const ask = (who: Person | null, aal: string, role: string) =>
          within(who, aal, () => permitted("platformOwner", role));

        await expect(ask(null, "", "super_admin")).resolves.toBe(true);
        await expect(
          ask("staffProfileFlagged", "aal2", "super_admin"),
        ).resolves.toBe(false);
        await expect(ask("platformOwner", "aal1", "super_admin")).resolves.toBe(
          false,
        );
        await expect(ask("platformOwner", "aal2", "admin")).resolves.toBe(
          false,
        );
        await expect(ask("platformOwner", "aal2", "super_admin")).resolves.toBe(
          true,
        );
        await expect(
          within("superAdminFlagged", "aal2", () =>
            permitted("superAdminFlagged", "super_admin"),
          ),
        ).resolves.toBe(false);
      }));

    it("accepts a listed operator with a live row as the super_admin launch profile only on that operator's own aal2 session, and keeps the service key's call", () =>
      tx(async () => {
        await onList("staffProfileFlagged");

        const ask = (who: Person | null, aal: string) =>
          within(who, aal, () => launchProfile("staffProfileFlagged"));

        const refused = /eve_launch_profile_tenant_mismatch/;
        await expect(ask(null, "")).resolves.toBeNull();
        await expect(ask("superAdminFlagged", "aal2")).resolves.toMatch(
          refused,
        );
        await expect(ask("staffProfileFlagged", "aal1")).resolves.toMatch(
          refused,
        );
        await expect(ask("staffProfileFlagged", "aal2")).resolves.toBeNull();
        await expect(
          within("superAdminFlagged", "aal2", () =>
            launchProfile("superAdminFlagged"),
          ),
        ).resolves.toMatch(refused);
      }));

    it("runs every definer of the application schemas on an empty search path, and leaves no CREATE on schema public to PUBLIC, anon or authenticated", async () => {
      const definers = await db.query(
        `select p.oid::regprocedure::text as fn
           from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where p.prosecdef
            and n.nspname = any ($1)
            and not coalesce('search_path=""' = any (p.proconfig), false)
          order by 1`,
        [
          [
            "public",
            "authz",
            "document_cutover",
            "private",
            "tenant_guard",
            "platform",
          ],
        ],
      );

      expect(readRows(definers.rows).map((r) => r.fn)).toEqual([]);

      const creators = await db.query(
        `select r.grantee
           from (values ('anon'), ('authenticated')) as r (grantee)
          where has_schema_privilege(r.grantee, 'public', 'CREATE')
         union all
         select 'PUBLIC'
           from pg_namespace n, aclexplode(n.nspacl) a
          where n.nspname = 'public' and a.grantee = 0 and a.privilege_type = 'CREATE'`,
      );

      expect(creators.rows).toEqual([]);
    });
  });
});
