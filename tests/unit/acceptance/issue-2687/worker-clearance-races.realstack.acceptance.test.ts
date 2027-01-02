import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  clearanceCalls,
  clearanceIds,
  grantId,
  grantRow,
  seedClearance,
} from "./harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  backendPid,
  waitsOn,
  waitsOrSettles,
} from "../issue-2678/harness";
import { copyOfDatabase } from "../shared/database-copy";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2687 WP14: access under simultaneous commands (committed, on a copy of the database)",
  () => {
    const id = clearanceIds();
    let drop = async () => {};
    let first: Client;
    let second: Client;
    let observer: Client;
    let waiter: number;

    beforeAll(async () => {
      const copy = await copyOfDatabase();
      ({ drop } = copy);
      first = new Client({ connectionString: copy.url });
      second = new Client({ connectionString: copy.url });
      observer = new Client({ connectionString: copy.url });
      await Promise.all([first, second, observer].map((db) => db.connect()));
      await first.query("begin");
      await seedClearance(first, id);
      const calls = clearanceCalls(first, id);
      await calls.must(calls.people.admin, calls.setRole("staff:hr", true));
      await first.query("commit");
      waiter = await backendPid(second);
    }, 120_000);

    afterAll(async () => {
      await Promise.all([first, second, observer].map((db) => db.end()));
      await drop();
    });

    const asked = async (party: string) => {
      const calls = clearanceCalls(first, id);
      await first.query("begin");

      const grant = grantId(
        await calls.must(calls.people.finance, calls.request(party)),
      );

      await first.query("commit");

      return grant;
    };

    const whileFirstHolds = async <Held, T>(
      hold: () => Promise<Held>,
      then: () => Promise<T>,
    ) => {
      await first.query("begin");
      await hold();
      await second.query("begin");
      const waiting = then();
      await waitsOn(observer, waiter, await backendPid(first));
      await first.query("commit");
      const result = await waiting;
      await second.query("commit");

      return result;
    };

    it("holds the emergency grant from the access check on, so that ending and reviewing it wait for the read", async () => {
      const one = clearanceCalls(first, id);
      const two = clearanceCalls(second, id);
      const reader = await backendPid(first);
      await first.query("begin");

      const grant = grantId(
        await one.must(one.people.finance, one.emergency(id.pK)),
      );

      await first.query("commit");
      await first.query("begin");

      const stopBetweenAccessCheckAndReadRecord =
        "lock table private.party_restricted in access exclusive mode";

      await observer.query("begin");
      await observer.query(stopBetweenAccessCheckAndReadRecord);
      const opening = one.reveal(one.people.finance, id.pK);

      const whileReading = async () => {
        try {
          await waitsOn(observer, reader, await backendPid(observer));
          await second.query("begin");
          await second.query("set local lock_timeout = '250ms'");
          const result = await two.ask(two.people.hr, two.end(grant));
          await second.query("rollback");

          return result;
        } finally {
          await observer.query("commit");
        }
      };

      const early = await whileReading();
      const opened = await opening;
      await first.query("commit");
      await second.query("begin");
      await two.must(two.people.hr, two.end(grant));
      await two.must(two.people.hr, two.review(grant));
      await second.query("commit");

      expect(early.code).toBe("55P03");
      expect(opened.code).toBeNull();

      const reads = await observer.query(
        `select a.read_at < g.ended_at and a.read_at < g.reviewed_at as before_both
           from private.sensitive_read_audit a
           join authz.identity_access_grants g on g.id = a.grant_id
          where a.grant_id = $1`,
        [grant],
      );

      expect(reads.rows).toEqual([{ before_both: true }]);
    });

    it("refuses a reveal whose emergency grant ran out while it waited", async () => {
      const one = clearanceCalls(first, id);
      const two = clearanceCalls(second, id);
      await first.query("begin");

      const grant = grantId(
        await one.must(one.people.finance, one.emergency(id.pV)),
      );

      await first.query("commit");

      const late = await whileFirstHolds(
        () =>
          first.query(
            `update authz.identity_access_grants
                set requested_at = requested_at - interval '2 days', decided_at = decided_at - interval '2 days',
                    granted_at = granted_at - interval '2 days', expires_at = expires_at - interval '2 days'
              where id = $1`,
            [grant],
          ),
        () => two.reveal(two.people.finance, id.pV),
      );

      expect(late.code).toBe("42501");

      const reads = await observer.query(
        "select 1 from private.sensitive_read_audit where grant_id=$1",
        [grant],
      );

      expect(reads.rowCount).toBe(0);
    });

    it("refuses a reveal whose emergency grant runs out between the access check and the identity read", async () => {
      const one = clearanceCalls(first, id);
      const two = clearanceCalls(second, id);
      const holder = await backendPid(observer);
      await first.query("begin");

      const grant = grantId(
        await one.must(one.people.finance, one.emergency(id.pV)),
      );

      await first.query("commit");

      const attempt = async (seconds: number) => {
        await observer.query("begin");

        try {
          await observer.query(
            "lock table private.party_restricted in access exclusive mode",
          );
          await second.query("begin");
          await first.query("begin");
          await first.query(
            `update authz.identity_access_grants
                set requested_at = requested_at - delta.shift,
                    decided_at = decided_at - delta.shift,
                    granted_at = granted_at - delta.shift,
                    expires_at = expires_at - delta.shift
               from (
                 select expires_at - (pg_catalog.clock_timestamp() + pg_catalog.make_interval(secs => $2)) as shift
                   from authz.identity_access_grants
                  where id = $1
               ) as delta
              where id = $1`,
            [grant, seconds],
          );
          await first.query("commit");

          const opening = two.reveal(two.people.finance, id.pV);
          let outcome: "waiting" | "settled" = "settled";

          try {
            outcome = await waitsOrSettles(observer, opening, waiter, holder);

            if (outcome === "waiting") {
              await observer.query(
                `select pg_catalog.pg_sleep_until(expires_at + interval '50 milliseconds')
                   from authz.identity_access_grants where id = $1`,
                [grant],
              );
            }
          } finally {
            await observer.query("commit");
          }

          const late = await opening;
          await second.query("commit");

          return { outcome, late };
        } catch (error) {
          await first.query("rollback").catch(() => undefined);
          await observer.query("rollback").catch(() => undefined);
          await second.query("rollback").catch(() => undefined);
          throw error;
        }
      };

      let result: Awaited<ReturnType<typeof attempt>> | null = null;

      for (const seconds of [3, 6, 12]) {
        const tried = await attempt(seconds);

        if (tried.outcome === "waiting") {
          result = tried;
          break;
        }
      }

      expect(result?.outcome).toBe("waiting");
      expect(result?.late.code).toBe("42501");

      const reads = await observer.query(
        "select 1 from private.sensitive_read_audit where grant_id=$1",
        [grant],
      );

      expect(reads.rowCount).toBe(0);
    });

    it("refuses a reveal that waited for the emergency grant to end and be reviewed", async () => {
      const one = clearanceCalls(first, id);
      const two = clearanceCalls(second, id);
      await first.query("begin");

      const grant = grantId(
        await one.must(one.people.finance, one.emergency(id.pV)),
      );

      await first.query("commit");

      const late = await whileFirstHolds(
        async () => {
          await one.must(one.people.hr, one.end(grant));
          await one.must(one.people.hr, one.review(grant));
        },
        () => two.reveal(two.people.finance, id.pV),
      );

      expect(late.code).toBe("42501");

      const reads = await observer.query(
        "select 1 from private.sensitive_read_audit where grant_id=$1",
        [grant],
      );

      expect(reads.rowCount).toBe(0);
    });

    const switchHr = async (holds: boolean) => {
      const calls = clearanceCalls(first, id);
      await first.query("begin");
      await calls.must(calls.people.admin, calls.setRole("staff:hr", holds));
      await first.query("commit");
    };

    it("finishes a reveal by clearance before the role can lose clearance", async () => {
      const one = clearanceCalls(first, id);
      const two = clearanceCalls(second, id);
      const reader = await backendPid(first);
      await first.query("begin");
      await observer.query("begin");
      await observer.query(
        "lock table private.party_restricted in access exclusive mode",
      );
      const opening = one.reveal(one.people.hr, id.pK);

      const takeClearance = async () => {
        await second.query("begin");
        await two.must(two.people.admin, two.setRole("staff:hr", false));
        await second.query("commit");
      };

      const whileReading = async () => {
        try {
          await waitsOn(observer, reader, await backendPid(observer));
          const taking = takeClearance();

          return {
            taking,
            switched: await waitsOrSettles(observer, taking, waiter, reader),
          };
        } finally {
          await observer.query("commit");
        }
      };

      const { taking, switched } = await whileReading();
      const opened = await opening;
      await first.query("commit");
      await taking;

      const reads = await observer.query(
        `select a.access_basis, a.read_at < r.changed_at as before_switch
           from private.sensitive_read_audit a
           join authz.security_clearance_roles r
             on r.tenant_id = a.tenant_id and r.role_key = 'staff:hr'
          where a.membership_id = $1`,
        [id.mH],
      );

      await switchHr(true);

      expect(opened.code).toBeNull();
      expect(switched).toBe("waiting");
      expect(reads.rows).toEqual([
        { access_basis: "clearance", before_switch: true },
      ]);
    });

    it("refuses a reveal by clearance that waited while the role lost clearance", async () => {
      const one = clearanceCalls(first, id);
      const two = clearanceCalls(second, id);

      const readsOfVale = async () =>
        (
          await observer.query(
            "select 1 from private.sensitive_read_audit where membership_id = $1 and record_ref = $2",
            [id.mH, id.pV],
          )
        ).rowCount;

      await first.query("begin");
      await one.must(one.people.admin, one.setRole("staff:hr", false));
      await second.query("begin");
      const revealing = two.reveal(two.people.hr, id.pV);

      const revealed = await waitsOrSettles(
        observer,
        revealing,
        waiter,
        await backendPid(first),
      );

      await first.query("commit");
      const late = await revealing;
      await second.query("commit");
      const readsWithout = await readsOfVale();

      await switchHr(true);
      await second.query("begin");
      const again = await two.reveal(two.people.hr, id.pV);
      await second.query("commit");

      expect(revealed).toBe("waiting");
      expect(late.code).toBe("42501");
      expect(readsWithout).toBe(0);
      expect(again.code).toBeNull();
      await expect(readsOfVale()).resolves.toBe(1);
    });

    it("one of two simultaneous decisions wins and the other is told the request is no longer open", async () => {
      const grant = await asked(id.pK);
      const one = clearanceCalls(first, id);
      const two = clearanceCalls(second, id);

      const late = await whileFirstHolds(
        () => one.must(one.people.admin, one.decide(grant, false)),
        () => two.ask(two.people.hr, two.decide(grant, true)),
      );

      expect(late).toMatchObject({
        code: "55000",
        message: "This request is no longer open",
      });
      await expect(grantRow(observer, grant)).resolves.toMatchObject({
        state: "denied",
        decided_by: id.US,
      });
    });

    it("a withdrawal that wins leaves nothing for the decision to allow", async () => {
      const grant = await asked(id.pV);
      const one = clearanceCalls(first, id);
      const two = clearanceCalls(second, id);

      const late = await whileFirstHolds(
        () => one.must(one.people.finance, one.end(grant)),
        () => two.ask(two.people.hr, two.decide(grant, true)),
      );

      expect(late.code).toBe("55000");
      await expect(grantRow(observer, grant)).resolves.toMatchObject({
        state: "revoked",
        granted_at: null,
      });
    });

    it.each(["approve", "review", "revoke"] as const)(
      "refuses to %s after the role lost clearance while waiting on the grant",
      async (action) => {
        const one = clearanceCalls(first, id);
        const two = clearanceCalls(second, id);
        await first.query("begin");
        await one.must(one.people.admin, one.setRole("staff:hr", true));

        const grant = grantId(
          await one.must(
            one.people.finance,
            action === "review" ? one.emergency(id.pV) : one.request(id.pV),
          ),
        );

        if (action === "review") {
          await one.must(one.people.finance, one.end(grant));
        }

        await first.query("commit");

        const call = {
          approve: two.decide(grant, true),
          review: two.review(grant),
          revoke: two.end(grant),
        }[action];

        const result = await whileFirstHolds(
          async () => {
            await first.query(
              "select id from authz.identity_access_grants where id=$1 for update",
              [grant],
            );
            await one.must(one.people.admin, one.setRole("staff:hr", false));
          },
          () => two.ask(two.people.hr, call),
        );

        const observed = await grantRow(observer, grant);
        await first.query("begin");
        await one.must(one.people.admin, one.setRole("staff:hr", true));
        await one.must(one.people.finance, one.end(grant));
        await first.query("commit");
        expect(result.code).toBe("42501");
        expect(observed).toMatchObject({
          state: action === "review" ? "revoked" : "requested",
          reviewed_at: null,
        });
      },
    );

    it("a membership that ends after the decision takes the access with it, and a decision after it allows nothing", async () => {
      const grant = await asked(id.pK);
      const one = clearanceCalls(first, id);
      const two = clearanceCalls(second, id);

      await whileFirstHolds(
        () => one.must(one.people.admin, one.decide(grant, true)),
        () =>
          second.query(
            "update authz.memberships set is_active = false where id = $1",
            [id.mF],
          ),
      );

      await expect(grantRow(observer, grant)).resolves.toMatchObject({
        state: "revoked",
        end_cause: "membership_ended",
      });

      await observer.query(
        "update authz.memberships set is_active = true where id = $1",
        [id.mF],
      );
      const again = await asked(id.pK);

      const late = await whileFirstHolds(
        () =>
          first.query(
            "update authz.memberships set is_active = false where id = $1",
            [id.mF],
          ),
        () => two.ask(two.people.hr, two.decide(again, true)),
      );

      expect(late.code).toBe("55000");
      await expect(grantRow(observer, again)).resolves.toMatchObject({
        state: "revoked",
        granted_at: null,
      });
    });
  },
  60_000,
);
