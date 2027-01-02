import type { Caller } from "./harness";
import { fixtureSessionId } from "../shared/provider-session";
import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asRole,
  backendPid,
  caller,
  fixtureIds,
  fixtureSql,
  keepAs,
  waitsOn,
  readPgFailure,
} from "./harness";
import { readColumn } from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

const ALIAS_NEEDED = "a restricted or high-risk worker needs a public alias";

const ALIAS_DIFFERS =
  "a restricted or high-risk worker's public alias must differ from the legal name";

const LEVELS_MOVE =
  "A worker's level and alias change through restrict_worker_publication and lift_worker_restriction";

const NO_CAPABILITY =
  "tenant_guard: the selected assignment does not hold the capability this command requires";

const SERVICE_DENIED = "42501 permission denied for table parties";

const NOT_LIVE =
  "tenant_guard: the selected assignment is not a live assignment of the caller in this tenant";

const REMOVED_SINCE_R1 = [
  0x00_01, 0x00_04, 0x00_08, 0x00_0e, 0x00_16, 0x00_1f, 0x00_7f, 0x00_81,
  0x00_84, 0x00_86, 0x00_92, 0x00_9f, 0x07_0f, 0x11_5f, 0x11_60, 0x17_b4,
  0x17_b5, 0x18_0b, 0x18_0c, 0x18_0d, 0x18_0f, 0x20_65, 0x28_00, 0x31_64,
  0xfe_00, 0xfe_07, 0xfe_0f, 0xff_a0, 0xff_f0, 0xff_f4, 0xff_f8, 0xff_f9,
  0xff_fa, 0xff_fb, 0x1_34_30, 0x1_34_37, 0x1_34_3f, 0x1_34_41, 0x1_34_42,
  0x1_bc_a0, 0x1_bc_a1, 0x1_bc_a3, 0x1_d1_59, 0x1_d1_73, 0x1_d1_76, 0x1_d1_7a,
  0xe_00_00, 0xe_00_01, 0xe_00_02, 0xe_00_10, 0xe_00_1f, 0xe_00_20, 0xe_00_4f,
  0xe_00_7f, 0xe_00_80, 0xe_00_bf, 0xe_00_ff, 0xe_01_00, 0xe_01_77, 0xe_01_ef,
  0xe_01_f0, 0xe_08_f7, 0xe_0f_ff,
];

async function publicationResult(call: Promise<unknown>) {
  try {
    await call;

    return "done";
  } catch (error) {
    const err = readPgFailure(error);

    return `${err.code ?? "?"} ${err.message ?? ""}`;
  }
}

describe.skipIf(!ADMIN_URL)(
  "AL-2678 worker safety room (plan WP5 lines 984 and 1003-1007, Phase 10, W5-R7)",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const id = {
      ...fixtureIds(),
      UST: randomUUID(),
      mST: randomUUID(),
      UOP: randomUUID(),
    };

    const queryAs = asRole(db, id);
    const writeAs = keepAs(db, id);
    const admin = caller(id, "US", "mS", "TA");

    const plainStaff = {
      sub: "UST",
      headers: { "x-asym-tenant": id.TA, "x-asym-assignment": id.mST },
    };

    const staffB = caller(id, "UBS", "mBS", "TB");

    const staffBforgedA = {
      sub: "UBS",
      headers: { "x-asym-tenant": id.TA, "x-asym-assignment": id.mBS },
    };

    const donor = caller(id, "UDA", "mDA", "TA");
    const missionary = caller(id, "UM", "mM", "TA");

    const operator = {
      sub: "UOP",
      aal: "aal2",
      headers: { "x-asym-tenant": id.TA },
    };

    beforeAll(async () => {
      await db.connect();
      await db.query("begin");
      await db.query(fixtureSql(id));
      await db.query(
        "update authz.memberships set is_tenant_admin = true where id = $1",
        [id.mS],
      );
      await db.query("insert into auth.users (id) values ($1), ($2)", [
        id.UST,
        id.UOP,
      ]);
      await db.query(
        "delete from authz.memberships where user_id in ($1, $2)",
        [id.UST, id.UOP],
      );
      await db.query(
        "insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active) values ($1, $2, $3, 'staff', 'development', true)",
        [id.mST, id.UST, id.TA],
      );
      await db.query(
        "insert into authz.platform_operators (user_id, added_by, reason) values ($1, 'acc2678', 'fixture operator')",
        [id.UOP],
      );
    });

    afterAll(async () => {
      await db.query("rollback");
      await db.end();
    });

    const run = (who: Caller, sql: string) =>
      queryAs("authenticated", who, sql);

    const act = (who: Caller, sql: string) =>
      writeAs("authenticated", who, sql);

    const setIdentity = (
      who: Caller,
      party: string,
      level: string | null,
      alias: string | null,
      reason = "fixture",
    ) =>
      act(
        who,
        `select public.set_worker_identity('${id.TA}', '${party}', 'Legal Name', 'Real Country', 'Precise Place', null, ${level ? `'${level}'` : "null"}, ${alias ? `'${alias}'` : "null"}, ${reason === "" ? "''" : `'${reason}'`}) as r`,
      );

    it("set_worker_identity with no level leaves the standard level with the unreviewed marker, and the worker raises the signal; confirming it marks it manual and clears the signal", async () => {
      await db.query("savepoint s");

      try {
        const created = await setIdentity(admin, id.pM2, null, null);
        expect(created.code, created.message).toBeNull();
        expect(readColumn(created.rows[0], "r")).toMatchObject({
          created: true,
          security_level: "standard",
          security_level_source: "unreviewed_default",
        });

        const signal = async () =>
          (
            await run(
              admin,
              "select party_id from public.unreviewed_worker_security_levels()",
            )
          ).rows.map((r) => r.party_id);

        await expect(signal()).resolves.toEqual(
          expect.arrayContaining([id.pM2, id.pMA]),
        );

        const confirmed = await act(
          admin,
          `select public.restrict_worker_publication('${id.TA}', '${id.pM2}', 'standard', null, null, 'Reviewed with the field director') as r`,
        );

        expect(readColumn(confirmed.rows[0], "r")).toMatchObject({
          security_level: "standard",
          security_level_source: "manual",
        });
        await expect(signal()).resolves.not.toContain(id.pM2);
        await expect(signal()).resolves.toContain(id.pMA);
        expect(
          (
            await run(
              plainStaff,
              "select party_id from public.unreviewed_worker_security_levels()",
            )
          ).rows.map((r) => r.party_id),
        ).toContain(id.pMA);

        for (const who of [donor, missionary, staffBforgedA, operator]) {
          const signalRead = await run(
            who,
            "select * from public.unreviewed_worker_security_levels()",
          );

          expect(signalRead.code, signalRead.message).toBeNull();
          expect(signalRead.rows).toEqual([]);
        }

        const audit = await db.query(
          "select action, details->>'reason' reason from public.audit_logs where tenant_id = $1 and resource_id = $2 order by created_at, action",
          [id.TA, id.pM2],
        );

        expect(audit.rows).toEqual([
          { action: "worker_identity_set", reason: "fixture" },
          {
            action: "worker_publication_restricted",
            reason: "Reviewed with the field director",
          },
        ]);
      } finally {
        await db.query("rollback to savepoint s");
      }
    });

    it("a staff member's direct insert or update of a Party's level, alias or do-not-publish is refused (42501), and the restrict and lift commands set them with a reason and an audit row", async () => {
      await db.query("savepoint s");

      try {
        for (const sql of [
          `update public.parties set security_level = 'restricted' where id = '${id.pMA}'`,
          `update public.parties set public_alias = 'X' where id = '${id.pMA}'`,
          `update public.parties set do_not_publish = true where id = '${id.pMA}'`,
          `update public.parties set security_level_source = 'manual' where id = '${id.pMA}'`,
          `insert into public.parties (tenant_id, display_name, security_level, public_alias, do_not_publish) values ('${id.TA}', 'x', 'restricted', 'y', true)`,
        ]) {
          const refused = await run(admin, sql);
          expect(refused.code, sql).toBe("42501");
          expect(refused.message, sql).toBe(
            "permission denied for table parties",
          );
        }

        expect(
          (await setIdentity(admin, id.pMA, "restricted", "Shepherd")).code,
        ).toBeNull();

        const restricted = await act(
          admin,
          `select public.restrict_worker_publication('${id.TA}', '${id.pMA}', 'high_risk', 'Shepherd Two', true, 'Threat assessment') as r`,
        );

        expect(readColumn(restricted.rows[0], "r")).toMatchObject({
          security_level: "high_risk",
          security_level_source: "manual",
          do_not_publish: true,
        });

        const row = await db.query(
          "select public_alias from public.parties where id = $1",
          [id.pMA],
        );

        expect(row.rows).toEqual([{ public_alias: "Shepherd Two" }]);

        const lowered = await act(
          admin,
          `select public.restrict_worker_publication('${id.TA}', '${id.pMA}', 'sensitive', null, null, 'lower')`,
        );

        expect(lowered.code, "restrict never lowers").toBe("22023");
        expect(lowered.message).toBe(
          "Lowering a level is lift_worker_restriction's",
        );

        const lifted = await act(
          admin,
          `select public.lift_worker_restriction('${id.TA}', '${id.pMA}', 'standard', true, 'Returned home') as r`,
        );

        expect(readColumn(lifted.rows[0], "r")).toMatchObject({
          security_level: "standard",
          security_level_source: "manual",
          do_not_publish: false,
        });

        const raised = await act(
          admin,
          `select public.lift_worker_restriction('${id.TA}', '${id.pMA}', 'restricted', null, 'raise')`,
        );

        expect(raised.code, "lift never raises").toBe("22023");
        expect(raised.message).toBe(
          "Raising a level is restrict_worker_publication's",
        );

        for (const reason of ["", "   "]) {
          const unreasoned = await act(
            admin,
            `select public.restrict_worker_publication('${id.TA}', '${id.pMA}', 'restricted', null, null, '${reason}')`,
          );

          expect(unreasoned.code).toBe("22023");
          expect(unreasoned.message).toBe("A reason is required");
        }

        const edited = await run(
          admin,
          `select public.set_worker_identity('${id.TA}', '${id.pMA}', 'Legal', null, null, null, 'restricted', null, 'edit')`,
        );

        expect(
          edited.code,
          "after creation the level moves only through restrict and lift",
        ).toBe("22023");
        expect(edited.message).toBe(LEVELS_MOVE);

        for (const [who, message] of [
          [plainStaff, NO_CAPABILITY],
          [donor, NO_CAPABILITY],
          [missionary, NO_CAPABILITY],
          [staffBforgedA, NOT_LIVE],
        ] as const) {
          for (const sql of [
            `select public.restrict_worker_publication('${id.TA}', '${id.pMA}', 'restricted', 'A', null, 'r')`,
            `select public.lift_worker_restriction('${id.TA}', '${id.pMA}', 'standard', true, 'r')`,
            `select public.set_worker_identity('${id.TA}', '${id.pM2}', 'Legal', null, null, null, null, null, 'r')`,
          ]) {
            const refused = await run(who, sql);
            expect(refused.code, sql).toBe("42501");
            expect(refused.message, sql).toBe(message);
          }
        }

        const audit = await db.query(
          "select action from public.audit_logs where tenant_id = $1 and resource_id = $2 order by created_at, action",
          [id.TA, id.pMA],
        );

        expect(audit.rows.map((r) => readColumn(r, "action"))).toEqual([
          "worker_identity_set",
          "worker_publication_restricted",
          "worker_restriction_lifted",
        ]);
      } finally {
        await db.query("rollback to savepoint s");
      }
    });

    it("each safety command refuses a request whose organization header is missing or names another organization than the one it enters (42501), and changes nothing, as the Member Care and Sites commands do until begin_human_command checks it itself", async () => {
      await db.query("savepoint s");

      try {
        const before = await db.query(
          "select id, security_level, public_alias, do_not_publish from public.parties where tenant_id = $1 order by id",
          [id.TA],
        );

        const restrictedBefore = await db.query(
          "select party_id, legal_name from private.party_restricted where tenant_id = $1 order by party_id",
          [id.TA],
        );

        const callers: Caller[] = [
          { sub: "US", headers: { "x-asym-assignment": id.mS } },
          {
            sub: "US",
            headers: { "x-asym-tenant": id.TB, "x-asym-assignment": id.mS },
          },
        ];

        for (const who of callers) {
          for (const sql of [
            `select public.restrict_worker_publication('${id.TA}', '${id.pMA}', 'high_risk', 'Shepherd', true, 'r')`,
            `select public.lift_worker_restriction('${id.TA}', '${id.pMA}', 'standard', true, 'r')`,
            `select public.set_worker_identity('${id.TA}', '${id.pM2}', 'Legal', null, null, null, null, null, 'r')`,
          ]) {
            const refused = await run(who, sql);
            expect(refused.code, sql).toBe("42501");
            expect(refused.message, sql).toContain(
              "request tenant scope is required and must match command tenant",
            );
          }
        }

        const after = await db.query(
          "select id, security_level, public_alias, do_not_publish from public.parties where tenant_id = $1 order by id",
          [id.TA],
        );

        expect(after.rows).toEqual(before.rows);

        const restrictedAfter = await db.query(
          "select party_id, legal_name from private.party_restricted where tenant_id = $1 order by party_id",
          [id.TA],
        );

        expect(restrictedAfter.rows).toEqual(restrictedBefore.rows);
      } finally {
        await db.query("rollback to savepoint s");
      }
    });

    it("a restricted or high-risk level without an alias, or with the legal name as alias, is refused from either table for every role (D-18, AL-2678 r2b1 Q6: service_role may no longer write a Party's level or alias at all, so its every attempt is 42501 permission denied for table parties; postgres and tenant_guard unchanged)", async () => {
      await db.query("savepoint s");

      try {
        await db.query(
          "insert into private.party_restricted (party_id, tenant_id, legal_name) values ($1, $2, 'Legal Name')",
          [id.pMA, id.TA],
        );

        const attempt = async (role: string, sql: string) => {
          await db.query("savepoint attempt");

          try {
            await db.query(`set local role ${role}`);

            if (role === "tenant_guard") {
              await db.query(`select tenant_guard.enter('${id.TA}')`);
            }

            await db.query(sql);

            return null;
          } catch (error) {
            const err = readPgFailure(error);

            return `${err.code ?? "?"} ${err.message ?? ""}`;
          } finally {
            await db.query("rollback to savepoint attempt");
          }
        };

        for (const level of ["restricted", "high_risk"]) {
          for (const role of ["postgres", "tenant_guard", "service_role"]) {
            for (const [alias, problem] of [
              ["null", ALIAS_NEEDED],
              ["''", ALIAS_NEEDED],
              ["'  '", ALIAS_NEEDED],
              ["'legal name'", ALIAS_DIFFERS],
              ["' Legal Name '", ALIAS_DIFFERS],
            ]) {
              await expect(
                attempt(
                  role,
                  `update public.parties set security_level = '${level}', public_alias = ${alias} where id = '${id.pMA}'`,
                ),
                `${role} ${level} ${alias}`,
              ).resolves.toBe(
                role === "service_role" ? SERVICE_DENIED : `23514 ${problem}`,
              );
            }

            await expect(
              attempt(
                role,
                `update public.parties set security_level = '${level}', public_alias = 'Shepherd' where id = '${id.pMA}'`,
              ),
              `${role} ${level} with a distinct alias`,
            ).resolves.toBe(role === "service_role" ? SERVICE_DENIED : null);
          }

          await db.query("savepoint level");
          await db.query(
            `update public.parties set security_level = '${level}', public_alias = 'Shepherd' where id = '${id.pMA}'`,
          );

          for (const role of ["postgres", "tenant_guard"]) {
            await expect(
              attempt(
                role,
                `update private.party_restricted set legal_name = 'SHEPHERD' where party_id = '${id.pMA}'`,
              ),
              `${role} renames the legal name to the alias`,
            ).resolves.toBe(`23514 ${ALIAS_DIFFERS}`);
          }

          await expect(
            attempt(
              "postgres",
              `insert into public.parties (tenant_id, display_name, security_level) values ('${id.TA}', 'New', '${level}')`,
            ),
          ).resolves.toBe(`23514 ${ALIAS_NEEDED}`);
          await db.query("rollback to savepoint level");
        }

        const ruled = await setIdentity(admin, id.pM2, "restricted", null);
        expect(ruled.code, "the command meets the same rule").toBe("23514");
        expect(ruled.message).toBe(ALIAS_NEEDED);
      } finally {
        await db.query("rollback to savepoint s");
      }
    });

    it("the alias rule and every stored name use one normalized form (bot triage #2 and #4): an alias that differs from the legal name only by a tab, a line break, a no-break space, a zero-width space or a no-break space inside a two-word name is refused through every entry; an alias of one tab is refused; a reason of tabs and line breaks is refused; names and reasons are stored normalized; the projection and the CHECK agree with the shared form, also on the characters part 2-r1 removes, which the projection removes in each slot", async () => {
      await db.query("savepoint s");

      const direct = async (sql: string) => {
        await db.query("savepoint direct");

        try {
          await db.query(sql);

          return null;
        } catch (error) {
          const err = readPgFailure(error);

          return `${err.code ?? "?"} ${err.message ?? ""}`;
        } finally {
          await db.query("rollback to savepoint direct");
        }
      };

      const refusal = async (sql: string) => {
        const r = await run(admin, sql);

        return r.code === null ? null : `${r.code} ${r.message}`;
      };

      try {
        const legal = "'Alice Smith'";

        const sameName = [
          ["a trailing tab", "'Alice Smith' || chr(9)"],
          ["a trailing line break", "'Alice Smith' || chr(10)"],
          ["a trailing no-break space", "'Alice Smith' || chr(160)"],
          ["a trailing zero-width space", "'Alice Smith' || chr(8203)"],
          ["a no-break space inside", "'Alice' || chr(160) || 'Smith'"],
          [
            "a zero-width space inside a word",
            "'Alice Sm' || chr(8203) || 'ith'",
          ],
          ["case and doubled spaces", "'  alice   SMITH '"],
        ] as const;

        const blank = [
          ["one tab", "chr(9)"],
          ["a line break and a no-break space", "chr(10) || chr(160)"],
          ["a zero-width space", "chr(8203)"],
        ] as const;

        for (const [label, alias] of [...sameName, ...blank]) {
          const problem = blank.some(([b]) => b === label)
            ? ALIAS_NEEDED
            : ALIAS_DIFFERS;

          await expect(
            refusal(
              `select public.set_worker_identity('${id.TA}', '${id.pMA}', ${legal}, null, null, null, 'restricted', ${alias}, 'r')`,
            ),
            `set_worker_identity at creation: ${label}`,
          ).resolves.toBe(`23514 ${problem}`);
        }

        const created = await act(
          admin,
          `select public.set_worker_identity('${id.TA}', '${id.pM2}', 'Alice' || chr(160) || ' Smith' || chr(9), null, null, null, null, null, 'fixture')`,
        );

        expect(created.code, created.message).toBeNull();
        expect(
          (
            await db.query(
              "select legal_name from private.party_restricted where party_id = $1",
              [id.pM2],
            )
          ).rows,
        ).toEqual([{ legal_name: "Alice Smith" }]);

        for (const [label, alias] of [...sameName, ...blank]) {
          const problem = blank.some(([b]) => b === label)
            ? ALIAS_NEEDED
            : ALIAS_DIFFERS;

          await expect(
            refusal(
              `select public.restrict_worker_publication('${id.TA}', '${id.pM2}', 'restricted', ${alias}, null, 'r')`,
            ),
            `restrict_worker_publication: ${label}`,
          ).resolves.toBe(`23514 ${problem}`);
          await expect(
            direct(
              `update public.parties set security_level = 'restricted', security_level_source = 'manual', public_alias = ${alias} where id = '${id.pM2}'`,
            ),
            `a direct write of parties: ${label}`,
          ).resolves.toBe(`23514 ${problem}`);
        }

        const restricted = await act(
          admin,
          `select public.restrict_worker_publication('${id.TA}', '${id.pM2}', 'restricted', '  Cedar' || chr(9), null, 'Reviewed' || chr(9) || chr(160) || 'twice ') as r`,
        );

        expect(restricted.code, restricted.message).toBeNull();
        expect(
          (
            await db.query(
              "select public_alias from public.parties where id = $1",
              [id.pM2],
            )
          ).rows,
        ).toEqual([{ public_alias: "Cedar" }]);
        expect(
          (
            await db.query(
              "select details->>'reason' reason from public.audit_logs where resource_id = $1 and action = 'worker_publication_restricted'",
              [id.pM2],
            )
          ).rows,
        ).toEqual([{ reason: "Reviewed twice" }]);

        for (const [label, name] of [
          ["a trailing line break", "'Cedar' || chr(10)"],
          ["a trailing no-break space", "'Cedar' || chr(160)"],
          ["a zero-width space inside", "'Ced' || chr(8203) || 'ar'"],
        ] as const) {
          await expect(
            direct(
              `update private.party_restricted set legal_name = ${name} where party_id = '${id.pM2}'`,
            ),
            `a direct write of the legal name: ${label}`,
          ).resolves.toBe(`23514 ${ALIAS_DIFFERS}`);
          await expect(
            refusal(
              `select public.set_worker_identity('${id.TA}', '${id.pM2}', ${name}, null, null, null, null, null, 'r')`,
            ),
            `set_worker_identity editing the legal name: ${label}`,
          ).resolves.toBe(`23514 ${ALIAS_DIFFERS}`);
        }

        await expect(
          direct(
            `insert into private.party_restricted (party_id, tenant_id, legal_name) values ('${id.pMA}', '${id.TA}', chr(9) || chr(160) || chr(8203))`,
          ),
          "the CHECK refuses a legal name of whitespace and invisible characters",
        ).resolves.toBe(
          '23514 new row for relation "party_restricted" violates check constraint "party_restricted_legal_name_check"',
        );

        for (const sql of [
          `select public.set_worker_identity('${id.TA}', '${id.pMA}', 'Legal', null, null, null, null, null, REASON)`,
          `select public.restrict_worker_publication('${id.TA}', '${id.pM2}', 'high_risk', null, null, REASON)`,
          `select public.lift_worker_restriction('${id.TA}', '${id.pM2}', 'standard', true, REASON)`,
        ]) {
          for (const reason of [
            "chr(9)",
            "chr(10)",
            "chr(9) || chr(10) || chr(160) || chr(8203)",
          ]) {
            await expect(
              refusal(sql.replace("REASON", reason)),
              `${sql.slice(14, 40)} with reason ${reason}`,
            ).resolves.toBe("22023 A reason is required");
          }
        }

        const samples = [
          ...sameName.map(([, s]) => s),
          ...blank.map(([, s]) => s),
          "'Cedar'",
          "''",
          "null",
          "' Shepherd' || chr(12288) || chr(65279)",
          "'Jose' || chr(769)",
          "'Jose' || chr(847) || chr(769)",
          "'Ali' || chr(173) || 'ce'",
          "chr(65313) || 'lice'",
          "chr(8295) || 'Alice' || chr(8297)",
          ...REMOVED_SINCE_R1.flatMap((c) => [
            `'Al' || chr(${c}) || 'ice'`,
            `'Alice' || chr(${c})`,
            `chr(${c})`,
          ]),
        ];

        for (const s of samples) {
          const agree = await db.query(
            `select public.worker_public_display_name(${s}, null, null) is not distinct from private.normalize_safety_text(${s}) as alias_slot,
                    public.worker_public_display_name(null, ${s}, null) is not distinct from private.normalize_safety_text(${s}) as approved_slot`,
          );

          expect(agree.rows, s).toEqual([
            { alias_slot: true, approved_slot: true },
          ]);
        }

        for (const c of REMOVED_SINCE_R1) {
          const projected = await db.query(
            `select public.worker_public_display_name('Al' || chr(${c}) || 'ice', null, null) as alias_slot,
                    public.worker_public_display_name(null, 'Alice' || chr(${c}), null) as approved_slot,
                    public.worker_public_display_name(chr(${c}), null, 'Party') as blank_alias`,
          );

          expect(projected.rows, `U+${c.toString(16)}`).toEqual([
            {
              alias_slot: "Alice",
              approved_slot: "Alice",
              blank_alias: "Party",
            },
          ]);
        }
      } finally {
        await db.query("rollback to savepoint s");
      }
    });

    it("the alias rule compares text that renders the same as the same (bot review #35, the coordinator's L1): a decomposed accent, a fullwidth name, a soft hyphen, a direction mark, a directional isolate, an accented capital, a second accented sample and a combining grapheme joiner between a letter and its accent are refused in both directions; a decomposed alias is stored and projected composed", async () => {
      await db.query("savepoint s");

      const refusal = async (sql: string) => {
        const r = await run(admin, sql);

        return r.code === null ? null : `${r.code} ${r.message}`;
      };

      const direct = async (sql: string) => {
        await db.query("savepoint direct");

        try {
          await db.query(sql);

          return null;
        } catch (error) {
          const err = readPgFailure(error);

          return `${err.code ?? "?"} ${err.message ?? ""}`;
        } finally {
          await db.query("rollback to savepoint direct");
        }
      };

      try {
        const pairs = [
          [
            "a decomposed alias against a composed legal name",
            "'Jos' || chr(233)",
            "'Jose' || chr(769)",
          ],
          [
            "a fullwidth alias against a plain legal name",
            "'Alice'",
            "chr(65313) || chr(65356) || chr(65353) || chr(65347) || chr(65349)",
          ],
          ["a soft hyphen inside", "'Alice'", "'Ali' || chr(173) || 'ce'"],
          [
            "a left-to-right mark at the end",
            "'Alice'",
            "'Alice' || chr(8206)",
          ],
          [
            "a right-to-left isolate around the name",
            "'Alice'",
            "chr(8295) || 'Alice' || chr(8297)",
          ],
          [
            "an accented capital against its small letter",
            "chr(201) || 'lodie'",
            "chr(233) || 'lodie'",
          ],
          [
            "a second accented sample, decomposed",
            "'Fran' || chr(231) || 'ois'",
            "'Franc' || chr(807) || 'ois'",
          ],
          [
            "a combining grapheme joiner between a letter and its accent",
            "'Jos' || chr(233)",
            "'Jose' || chr(847) || chr(769)",
          ],
        ] as const;

        for (const [label, legal, alias] of pairs) {
          await db.query("savepoint pair");

          const made = await act(
            admin,
            `select public.set_worker_identity('${id.TA}', '${id.pMA}', ${legal}, null, null, null, null, null, 'fixture')`,
          );

          expect(made.code, `${label}: ${made.message}`).toBeNull();
          await expect(
            refusal(
              `select public.restrict_worker_publication('${id.TA}', '${id.pMA}', 'restricted', ${alias}, null, 'r')`,
            ),
            label,
          ).resolves.toBe(`23514 ${ALIAS_DIFFERS}`);
          await db.query("rollback to savepoint pair");
        }

        const made = await act(
          admin,
          `select public.set_worker_identity('${id.TA}', '${id.pMA}', 'Joseph', null, null, null, null, null, 'fixture')`,
        );

        expect(made.code, made.message).toBeNull();

        const restricted = await act(
          admin,
          `select public.restrict_worker_publication('${id.TA}', '${id.pMA}', 'restricted', 'Rene' || chr(769), null, 'r')`,
        );

        expect(restricted.code, restricted.message).toBeNull();
        expect(
          (
            await db.query(
              "select public_alias = 'Ren' || chr(233) as composed from public.parties where id = $1",
              [id.pMA],
            )
          ).rows,
          "a decomposed alias is stored composed",
        ).toEqual([{ composed: true }]);
        await expect(
          direct(
            `update private.party_restricted set legal_name = 'Rene' || chr(769) where party_id = '${id.pMA}'`,
          ),
          "the reverse: a decomposed legal name against a stored composed alias",
        ).resolves.toBe(`23514 ${ALIAS_DIFFERS}`);
        await expect(
          direct(
            `update private.party_restricted set legal_name = 'Ren' || chr(233) where party_id = '${id.pMA}'`,
          ),
          "the composed legal name, the same",
        ).resolves.toBe(`23514 ${ALIAS_DIFFERS}`);
        await expect(
          direct(
            `update private.party_restricted set legal_name = 'Joseph Cedar' where party_id = '${id.pMA}'`,
          ),
          "the green case",
        ).resolves.toBeNull();
        expect(
          (
            await db.query(
              "select public.worker_public_display_name('Jose' || chr(769), null, null) = 'Jos' || chr(233) as composed",
            )
          ).rows,
          "the projection returns the composed form",
        ).toEqual([{ composed: true }]);
      } finally {
        await db.query("rollback to savepoint s");
      }
    });

    it("restrict's audit row says alias_changed only when the normalized alias changed (bot review #39, the coordinator's L2)", async () => {
      await db.query("savepoint s");

      try {
        for (const [alias, reason] of [
          ["'Cedar'", "first"],
          ["'Cedar' || chr(160)", "confirm"],
          ["'Birch'", "change"],
        ] as const) {
          const restricted = await act(
            admin,
            `select public.restrict_worker_publication('${id.TA}', '${id.pM2}', 'restricted', ${alias}, null, '${reason}')`,
          );

          expect(
            restricted.code,
            `${reason}: ${restricted.message}`,
          ).toBeNull();
        }

        expect(
          (
            await db.query(
              "select details->>'reason' as reason, details->>'alias_changed' as changed from public.audit_logs where resource_id = $1 and action = 'worker_publication_restricted' order by created_at, details->>'reason'",
              [id.pM2],
            )
          ).rows,
        ).toEqual([
          { reason: "change", changed: "true" },
          { reason: "confirm", changed: "false" },
          { reason: "first", changed: "true" },
        ]);
      } finally {
        await db.query("rollback to savepoint s");
      }
    });

    it("a signed-in user reads nothing of party_restricted directly; tenant staff with safety.restrict_publication read a worker's legal name only through the audited reveal with a reason; plain staff, a donor, a missionary, another tenant's staff and an operator without a staff membership do not; read_party_restricted runs for nobody (D-18, AL-2678 r2b1 R2B-Q1: the read function lost its signed-in grant and plain staff lost the read)", async () => {
      await db.query("savepoint s");

      try {
        expect(
          (await setIdentity(admin, id.pMA, "restricted", "Shepherd")).code,
        ).toBeNull();

        for (const who of [admin, donor, missionary, staffB]) {
          const direct = await run(
            who,
            "select * from private.party_restricted",
          );

          expect(direct.code).toBe("42501");
          expect(direct.message).toBe("permission denied for schema private");
        }

        const reveal = (who: Caller) =>
          act(
            who,
            `select public.reveal_worker_identity('${id.TA}', '${id.pMA}', 'Field security review') as r`,
          );

        const revealed = await reveal(admin);
        expect(revealed.code, revealed.message).toBeNull();
        expect(readColumn(revealed.rows[0], "r")).toEqual({
          party_id: id.pMA,
          legal_name: "Legal Name",
          real_country: "Real Country",
          precise_location: "Precise Place",
          real_photo_asset_id: null,
        });

        for (const who of [
          plainStaff,
          donor,
          missionary,
          staffB,
          staffBforgedA,
          operator,
          { sub: "UOP", aal: "aal2" },
        ]) {
          const result = await reveal(who);
          expect(result.code, JSON.stringify(who)).toBe("42501");
          expect(result.rows).toEqual([]);
        }

        for (const who of [admin, plainStaff, donor, missionary, staffB]) {
          const old = await run(
            who,
            `select * from public.read_party_restricted('${id.pMA}')`,
          );

          expect(old.code).toBe("42501");
          expect(old.message).toBe(
            "permission denied for function read_party_restricted",
          );
        }
      } finally {
        await db.query("rollback to savepoint s");
      }
    });

    it("the name projection gives the alias, else the approved profile's name, else the Party's name, and never the legal name", async () => {
      const name = async (
        alias: string | null,
        approved: string | null,
        party: string,
      ) =>
        readColumn(
          (
            await run(
              donor,
              `select public.worker_public_display_name(${alias === null ? "null" : `'${alias}'`}, ${approved === null ? "null" : `'${approved}'`}, '${party}') as n`,
            )
          ).rows[0],
          "n",
        );

      await expect(name("Shepherd", "Approved", "Party")).resolves.toBe(
        "Shepherd",
      );
      await expect(name("  ", "Approved", "Party")).resolves.toBe("Approved");
      await expect(name(null, null, "Party")).resolves.toBe("Party");
      await expect(name(null, " ", "Party")).resolves.toBe("Party");

      const seeded = await db.query(
        `select public.worker_public_display_name(p.public_alias, null, p.display_name) n, r.legal_name
           from public.parties p join private.party_restricted r on r.party_id = p.id`,
      );

      for (const row of seeded.rows) {
        expect(readColumn(row, "n")).not.toBe(readColumn(row, "legal_name"));
      }
    });

    it("set_worker_identity on a worker restricted first keeps the level, its source, the alias and do-not-publish, still records the legal identity, and its audit row carries before and after (finding B1)", async () => {
      await db.query("savepoint s");

      try {
        const restricted = await act(
          admin,
          `select public.restrict_worker_publication('${id.TA}', '${id.pM2}', 'high_risk', 'Cedar', true, 'Urgent threat') as r`,
        );

        expect(restricted.code, restricted.message).toBeNull();

        const identified = await act(
          admin,
          `select public.set_worker_identity('${id.TA}', '${id.pM2}', 'Real Legal Name', 'Closed Country', 'Exact City', null, null, null, 'Record legal identity') as r`,
        );

        expect(identified.code, identified.message).toBeNull();

        const state = {
          security_level: "high_risk",
          security_level_source: "manual",
          public_alias: "Cedar",
          do_not_publish: true,
        };

        expect(
          (
            await db.query(
              "select security_level, security_level_source, public_alias, do_not_publish from public.parties where id = $1",
              [id.pM2],
            )
          ).rows,
        ).toEqual([state]);
        expect(
          (
            await db.query(
              "select legal_name from private.party_restricted where party_id = $1",
              [id.pM2],
            )
          ).rows,
        ).toEqual([{ legal_name: "Real Legal Name" }]);

        const audited = {
          security_level: "high_risk",
          security_level_source: "manual",
          alias_set: true,
          do_not_publish: true,
        };

        const row = (
          await db.query(
            "select details->'before' as before, details->'after' as after, details->'alias_changed' as alias_changed, details::text as text from public.audit_logs where tenant_id = $1 and resource_id = $2 and action = 'worker_identity_set'",
            [id.TA, id.pM2],
          )
        ).rows;

        expect(row).toHaveLength(1);
        expect(row[0]).toMatchObject({
          before: audited,
          after: audited,
          alias_changed: false,
        });

        for (const text of [
          "Cedar",
          "Real Legal Name",
          "Closed Country",
          "Exact City",
        ]) {
          expect(readColumn(row[0], "text"), text).not.toContain(text);
        }
      } finally {
        await db.query("rollback to savepoint s");
      }
    });

    it("set_worker_identity's audit row holds whether an alias was set before and after and whether it changed, never its text, the legal name or a place, even for a standard worker whose alias equals the legal name (bot review #28, coordinator's BF10)", async () => {
      await db.query("savepoint s");

      try {
        const created = await act(
          admin,
          `select public.set_worker_identity('${id.TA}', '${id.pMA}', 'Legal Name', 'Real Country', 'Precise Place', 'Shown Name', null, 'Legal Name', 'fixture')`,
        );

        expect(created.code, created.message).toBeNull();

        const row = (
          await db.query(
            "select details->'before' as before, details->'after' as after, details->'alias_changed' as alias_changed, details::text as text from public.audit_logs where tenant_id = $1 and resource_id = $2 and action = 'worker_identity_set'",
            [id.TA, id.pMA],
          )
        ).rows;

        expect(row).toHaveLength(1);
        expect(row[0]).toMatchObject({
          before: {
            security_level: "standard",
            security_level_source: "unreviewed_default",
            alias_set: false,
            do_not_publish: false,
          },
          after: {
            security_level: "standard",
            security_level_source: "unreviewed_default",
            alias_set: true,
            do_not_publish: false,
          },
          alias_changed: true,
        });

        for (const text of [
          "Legal Name",
          "Real Country",
          "Precise Place",
          "Shown Name",
        ]) {
          expect(readColumn(row[0], "text"), text).not.toContain(text);
        }

        const others = await db.query<{ action: string; text: string | null }>(
          "select action, details::text as text from public.audit_logs where tenant_id = $1 and action like 'worker_%'",
          [id.TA],
        );

        for (const other of others.rows) {
          for (const text of ["Legal Name", "Real Country", "Precise Place"]) {
            expect(other.text, `${other.action}: ${text}`).not.toContain(text);
          }
        }
      } finally {
        await db.query("rollback to savepoint s");
      }
    });

    it("set_worker_identity refuses a level or an alias argument (22023) once a worker's level was set or reviewed, and a worker confirmed standard keeps its manual source (finding B1)", async () => {
      await db.query("savepoint s");

      try {
        expect(
          (
            await act(
              admin,
              `select public.restrict_worker_publication('${id.TA}', '${id.pM2}', 'high_risk', 'Cedar', true, 'Urgent threat')`,
            )
          ).code,
        ).toBeNull();

        for (const [label, level, alias] of [
          ["a lower level", "standard", null],
          ["another alias", null, "Other alias"],
        ] as const) {
          const refused = await setIdentity(admin, id.pM2, level, alias);
          expect(refused.code, label).toBe("22023");
          expect(refused.message, label).toBe(LEVELS_MOVE);
        }

        expect(
          (
            await db.query(
              "select security_level, public_alias from public.parties where id = $1",
              [id.pM2],
            )
          ).rows,
        ).toEqual([{ security_level: "high_risk", public_alias: "Cedar" }]);
      } finally {
        await db.query("rollback to savepoint s");
      }

      await db.query("savepoint s");

      try {
        expect(
          (
            await act(
              admin,
              `select public.restrict_worker_publication('${id.TA}', '${id.pM2}', 'standard', null, null, 'Reviewed with the field director')`,
            )
          ).code,
        ).toBeNull();
        expect((await setIdentity(admin, id.pM2, null, null)).code).toBeNull();
        expect(
          (
            await db.query(
              "select security_level, security_level_source from public.parties where id = $1",
              [id.pM2],
            )
          ).rows,
        ).toEqual([
          { security_level: "standard", security_level_source: "manual" },
        ]);
      } finally {
        await db.query("rollback to savepoint s");
      }
    });

    it("an administrator of A naming a Party of B in any of the three commands is answered P0002 and nothing changes in B (finding B6)", async () => {
      await db.query("savepoint s");

      try {
        const party = () =>
          db.query(
            "select security_level, security_level_source, public_alias, do_not_publish, updated_at from public.parties where id = $1",
            [id.pMB],
          );

        const before = (await party()).rows;

        for (const sql of [
          `select public.set_worker_identity('${id.TA}', '${id.pMB}', 'Legal', null, null, null, null, null, 'r')`,
          `select public.restrict_worker_publication('${id.TA}', '${id.pMB}', 'high_risk', 'Cedar', true, 'r')`,
          `select public.lift_worker_restriction('${id.TA}', '${id.pMB}', 'standard', true, 'r')`,
        ]) {
          const missing = await act(admin, sql);
          expect(missing.code, sql).toBe("P0002");
          expect(missing.message, sql).toBe(
            "No Party with that id in this organization",
          );
        }

        expect((await party()).rows).toEqual(before);
        expect(
          (
            await db.query(
              `select (select count(*) from private.party_restricted where party_id = $1) restricted,
                      (select count(*) from public.audit_logs where resource_id = $1::text) audits`,
              [id.pMB],
            )
          ).rows,
        ).toEqual([{ restricted: "0", audits: "0" }]);
      } finally {
        await db.query("rollback to savepoint s");
      }
    });

    it("the unreviewed signal answers B's own staff with B's workers only (finding B6)", async () => {
      const signal = await run(
        staffB,
        "select party_id from public.unreviewed_worker_security_levels()",
      );

      expect(signal.code, signal.message).toBeNull();
      expect(signal.rows.map((r) => r.party_id)).toEqual([id.pMB]);
    });

    it("the command role writes party_restricted through its named columns only, and the service key holds nothing on it (finding B8)", async () => {
      const grants = await db.query(
        `select has_column_privilege('tenant_guard', 'private.party_restricted', 'legal_name', 'UPDATE') legal_update,
                has_column_privilege('tenant_guard', 'private.party_restricted', 'real_photo_ref', 'UPDATE') photo_update,
                has_column_privilege('tenant_guard', 'private.party_restricted', 'real_photo_ref', 'INSERT') photo_insert,
                has_column_privilege('tenant_guard', 'private.party_restricted', 'party_id', 'UPDATE') key_update,
                has_column_privilege('tenant_guard', 'private.party_restricted', 'party_id', 'INSERT') key_insert,
                has_table_privilege('service_role', 'private.party_restricted', 'SELECT') service_read`,
      );

      expect(grants.rows).toEqual([
        {
          legal_update: true,
          photo_update: true,
          photo_insert: false,
          key_update: false,
          key_insert: true,
          service_read: false,
        },
      ]);
    });

    it("each guard command of this package share-locks its organization before its targets, and the three safety commands check the request's organization first, then lock the caller's assignment and re-check the active organization, the live assignment and the capability under those locks before any validation", async () => {
      const safety = [
        "set_worker_identity",
        "restrict_worker_publication",
        "lift_worker_restriction",
      ];

      const claims = [
        "start_account_claim",
        "issue_account_claim_token",
        "redeem_account_claim",
      ];

      const found = await db.query<{
        name: string;
        args: number;
        body: string;
      }>(
        "select p.proname as name, p.pronargs as args, p.prosrc as body from pg_proc as p join pg_namespace as n on n.oid = p.pronamespace where n.nspname = 'tenant_guard' and p.proname = any($1::text[]) order by 1, 2",
        [[...safety, ...claims]],
      );

      const isEarlierRestrict = (row: { name: string; args: number }) =>
        row.name === "restrict_worker_publication" && row.args === 6;

      const earlier = found.rows.filter(isEarlierRestrict);
      const bodies = found.rows.filter((row) => !isEarlierRestrict(row));

      expect(
        earlier.map((row) => row.body.replaceAll(/\s+/g, " ").trim()),
        "the earlier restrict signature checks the capability and hands every argument to the command read below",
      ).toEqual([
        "BEGIN PERFORM tenant_guard.begin_human_command(p_tenant_id, 'safety.restrict_publication'); RETURN tenant_guard.restrict_worker_publication( p_tenant_id, p_party_id, p_security_level, p_public_alias, p_do_not_publish, p_reason, NULL::BOOLEAN ); END;",
      ]);
      expect(bodies.map((row) => row.name).sort()).toEqual(
        [...safety, ...claims].sort(),
      );

      for (const { name, body } of bodies) {
        const lock = body.indexOf("private.share_lock_tenant(");

        const target = body.search(
          /FOR UPDATE|INSERT INTO|UPDATE public\.|UPDATE private\.|private\.write_worker_identity\(/,
        );

        expect(lock, name).toBeGreaterThan(-1);
        expect(lock, name).toBeLessThan(target);

        if (!safety.includes(name)) {
          continue;
        }

        const scope = body.indexOf(
          "v_request_tenant_id := authz.request_tenant_id()",
        );

        const begin = body.indexOf("tenant_guard.begin_human_command(");
        expect(begin, name).toBeGreaterThanOrEqual(0);
        expect(scope, name).toBeGreaterThan(begin);
        expect(scope, name).toBeLessThan(lock);

        const recheck = body.indexOf(
          "the caller no longer holds the authority this command requires",
        );

        expect(recheck, name).toBeGreaterThan(lock);
        expect(body.slice(lock, recheck), name).toMatch(
          /FROM authz\.memberships AS m[\s\S]*FOR SHARE/,
        );
        expect(body.slice(lock, recheck), name).toContain(
          "'safety.restrict_publication' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))",
        );
        expect(recheck, name).toBeLessThan(
          body.search(/A reason is required|private\.write_worker_identity\(/),
        );
        expect(recheck, name).toBeLessThan(target);
      }
    });
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2678 worker safety under concurrency (findings B6 and B10)",
  () => {
    async function withFixture(
      run: (
        f: { tenant: string; user: string; membership: string; party: string },
        connections: [Client, Client, Client],
      ) => Promise<void>,
    ) {
      const admin = new Client({ connectionString: ADMIN_URL });
      const first = new Client({ connectionString: ADMIN_URL });
      const second = new Client({ connectionString: ADMIN_URL });

      const f = {
        tenant: randomUUID(),
        user: randomUUID(),
        membership: randomUUID(),
        party: randomUUID(),
      };

      await admin.connect();

      try {
        await admin.query(
          "insert into public.tenants (id, name, slug) values ($1::uuid, 'acc2678 safety race', 'acc2678-safety-' || $1::text)",
          [f.tenant],
        );
        await admin.query(
          "insert into public.legal_entities (id, tenant_id, name, country_code, currency, legal_name) values ($1, $1, 'R', 'US', 'usd', 'R')",
          [f.tenant],
        );
        await admin.query(
          "insert into auth.users (id, email, email_confirmed_at) values ($1::uuid, 'acc2678-safety-' || $1::text || '@example.test', now())",
          [f.user],
        );
        await admin.query("delete from authz.memberships where user_id = $1", [
          f.user,
        ]);
        await admin.query(
          "insert into authz.memberships (id, user_id, tenant_id, role, staff_role, is_active, is_tenant_admin) values ($1, $2, $3, 'staff', 'development', true, true)",
          [f.membership, f.user, f.tenant],
        );
        await admin.query(
          "insert into public.parties (id, tenant_id, display_name) values ($1, $2, 'Race worker')",
          [f.party, f.tenant],
        );
        await admin.query(
          "insert into public.missionaries (tenant_id, party_id, legal_entity_id) values ($1, $2, $1)",
          [f.tenant, f.party],
        );
        await first.connect();
        await second.connect();
        await run(f, [first, second, admin]);
      } finally {
        await first.end().catch(() => undefined);
        await second.end().catch(() => undefined);

        for (const sql of [
          "delete from public.audit_logs where tenant_id = $1",
          "delete from private.party_restricted where tenant_id = $1",
          "delete from public.missionaries where tenant_id = $1",
          "delete from public.parties where tenant_id = $1",
          "delete from authz.memberships where tenant_id = $1",
          "delete from public.legal_entities where tenant_id = $1",
        ]) {
          await admin.query(sql, [f.tenant]);
        }

        await admin.query("delete from auth.users where id = $1", [f.user]);
        await admin.query("delete from public.tenants where id = $1", [
          f.tenant,
        ]);
        await admin.end();
      }
    }

    it("an assignment revoked after a safety command's preamble and before its lock is refused (42501) and the command changes nothing", () =>
      withFixture(async (f, [command, revoker, observer]) => {
        const commandPid = await backendPid(command);
        const revokerPid = await backendPid(revoker);
        await revoker.query("begin");
        await revoker.query(
          "update authz.memberships set is_active = false, is_tenant_admin = false where id = $1",
          [f.membership],
        );
        await command.query("begin");

        const sessionId = await fixtureSessionId(
          command,
          "authenticated",
          f.user,
        );

        await command.query(
          `set local role authenticated;
           select set_config('request.jwt.claims', '${JSON.stringify({ session_id: sessionId, sub: f.user, role: "authenticated" })}', true),
                  set_config('request.jwt.claim.sub', '', true),
                  set_config('request.headers', '${JSON.stringify({ "x-asym-tenant": f.tenant, "x-asym-assignment": f.membership })}', true);`,
        );

        const outcome = publicationResult(
          command.query(
            "select public.restrict_worker_publication($1, $2, 'high_risk', 'Cedar', true, 'Urgent threat') as r",
            [f.tenant, f.party],
          ),
        );

        await waitsOn(observer, commandPid, revokerPid);
        await revoker.query("commit");
        await expect(outcome).resolves.toBe(
          "42501 tenant_guard: the caller no longer holds the authority this command requires",
        );
        await command.query("rollback");

        const party = await revoker.query(
          "select security_level, public_alias, do_not_publish from public.parties where id = $1",
          [f.party],
        );

        expect(party.rows).toEqual([
          {
            security_level: "standard",
            public_alias: null,
            do_not_publish: false,
          },
        ]);
      }));

    it("a direct write of a restricted level with an alias and a concurrent direct write of the same legal name serialize on the Party, and the second is refused (23514)", () =>
      withFixture(async (f, [levelWriter, nameWriter, observer]) => {
        const levelPid = await backendPid(levelWriter);
        const namePid = await backendPid(nameWriter);
        await levelWriter.query("begin");
        await levelWriter.query(
          "update public.parties set security_level = 'restricted', security_level_source = 'manual', public_alias = 'Alice' where id = $1",
          [f.party],
        );
        await nameWriter.query("begin");

        const outcome = publicationResult(
          nameWriter.query(
            "insert into private.party_restricted (party_id, tenant_id, legal_name) values ($1, $2, 'Alice')",
            [f.party, f.tenant],
          ),
        );

        await waitsOn(observer, namePid, levelPid);
        await levelWriter.query("commit");
        await expect(outcome).resolves.toBe(`23514 ${ALIAS_DIFFERS}`);
        await nameWriter.query("rollback");

        const state = await levelWriter.query(
          `select (select count(*) from private.party_restricted where party_id = $1) restricted,
                  (select public_alias from public.parties where id = $1) alias`,
          [f.party],
        );

        expect(state.rows).toEqual([{ restricted: "0", alias: "Alice" }]);
      }));
  },
);
