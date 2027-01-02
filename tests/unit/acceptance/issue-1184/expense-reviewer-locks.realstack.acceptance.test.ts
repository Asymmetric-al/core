import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { callFieldAccounts } from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import { linkLogin } from "../issue-1133/people-harness";
import { withTwoSessions } from "../issue-1133/support-assignment-harness";
import {
  approvedExpense,
  handedOver,
  packages,
  paying,
  prepared,
  recorded,
  reimbursements,
} from "../issue-1212/claim-payment-harness";
import { removeTenantsAndLogins } from "../issue-2681/money-proofs-lane-harness";
import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  blockedBy,
  inTx,
  launch,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  ZONE,
  claimOrg,
  claimRows,
  claimantFor,
  committed,
  expense,
  send,
  sentArguments,
  sentExpenses,
  written,
} from "./expense-claim-harness";
import {
  committedExpenseOrg,
  dayIn,
  plantVersion,
  reviewerFor,
  save,
  saveArguments,
  setupOf,
  storedVersions,
  turningOn,
} from "./expense-program-harness";

type Quiet = Parameters<typeof committedExpenseOrg>[1];

const TRIES = 40;

async function above(
  lower: FieldAccountCaller,
  create: () => Promise<FieldAccountCaller>,
) {
  for (let tries = 0; tries < TRIES; tries += 1) {
    const who = await create();

    if (who.assignment > lower.assignment) {
      return who;
    }
  }

  throw new Error("No membership with a higher ID");
}

async function lowReviewerOrg(db: Client, quiet: Quiet, users: string[]) {
  const program = await committedExpenseOrg(db, quiet, users);

  return await committed(db, async () => {
    const candidates = [program.reviewer];

    for (let more = 0; more < 4; more += 1) {
      candidates.push(await reviewerFor(db, program));
    }

    const [reviewer, second] = candidates.toSorted((a, b) =>
      a.assignment < b.assignment ? -1 : 1,
    );

    if (!reviewer || !second) {
      throw new Error("Two reviewers are needed");
    }

    await role(db, null);

    const { rows } = await db.query(
      "SELECT id FROM private.field_support_assignments WHERE tenant_id = $1",
      [program.tenant],
    );

    const org = { ...program, reviewer, x: readText(readRow(rows[0]).id) };
    const today = await dayIn(db, ZONE);

    users.push(...candidates.map(({ user }) => user));

    return { ...org, second, today };
  });
}

async function readyToSend(db: Client, quiet: Quiet, users: string[]) {
  const org = await lowReviewerOrg(db, quiet, users);

  return await committed(db, async () => {
    await save(db, org.finance, turningOn(org, org.today));

    const claimant = await above(org.reviewer, async () => {
      const who = await claimantFor(db, org);
      users.push(who.user);

      return who;
    });

    return {
      ...org,
      claimant,
      claimId: await written(db, claimant, expense(org)),
    };
  });
}

const holdMembership = async (session: Client, who: FieldAccountCaller) => {
  await role(session, null);
  await session.query(
    "SELECT 1 FROM authz.memberships WHERE id = $1 FOR UPDATE",
    [who.assignment],
  );
};

const endAccess = async (session: Client, who: FieldAccountCaller) =>
  await launch(
    session,
    "UPDATE authz.memberships SET is_active = false WHERE id = $1 RETURNING id",
    [who.assignment],
  );

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1184: an expense beside other work on the same memberships, on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    const other = new Client({ connectionString: ADMIN_URL });

    beforeAll(async () => {
      await Promise.all([db.connect(), other.connect()]);
    });

    afterAll(async () => {
      await Promise.all([db.end(), other.end()]);
    });

    it("never cancels the end of the sender's access when the reviewer's membership is locked first", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
        const org = await readyToSend(db, quiet, users);
        await holdMembership(s1, org.reviewer);

        const sending = callFieldAccounts(
          s2,
          org.claimant,
          "submit_expense_claim",
          sentArguments(org.tenant, org.claimId, 1),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await expect(endAccess(s1, org.claimant)).resolves.toMatchObject({
          ok: true,
          rows: [{ id: org.claimant.assignment }],
        });
        await expect(launch(s1, "COMMIT")).resolves.toMatchObject({ ok: true });
        await expect(sending).resolves.toMatchObject({
          error: { code: "42501" },
        });
        await s2.query("ROLLBACK");
        await expect(claimRows(db, org.tenant)).resolves.toEqual([
          1, 1, 1, 0, 0,
        ]);
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it("never cancels the end of a person's access while they save the expense setup", async () => {
      const users: string[] = [];
      await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
        const org = await lowReviewerOrg(db, quiet, users);
        await holdMembership(s1, org.reviewer);

        const saving = callFieldAccounts(
          s2,
          org.second,
          "save_expense_program",
          saveArguments(org, org.today),
        );

        await expect(blockedBy(db, pid)).resolves.toBe(true);
        await expect(endAccess(s1, org.second)).resolves.toMatchObject({
          ok: true,
          rows: [{ id: org.second.assignment }],
        });
        await expect(launch(s1, "COMMIT")).resolves.toMatchObject({ ok: true });
        await expect(saving).resolves.toMatchObject({
          error: { code: "42501" },
        });
        await s2.query("ROLLBACK");
        await expect(storedVersions(db, org.tenant)).resolves.toEqual([]);
      });
      await removeTenantsAndLogins(db, { tenants: [], users });
    });

    it.each([
      ["sends to the new reviewer", false],
      [
        "asks to try later, and waits for nobody, while the new one is being changed",
        true,
      ],
    ] as const)(
      "%s when the reviewer changes while the expense waits",
      async (_what, isHeld) => {
        const users: string[] = [];
        await withTwoSessions(db, async ({ org: quiet, s1, s2, pid }) => {
          const org = await readyToSend(db, quiet, users);

          await role(s1, null);
          await s1.query(
            "SELECT pg_advisory_xact_lock(hashtextextended('expense_program:' || $1 || ':' || $2, 0))",
            [org.tenant, org.entity],
          );
          await plantVersion(s1, { ...org, zone: ZONE }, 2, org.today, {
            reviewer: org.second.assignment,
          });

          if (isHeld) {
            await other.query("BEGIN");
            await other.query(
              "SELECT 1 FROM authz.memberships WHERE id = $1 FOR NO KEY UPDATE",
              [org.second.assignment],
            );
          }

          const sending = callFieldAccounts(
            s2,
            org.claimant,
            "submit_expense_claim",
            sentArguments(org.tenant, org.claimId, 1),
          );

          await expect(blockedBy(db, pid)).resolves.toBe(true);

          await launch(s1, "COMMIT");
          await expect(sending).resolves.toMatchObject({
            data: isHeld
              ? { outcome: "blocked", reason: "nobody_can_review" }
              : { outcome: "applied" },
          });
          await s2.query("COMMIT");

          if (isHeld) {
            await other.query("ROLLBACK");
          }

          await role(db, null);

          const { rows } = await db.query(
            "SELECT reviewer_assignment_id FROM private.expense_submissions WHERE tenant_id = $1",
            [org.tenant],
          );

          expect(rows).toEqual(
            isHeld ? [] : [{ reviewer_assignment_id: org.second.assignment }],
          );
        });
        await removeTenantsAndLogins(db, { tenants: [], users });
      },
    );

    it("bounds login lookups per page as linked people and missionaries join, whatever the planner knows about the links", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);

        for (let paid = 0; paid < 3; paid += 1) {
          const { amountId } = await approvedExpense(db, org);
          await handedOver(db, org, [amountId]);
          await recorded(db, org.finance, paying(org, { [amountId]: 13_742 }));
        }

        const ready = await approvedExpense(db, org);
        const packageId = await prepared(db, org, [ready.amountId]);

        for (let sent = 4; sent < 51; sent += 1) {
          const claimId = await written(db, org.claimant, expense(org));
          await send(db, org.claimant, claimId, 1);
        }

        await role(db, null);
        await db.query("SET LOCAL track_functions = 'all'");

        const calls = async () => {
          await role(db, null);

          const { rows } = await db.query(
            `SELECT COALESCE(sum(calls), 0)::int AS calls
               FROM pg_catalog.pg_stat_xact_user_functions
              WHERE schemaname = 'private' AND funcname = 'person_logins'`,
          );

          return readInteger(readRow(rows[0]).calls);
        };

        const checkLookups = async (stage: string, cursor?: string) => {
          const measure = async <T>(
            list: string,
            limit: number,
            read: () => Promise<T>,
          ) => {
            const before = await calls();
            const page = await read();
            const count = (await calls()) - before;
            expect.soft(count, `${stage}, ${list}`).toBeLessThanOrEqual(limit);
            expect(count, list).toBeGreaterThan(
              list === "sent" && !cursor ? 50 : 0,
            );

            return page;
          };

          const sent = await measure("sent", cursor ? 16 : 170, () =>
            sentExpenses(db, org.reviewer, cursor),
          );

          expect(sent.expenses).toHaveLength(cursor ? 1 : 50);
          await measure("setup", 16, () => setupOf(db, org.finance));
          await measure("paid", 16, () =>
            reimbursements(db, org.finance, "recorded"),
          );
          await measure("packages", 16, () => packages(db, org.finance));

          const page = await measure("ready", 16, () =>
            reimbursements(db, org.finance, "ready"),
          );

          expect(page.amounts).toMatchObject([
            { amountId: ready.amountId, packages: [{ packageId }] },
          ]);

          return sent;
        };

        const first = await checkLookups("small organization");
        const cursor = first.expenses.at(-1)?.submissionId;
        expect.assert(cursor);

        const { rows: people } = await db.query<{
          login: string;
          party: string;
        }>(
          `WITH people AS (
             SELECT gen_random_uuid() AS login, gen_random_uuid() AS party FROM generate_series(1, 200)
           ), logins AS (
             INSERT INTO auth.users (id, email) SELECT login, login || '@example.test' FROM people
           ), parties AS (
             INSERT INTO public.parties (id, tenant_id, display_name)
             SELECT party, $1, 'Somebody else' FROM people
           )
           SELECT login, party FROM people`,
          [org.tenant],
        );

        await db.query("ANALYZE auth.users");

        for (const { login, party } of people) {
          await linkLogin(db, org.tenant, login, party);
        }

        for (let worker = 0; worker < 45; worker += 1) {
          await claimantFor(db, org);
        }

        await role(db, null);
        await db.query("SAVEPOINT scans");
        await db.query(
          "SET LOCAL enable_indexscan = off; SET LOCAL enable_indexonlyscan = off; SET LOCAL enable_bitmapscan = off; DISCARD PLANS",
        );

        for (const [stage, rowsPerPage] of [
          ["never analyzed", "reltuples = -1, relpages = 0"],
          ["recorded as empty by autovacuum", "reltuples = 0, relpages = 1"],
        ] as const) {
          await db.query(
            `UPDATE pg_catalog.pg_class SET ${rowsPerPage}
              WHERE oid = 'public.account_links'::regclass`,
          );
          await db.query("DISCARD PLANS");
          await checkLookups(`sequential scans, links ${stage}`, cursor);
        }

        await db.query(
          "ANALYZE public.account_links, private.field_support_participants",
        );
        await checkLookups("sequential scans after ANALYZE", cursor);
        await db.query("ROLLBACK TO SAVEPOINT scans");
        await db.query("DISCARD PLANS");
        await db.query("ANALYZE public.account_links");
        await checkLookups("only links analyzed");
      });
    }, 120_000);
  },
);
