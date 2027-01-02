import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import {
  grantsOf,
  setScope,
} from "../issue-3581/assignment-legal-entities-harness";
import { committed } from "../issue-1144/support-sources-harness";
import {
  leftovers,
  removeTenantsAndLogins,
} from "../issue-2681/money-proofs-lane-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  staff,
  blockedBy,
  pidOf,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  balances,
  closedRows,
  cyclesFor,
  give,
  itemRows,
  seamsOf,
  startedOrg,
  uncovered,
} from "./support-cycle-harness";
import type { Account, CycleOrg } from "./support-cycle-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "requires the migrate job's database",
  () => {
    expect(ADMIN_URL).not.toBe("");
  },
);

interface Sessions {
  readonly org: CycleOrg;
  readonly ana: Account;
  readonly s1: Client;
  readonly s2: Client;
}

describe.skipIf(!ADMIN_URL)(
  "AL-1148 closes while other people are at work",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    const from = "2026-01-01";

    const together = async (run: (sessions: Sessions) => Promise<void>) => {
      const s1 = new Client({ connectionString: ADMIN_URL });
      const s2 = new Client({ connectionString: ADMIN_URL });
      await Promise.all([s1.connect(), s2.connect()]);
      const seams = await seamsOf(db);

      const { org, ana } = await committed(db, async () => {
        const started = await startedOrg(db, from);
        await give(db, started.org, started.ana.fund, 5000, "2026-01-05");

        return started;
      });

      const gone = { tenants: [org.tenant], users: [org.finance.user] };

      try {
        await run({ org, ana, s1, s2 });
      } finally {
        await Promise.all([s1.end(), s2.end()]);

        for (const body of seams) {
          await db.query(body);
        }

        await removeTenantsAndLogins(db, gone);
      }

      await expect(leftovers(db, gone)).resolves.toEqual({});
    };

    async function readChecks(session: Client, org: CycleOrg) {
      const read = await asCaller(
        session,
        org.finance,
        "SELECT public.read_field_account_integrity($1,'open',NULL) AS r",
        [org.tenant],
      );

      expect(read).toMatchObject({
        ok: true,
        rows: [{ r: { outcome: "found" } }],
      });
    }

    const reviewIn = (session: Client, org: CycleOrg) =>
      committed(session, () => cyclesFor(session, org).review());

    const closeIn = (session: Client, org: CycleOrg) =>
      committed(session, async () => {
        await cyclesFor(session, org).closeNext();
        await role(session, "authenticated");
      });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it.each(["grant", "membership"])(
      "withdraws the %s during review but serializes it with close",
      (right) =>
        together(async ({ org, s1, s2 }) => {
          for (const action of ["close", "review", "integrity"]) {
            await s1.query("BEGIN");
            await s2.query("BEGIN");

            try {
              const admin = await staff(s2, org, "admin");
              const cycles = cyclesFor(s1, org);

              const closing = action === "close";

              if (action === "integrity") {
                await readChecks(s1, org);
              } else {
                await (closing ? cycles.closeNext() : cycles.review());
              }

              await s2.query("SET LOCAL lock_timeout='500ms'");
              const membership = org.finance.assignment;

              await expect(grantsOf(s2, membership)).resolves.toMatchObject([
                {
                  live: true,
                  scope: "legal_entity",
                  legal_entity_id: org.entity,
                },
              ]);

              const result =
                right === "grant"
                  ? await setScope(s2, admin, {
                      membership,
                      entity: org.entity,
                      granted: false,
                    })
                  : await asCaller(
                      s2,
                      admin,
                      "SELECT public.revoke_membership($1,$2,'Staff member left')",
                      [org.tenant, membership],
                    );

              expect(result).toMatchObject(
                closing ? { ok: false, code: "55P03" } : { ok: true },
              );

              if (!closing && right === "grant") {
                const grants = await grantsOf(s2, membership);

                if (grants.some((grant) => grant.live === true)) {
                  throw new Error("The entity grant is still active");
                }
              }
            } finally {
              await s1.query("ROLLBACK");
              await s2.query("ROLLBACK");
            }
          }
        }),
    );

    it("closes beside a gift that is still being posted, and covers it once in the next cycle", () =>
      together(async ({ org, ana, s1, s2 }) => {
        await s1.query("BEGIN");
        await give(s1, org, ana.fund, 700, "2026-01-06");
        await s1.query("SET CONSTRAINTS ALL IMMEDIATE");

        const { result, reviewed } = await committed(s2, async () => {
          const cycles = cyclesFor(s2, org);
          const seen = await cycles.review();

          return { reviewed: seen, result: await cycles.close(seen) };
        });

        expect(reviewed.review).toMatchObject({
          items: 1,
          accountSide: { closing: "5000" },
        });
        expect(result).toMatchObject({ outcome: "applied", number: 1 });
        await expect(uncovered(db, org.tenant)).resolves.toEqual([]);
        await s1.query("COMMIT");
        await expect(balances(db, org.tenant)).resolves.toMatchObject({
          [ana.account]: "5700",
        });
        await expect(uncovered(db, org.tenant)).resolves.toEqual([
          { day: "2026-01-06", position: null },
        ]);
        await expect(reviewIn(s2, org)).resolves.toMatchObject({
          state: "ready_for_close",
          review: {
            number: 2,
            items: 1,
            lateItems: 1,
            accountSide: { opening: "5000", closing: "5700" },
          },
        });
        await closeIn(s2, org);
        await expect(uncovered(db, org.tenant)).resolves.toEqual([]);
        await expect(itemRows(db, org.tenant)).resolves.toEqual([
          {
            number: 1,
            position: 1,
            timing: "in_cycle",
            kind: "gift",
            day: "2026-01-05",
          },
          {
            number: 2,
            position: 2,
            timing: "late",
            kind: "gift",
            day: "2026-01-06",
          },
        ]);
      }));

    it("does not close on a review that a gift has overtaken", () =>
      together(async ({ org, ana, s1, s2 }) => {
        const seen = await reviewIn(s2, org);
        await committed(s1, () => give(s1, org, ana.fund, 700, "2026-01-06"));
        await expect(
          committed(s2, () => cyclesFor(s2, org).close(seen)),
        ).resolves.toEqual({ outcome: "stale" });
        await expect(closedRows(db, org.tenant)).resolves.toEqual([]);
        await closeIn(s2, org);
        await expect(closedRows(db, org.tenant)).resolves.toMatchObject([
          { number: 1, captured_cursor: 2, account_closing: "5700" },
        ]);
        await expect(uncovered(db, org.tenant)).resolves.toEqual([]);
      }));

    it("lets a gift in while a close is running", () =>
      together(async ({ org, ana, s1, s2 }) => {
        const seen = await reviewIn(s1, org);
        await s1.query("BEGIN");
        await expect(cyclesFor(s1, org).close(seen)).resolves.toMatchObject({
          outcome: "applied",
        });
        await s2.query("SET lock_timeout = '2s'");
        await committed(s2, () => give(s2, org, ana.fund, 700, "2026-01-31"));
        await expect(balances(db, org.tenant)).resolves.toMatchObject({
          [ana.account]: "5700",
        });
        await s1.query("COMMIT");
        await expect(closedRows(db, org.tenant)).resolves.toMatchObject([
          { number: 1, account_closing: "5000" },
        ]);
        await closeIn(s2, org);
        await expect(uncovered(db, org.tenant)).resolves.toEqual([]);
        await expect(closedRows(db, org.tenant)).resolves.toMatchObject([
          { number: 1, account_closing: "5000" },
          { number: 2, account_opening: "5000", account_closing: "5700" },
        ]);
      }));

    it.each([
      ["the same command", true, "COMMIT", "exact_replay"],
      ["another command", false, "COMMIT", "already_closed"],
      ["the first one undone", false, "ROLLBACK", "applied"],
    ] as const)(
      "gives one close to two people who close at once, with %s",
      (_, same, end, outcome) =>
        together(async ({ org, s1, s2 }) => {
          const seen = await reviewIn(s1, org);
          const command = randomUUID();
          await s1.query("BEGIN");
          await expect(
            cyclesFor(s1, org).close(seen, command),
          ).resolves.toMatchObject({ outcome: "applied" });

          const pid = await pidOf(s2);

          const second = committed(s2, () =>
            cyclesFor(s2, org).close(seen, same ? command : randomUUID()),
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);
          await s1.query(end);
          await expect(second).resolves.toEqual({
            outcome,
            number: 1,
            through: "2026-01-31",
          });
          await expect(closedRows(db, org.tenant)).resolves.toHaveLength(1);
          await expect(uncovered(db, org.tenant)).resolves.toEqual([]);
        }),
    );
  },
);
