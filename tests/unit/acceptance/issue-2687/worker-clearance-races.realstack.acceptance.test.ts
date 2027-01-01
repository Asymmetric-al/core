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
