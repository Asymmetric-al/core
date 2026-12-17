import { randomUUID } from "node:crypto";

import {
  assert,
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  test,
} from "vitest";

import { isRecord } from "../../../../packages/api/src/shared/json-coerce";

import { codeOf, createDomainWorld } from "./domain-world";
import type { Org } from "./domain-world";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2675/harness";

import type pg from "pg";
import {
  readColumn,
  readRequiredRow,
  readText,
} from "../../../fixtures/pg-results";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "staff sessions keep their limits around domain commands (AL-2671 N5 part 2 PR 1b, test 10)",
  () => {
    const w = createDomainWorld(ADMIN_URL ?? "");
    const { s1, observer } = w;
    const people: string[] = [];

    beforeAll(() => w.connect());
    beforeEach(() => w.reset());

    afterAll(async () => {
      await observer.query(
        "delete from authz.memberships where user_id = any($1::uuid[])",
        [people],
      );
      await observer.query(
        "delete from auth.sessions where user_id = any($1::uuid[])",
        [people],
      );
      await observer.query(
        "delete from auth.users where id = any($1::uuid[])",
        [people],
      );
      await w.close();
    });

    async function sessionOf(client: pg.Client): Promise<string> {
      const res = await client.query<{ sid: string }>(
        "select current_setting('request.jwt.claims')::jsonb->>'session_id' as sid",
      );

      return readRequiredRow(res.rows[0]).sid;
    }

    async function asOwner<T>(client: pg.Client, work: () => Promise<T>) {
      const role = readRequiredRow(
        (await client.query<{ role: string }>("select current_user as role"))
          .rows[0],
      ).role;

      await client.query("reset role");

      try {
        return await work();
      } finally {
        await client.query(`set local role ${role}`);
      }
    }

    async function staffState(client: pg.Client, touch: boolean) {
      const res = await client.query<{ state: string }>(
        "select public.check_staff_session(null, $1)->>'state' as state",
        [touch],
      );

      return readRequiredRow(res.rows[0]).state;
    }

    async function inStaffTx<T>(
      org: Org,
      work: (sid: string) => Promise<T>,
    ): Promise<T> {
      await s1.query("begin");

      try {
        await w.asStaff(s1, org);

        return await work(await sessionOf(s1));
      } finally {
        await s1.query("rollback").catch(() => {});
      }
    }

    async function person(org: Org, role: "donor" | "missionary") {
      const user = randomUUID();
      const membership = randomUUID();
      const session = randomUUID();
      people.push(user);
      await observer.query("insert into auth.users(id) values ($1)", [user]);
      await observer.query(
        "insert into authz.memberships(id,user_id,tenant_id,role,is_active) values ($1,$2,$3,$4,true)",
        [membership, user, org.tenantId, role],
      );
      await observer.query(
        "insert into auth.sessions(id,user_id,created_at) values ($1,$2,clock_timestamp() - interval '13 hours')",
        [session, user],
      );

      return { user, membership, session };
    }

    it("an expired staff session of a person who is also a donor elsewhere reads as expired, never unrestricted, and refuses the donor command", async () => {
      const org = await w.seedOrganization("dual");
      const other = await w.seedOrganization("dual-donor");
      await observer.query(
        "insert into authz.memberships(user_id,tenant_id,role,is_active) values ($1,$2,'donor',true)",
        [org.userId, other.tenantId],
      );
      await inStaffTx(org, async (sid) => {
        await asOwner(s1, () =>
          s1.query(
            "update private.staff_sessions set last_seen_at = clock_timestamp() - interval '61 minutes' where session_id=$1",
            [sid],
          ),
        );
        await expect(staffState(s1, true)).resolves.toBe("expired");
        await s1.query("select set_config('request.headers',$1,true)", [
          JSON.stringify({ "x-asym-tenant": other.tenantId }),
        ]);
        await expect(
          codeOf(
            s1.query("select public.resolve_command_assignment($1)", [
              other.tenantId,
            ]),
          ),
        ).resolves.toBe("42501");
      });
    });

    it("a poll at 61 idle minutes refuses and ends the session, while an ordinary request at 59 minutes renews idle time and a poll at 59 does not", async () => {
      const org = await w.seedOrganization("idle");
      await inStaffTx(org, async (sid) => {
        const age = (minutes: number) =>
          asOwner(s1, () =>
            s1.query(
              "update private.staff_sessions set last_seen_at = clock_timestamp() - make_interval(mins => $2) where session_id=$1",
              [sid, minutes],
            ),
          );

        const lastSeen = () =>
          asOwner(s1, async () => {
            const res = await s1.query<{ minutes: string }>(
              "select extract(epoch from clock_timestamp() - last_seen_at)/60 as minutes from private.staff_sessions where session_id=$1",
              [sid],
            );

            return Number(readRequiredRow(res.rows[0]).minutes);
          });

        await age(59);
        await expect(staffState(s1, false)).resolves.toBe("active");
        await expect(lastSeen()).resolves.toBeGreaterThan(58.9);
        await expect(staffState(s1, true)).resolves.toBe("active");
        await expect(lastSeen()).resolves.toBeLessThan(1);
        await age(61);
        await expect(staffState(s1, false)).resolves.toBe("expired");

        const ended = await asOwner(s1, () =>
          s1.query<{ ended: boolean }>(
            "select ended_at is not null as ended from private.staff_sessions where session_id=$1",
            [sid],
          ),
        );

        expect(readRequiredRow(ended.rows[0]).ended).toBe(true);
        await expect(staffState(s1, true)).resolves.toBe("expired");
      });
    });

    it("a session kept busy every 30 seconds still ends at 12 hours, for polls and ordinary requests alike", async () => {
      const org = await w.seedOrganization("absolute");
      await inStaffTx(org, async (sid) => {
        await asOwner(s1, async () => {
          await s1.query(
            "update auth.sessions set created_at = clock_timestamp() - interval '12 hours' where id=$1",
            [sid],
          );
          await s1.query(
            "update private.staff_sessions set last_seen_at = clock_timestamp() - interval '30 seconds' where session_id=$1",
            [sid],
          );
        });
        await expect(staffState(s1, false)).resolves.toBe("expired");
        await expect(staffState(s1, true)).resolves.toBe("expired");
      });
    });

    it.each([
      ["a proof older than 10 minutes", "stale"],
      ["a proof for another organization only", "elsewhere"],
      ["a proof for another session of the same person only", "other-session"],
    ] as const)(
      "Add, Check, Cancel and Activate each refuse with 42501 on %s, and pass with a fresh proof",
      async (_label, kind) => {
        const org = await w.seedReady("proof");
        const other = await w.seedOrganization("proof-other");

        const attempt = readText(
          readColumn(
            await w.inTx(
              s1,
              (c) => w.asStaff(c, org),
              "select public.start_domain_verification($1,$2,$3,array['website']::text[],'production') as result",
              [org.tenantId, `www.${org.host}`, org.siteId],
            ),
            "result",
            "attempt",
            "id",
          ),
        );

        const commands: [string, unknown[]][] = [
          [
            "select public.start_domain_verification($1,$2,$3,array['website']::text[],'production')",
            [org.tenantId, `shop.${org.host}`, org.siteId],
          ],
          [
            "select public.touch_domain_verification_check($1,$2)",
            [org.tenantId, attempt],
          ],
          [
            "select public.cancel_domain_verification($1,$2)",
            [org.tenantId, attempt],
          ],
          ["select public.activate_domain($1,$2)", [org.tenantId, org.host]],
        ];

        for (const [sql, params] of commands) {
          await inStaffTx(org, async (sid) => {
            await asOwner(s1, async () => {
              if (kind === "stale") {
                await s1.query(
                  "update private.staff_session_proofs set proved_at = clock_timestamp() - interval '10 minutes 1 second' where session_id=$1",
                  [sid],
                );
              } else if (kind === "elsewhere") {
                await s1.query(
                  "update private.staff_session_proofs set tenant_id=$2 where session_id=$1",
                  [sid, other.tenantId],
                );
              } else {
                const second = randomUUID();
                await s1.query(
                  "insert into auth.sessions(id,user_id,created_at) values ($1,$2,clock_timestamp())",
                  [second, org.userId],
                );
                await s1.query(
                  "insert into private.staff_sessions(session_id,last_seen_at) values ($1,clock_timestamp())",
                  [second],
                );
                await s1.query(
                  "select set_config('request.jwt.claims', jsonb_set(current_setting('request.jwt.claims')::jsonb,'{session_id}',to_jsonb($1::text))::text, true)",
                  [second],
                );
              }
            });
            await s1.query("savepoint refused");

            let refused: unknown;

            try {
              await s1.query(sql, params);
            } catch (error) {
              refused = error;
            }

            await s1.query("rollback to savepoint refused");
            assert(isRecord(refused));
            expect(refused.code, sql).toBe("42501");
            expect(refused.hint, sql).toBe("FRESH_PROOF_REQUIRED");
          });
          await inStaffTx(org, async () => {
            await expect(
              codeOf(s1.query(sql, params)),
              sql,
            ).resolves.toBeNull();
          });
        }
      },
    );

    it.each(["donor", "missionary"] as const)(
      "a %s-only person 13 hours into a session keeps their commands and reads, because the staff limits hold only for staff or a ledgered session",
      async (role) => {
        const org = await w.seedOrganization(`only-${role}`);
        const who = await person(org, role);
        await s1.query("begin");

        try {
          await s1.query("set local role authenticated");
          await s1.query(
            "select set_config('request.jwt.claims',$1,true), set_config('request.headers',$2,true)",
            [
              JSON.stringify({
                sub: who.user,
                session_id: who.session,
                role: "authenticated",
              }),
              JSON.stringify({
                "x-asym-tenant": org.tenantId,
                "x-asym-assignment": who.membership,
              }),
            ],
          );
          await expect(staffState(s1, true)).resolves.toBe("unrestricted");

          const command = await s1.query<{ result: { role: string } }>(
            "select public.resolve_command_assignment($1) as result",
            [org.tenantId],
          );

          expect(readRequiredRow(command.rows[0]).result.role).toBe(role);

          const reads = await s1.query<{ admitted: boolean }>(
            "select $1::uuid in (select authz.caller_tenant_ids()) as admitted",
            [org.tenantId],
          );

          expect(readRequiredRow(reads.rows[0]).admitted).toBe(true);
        } finally {
          await s1.query("rollback").catch(() => {});
        }
      },
    );
  },
);
