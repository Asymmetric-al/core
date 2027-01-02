import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import {
  callReleases,
  giftIn,
  keptBooks,
  listOf,
  release,
  releasing,
  reviewOf,
  settle as settleReleases,
} from "../issue-1041/accounting-release-harness";
import { read as readPolicy } from "../issue-1041/accounting-policy-harness";
import {
  callConnection,
  connectionWorld,
  letBooksConnect,
  reviewed,
  signIn,
} from "../issue-1047/connection-harness";
import { readMapping } from "../issue-1055/fund-mapping-harness";
import {
  bankRow,
  confirming,
  read as readEvidence,
  send as sendBank,
} from "../issue-1086/bank-evidence-harness";
import { linkLogin, partyOf } from "../issue-1133/people-harness";
import {
  give,
  monthStart,
  startedOrg,
} from "../issue-1148/support-cycle-harness";
import {
  OWN_LOGINS,
  claimOrg,
  sentExpenses,
  waitingExpense,
} from "../issue-1184/expense-claim-harness";
import { named, setupOf } from "../issue-1184/expense-program-harness";
import {
  approvedExpense,
  prepared,
  reimbursementOf,
} from "../issue-1212/claim-payment-harness";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { worker } from "../issue-2681/wp8a-rest1-harness";
import { monthlyKit } from "../issue-2685/al695-signup-terms-harness";
import {
  listEntries,
  readEntry,
} from "../issue-3702/accounting-entries-harness";
import {
  month,
  readPeriods,
  softClose,
} from "../issue-3702/accounting-periods-harness";
import {
  bankId,
  begun,
  day,
  desk,
  held,
  imported,
  lastDay,
  match,
  moved,
  overview,
  settle,
  shown,
  together,
} from "../issue-3702/bank-reconciliation-harness";
import {
  chartOf,
  designate,
  designating,
} from "../issue-3702/chart-of-accounts-harness";
import { readTerms, termsKit } from "../issue-3702/donor-terms-harness";
import { closed } from "../issue-3702/hard-close-harness";
import { booksOf } from "../issue-3702/native-books-harness";
import { packageAt } from "../issue-3702/openings-harness";
import {
  answered,
  changedInReview,
  chargeTakenIn,
  placedBooks,
  placedIn,
  takenInByStaff,
} from "../issue-3702/placed-gifts-harness";
import {
  checkAll,
  confirmCheck,
  exampleBook,
  holdBooks,
  listIn,
  readCheck,
} from "../issue-3702/restore-check-harness";
import {
  decideTerms,
  readRestrictions,
  received,
  restrictionBooks,
  review,
} from "../issue-3702/restrictions-harness";
import {
  OPENED_WITH,
  accept,
  changesOf,
  finishedMonth,
} from "../issue-3702/year-end-harness";
import { readColumn, readRow, readText } from "../../../fixtures/pg-results";
import { ACCOUNTING_NAME_LOOKUPS } from "./accounting-names-harness";

const REAL = "Real Name";

const ALIAS = "Field partner";

type Org = {
  tenant: string;
  entity: string;
  finance: { user: string; tenant: string; assignment: string };
};

type Reader = readonly [name: string, read: () => Promise<string>];

const asks = <Answer>(name: string, read: () => Promise<Answer>): Reader => [
  name,
  async () => JSON.stringify(await read()),
];

async function readAll(readers: readonly Reader[]) {
  const answers: [string, string][] = [];

  for (const [name, read] of readers) {
    answers.push([name, await read()]);
  }

  return answers;
}

const namesIn = (answers: [string, string][]) =>
  answers.flatMap(([reader, text]) =>
    Array.from(
      text.matchAll(/"((?:\w+_)?by_name|closedBy)":("[^"]*"|null)/gu),
      ([, key, name]) => ({ field: `${reader}.${key}`, name }),
    ),
  );

const bookChanges = (
  db: Client,
  org: Org,
  signedIn: Awaited<ReturnType<typeof signIn>>,
) =>
  asks("changes", async () => {
    const { data, error } = await callConnection(
      db,
      signedIn,
      "read_accounting_book_changes",
      { p_tenant_id: org.tenant, p_legal_entity_id: org.entity },
    );

    expect(error).toBeNull();

    return data;
  });

async function linked(
  db: Client,
  org: Org,
  level: Parameters<typeof worker>[2],
  user = org.finance.user,
) {
  const party = await partyOf(db, await worker(db, org, level, ALIAS));
  await linkLogin(db, org.tenant, user, party);
  await db.query("update public.parties set display_name = $2 where id = $1", [
    party,
    REAL,
  ]);

  return party;
}

async function onlyTheNameChanges(
  db: Client,
  org: Org,
  readers: readonly Reader[],
  fields: string[],
  people = [org.finance.user],
) {
  const parties: string[] = [];

  for (const user of people) {
    await named(db, user, REAL);
    parties.push(await linked(db, org, "standard", user));
  }

  const ordinary = await readAll(readers);
  const names = namesIn(ordinary);

  expect(
    [...new Set(names.map(({ field }) => field))].toSorted(),
  ).toStrictEqual(fields.toSorted());
  expect([...new Set(names.map(({ name }) => name))]).toStrictEqual([
    `"${REAL}"`,
  ]);

  await role(db, null);
  await db.query(
    "update public.parties set security_level = 'restricted' where id = any($1::uuid[])",
    [parties],
  );

  await expect(readAll(readers)).resolves.toStrictEqual(
    ordinary.map(([reader, text]) => [reader, text.replaceAll(REAL, ALIAS)]),
  );
}

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2687 FR-124: Accounting names a protected worker by their public name",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("in the books, chart, periods, entries, policy, opening and bank, and changes nothing else", async () => {
      await inTx(db, async () => {
        const books = await desk(db);
        const { org, general, bank } = books;
        const entry = await moved(db, books, general, day(-3, 3), 10_000);
        await imported(db, books, [bankRow(day(-3, 5), 10_000, "Deposit")]);

        const id = await begun(db, org, bank, {
          end_date: lastDay(-3),
          closing_balance: 1_010_000,
          opening_balance: 1_000_000,
          opening_list: [],
        });

        const deposit = await bankId(db, org, id, "Deposit");
        await expect(
          match(db, org, id, [together([deposit], [{ entry }])]),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(settle(db, org, id, "finish")).resolves.toMatchObject({
          outcome: "applied",
        });
        await expect(
          sendBank(db, org, "confirm_bank_evidence", confirming(org, bank)),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(
          designate(db, org, designating(org)),
        ).resolves.toMatchObject({
          outcome: "applied",
        });
        await softClose(db, org, month(-3));
        const signedIn = await signIn(db, org.finance);

        await onlyTheNameChanges(
          db,
          org,
          [
            asks("books", async () => await booksOf(db, org)),
            bookChanges(db, org, signedIn),
            asks("chart", async () => await chartOf(db, org)),
            asks("periods", async () => await readPeriods(db, org)),
            asks("entries", async () => await listEntries(db, org)),
            asks("entry", async () => await readEntry(db, org, entry)),
            asks("policy", async () => (await readPolicy(db, org)).data),
            asks("opening", async () => await packageAt(db, org, 2)),
            asks("evidence", async () => await readEvidence(db, org)),
            asks("reconciliations", async () => await overview(db, org)),
            asks("reconciliation", async () => await shown(db, org, id)),
            asks("finished", async () => await held(db, org, id, 1)),
          ],
          [
            "books.attested_by_name",
            "books.decided_by_name",
            "changes.decided_by_name",
            "chart.recorded_by_name",
            "entries.posted_by_name",
            "entry.posted_by_name",
            "evidence.imported_by_name",
            "evidence.recorded_by_name",
            "finished.recorded_by_name",
            "opening.saved_by_name",
            "periods.changed_by_name",
            "policy.confirmed_by_name",
            "reconciliation.changed_by_name",
            "reconciliation.recorded_by_name",
            "reconciliations.changed_by_name",
          ],
        );
      });
    });

    it("in restrictions, donor terms and the files of an opening", async () => {
      await inTx(db, async () => {
        const books = await restrictionBooks(db);
        const { org, relief } = books;
        const ended = lastDay(-2);

        const summer = await decideTerms(
          db,
          org,
          relief,
          "This summer",
          "date",
          ended,
        );

        await received(db, books, summer, 10_000);
        await expect(
          review(db, org, {
            p_fund_id: relief,
            p_restriction_key: summer.key,
          }),
        ).resolves.toMatchObject({ outcome: "applied" });

        await onlyTheNameChanges(
          db,
          org,
          [
            asks("restrictions", async () => await readRestrictions(db, org)),
            asks("terms", async () => (await readTerms(db, org)).data),
            asks("opening", async () => await packageAt(db, org, 2)),
          ],
          [
            "opening.kept_by_name",
            "opening.saved_by_name",
            "restrictions.reviewed_by_name",
            "terms.decided_by_name",
          ],
        );
      });
    });

    it("in the gifts that staff placed: who took each in or changed its split, and who decided", async () => {
      await inTx(db, async () => {
        const { org, relief } = await placedBooks(db);
        const kit = termsKit(db);
        const date = day(-1, 12);
        const stage = await kit.intake(org, [{ fund: org.fund, amount: 7000 }]);
        await changedInReview(db, org, stage, [{ amount: 7000, fund: relief }]);
        await kit.approve(stage);
        await takenInByStaff(db, org, date, relief);

        const { donation } = await chargeTakenIn(
          db,
          org,
          date,
          [{ fund: relief, cents: 2500 }],
          [2700],
        );

        await monthlyKit(db).post(org, org.admin, donation);
        const waiting = await placedIn(db, org, relief);
        await answered(
          db,
          org,
          relief,
          waiting.map(({ terms_key: key }) => String(key)),
        );

        await onlyTheNameChanges(
          db,
          org,
          [asks("placed", async () => await placedIn(db, org, relief))],
          ["placed.by_name", "placed.decided_by_name"],
          [org.finance.user, org.admin.user],
        );

        const lines = await placedIn(db, org, relief);
        expect(
          lines
            .flatMap(({ steps }) => listOf(steps))
            .map(
              ({ step, by_name: name }) => `${String(step)}: ${String(name)}`,
            )
            .toSorted(),
        ).toStrictEqual([
          `changed: ${ALIAS}`,
          `taken_in: ${ALIAS}`,
          `taken_in: ${ALIAS}`,
        ]);
        expect(
          lines
            .flatMap(({ decisions }) => listOf(decisions))
            .map(({ decided_by_name: name }) => name),
        ).toStrictEqual([ALIAS, ALIAS, ALIAS]);
      });
    });

    it("in the closed support cycles of Field Accounts and their statements", async () => {
      await inTx(db, async () => {
        const from = monthStart(2);
        const { org, ana, cycles } = await startedOrg(db, from);
        await give(db, org, ana.fund, 5000, from);
        await cycles.closeNext();

        await onlyTheNameChanges(
          db,
          org,
          [
            asks("cycles", async () => {
              const result = await cycles.read();

              return result.outcome === "found" ? result.answer.closed : result;
            }),
            asks(
              "statements",
              async () =>
                await cycles.service.readSupportCycleStatements({
                  ...cycles.scope,
                  number: "1",
                }),
            ),
          ],
          ["cycles.closedBy", "statements.closedBy"],
        );

        await expect(cycles.read()).resolves.toMatchObject({
          answer: { closed: [{ closedBy: ALIAS }] },
        });
      });
    });

    it("in the connection to an outside company", async () => {
      await inTx(db, async () => {
        await letBooksConnect(db, "yes");
        const world = await connectionWorld(db);
        const realm = world.intuit.addCompany({ name: "Hope Mission" });
        const { candidate } = await reviewed(world, realm);
        await expect(
          world.service.confirmConnection({
            attemptId: candidate.attemptId,
            commandId: randomUUID(),
          }),
        ).resolves.toMatchObject({ outcome: "applied" });

        await onlyTheNameChanges(
          db,
          world,
          [
            asks(
              "connection",
              async () =>
                (
                  await callConnection(
                    db,
                    world.signedIn,
                    "read_accounting_connection",
                    {
                      p_tenant_id: world.tenant,
                      p_legal_entity_id: world.entity,
                    },
                  )
                ).data,
            ),
            bookChanges(db, world, world.signedIn),
          ],
          ["changes.decided_by_name", "connection.connected_by_name"],
        );
      });
    });

    it.each(OWN_LOGINS)(
      "as the expense program, the sent expenses and the reimbursements do, linked through %s",
      async (_through, link) => {
        await inTx(db, async () => {
          const org = await claimOrg(db);
          const { amountId } = await approvedExpense(db, org);
          await prepared(db, org, [amountId]);
          await waitingExpense(db, org);
          await named(db, org.finance.user, REAL);
          await named(db, org.reviewer.user, REAL);

          const shownNames = async () => {
            const { reviewers } = await setupOf(db, org.finance);
            const { expenses } = await sentExpenses(db, org.finance);
            const owed = await reimbursementOf(db, org.finance, amountId);

            return [
              ...reviewers.map(({ name }) => name),
              ...expenses.map(({ reviewer }) => reviewer.name),
              ...(owed?.packages ?? []).map(({ preparedBy }) => preparedBy),
            ];
          };

          await expect(shownNames()).resolves.toStrictEqual(
            Array.from({ length: 5 }, () => REAL),
          );

          for (const who of [org.finance, org.reviewer]) {
            const party = await partyOf(
              db,
              await worker(db, org, "restricted", ALIAS),
            );

            await link(db, org.tenant, who.user, party);
          }

          await expect(shownNames()).resolves.toStrictEqual(
            Array.from({ length: 5 }, () => ALIAS),
          );
        });
      },
    );

    describe("private.accounting_staff_name", () => {
      const nameOf = async (
        org: Org,
        user = org.finance.user,
        inside = org.tenant,
      ) => {
        await role(db, null);
        await db.query("select set_config('app.current_tenant_id', $1, true)", [
          inside,
        ]);
        await role(db, "tenant_guard");

        const { rows } = await db.query(
          "select private.accounting_staff_name($1, $2) as name",
          [org.tenant, user],
        );

        await role(db, null);

        return readColumn(rows[0], "name");
      };

      it.each([
        ["standard", REAL],
        ["sensitive", REAL],
        ["restricted", ALIAS],
        ["high_risk", ALIAS],
      ] as const)("names a %s worker %s", async (level, name) => {
        await inTx(db, async () => {
          const { org } = await desk(db);
          await named(db, org.finance.user, REAL);
          await linked(db, org, level);
          await expect(nameOf(org)).resolves.toBe(name);
        });
      });

      it("says the name is withheld when a protected worker has no public name", async () => {
        await inTx(db, async () => {
          const { org } = await desk(db);
          await named(db, org.finance.user, REAL);
          const party = await linked(db, org, "high_risk");
          await db.query("set local session_replication_role = replica");

          for (const alias of [null, "", " \u00A0\u2003"]) {
            await db.query(
              "update public.parties set public_alias = $2 where id = $1",
              [party, alias],
            );
            await expect(nameOf(org)).resolves.toBe("Name withheld");
          }
        });
      });

      it("knows a protected worker by any login of theirs", async () => {
        await inTx(db, async () => {
          const { org } = await desk(db);
          await named(db, org.finance.user, REAL);
          const first = randomUUID();
          await db.query(
            "insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())",
            [first, `first-${first}@example.test`],
          );

          const party = await partyOf(
            db,
            await worker(db, org, "restricted", ALIAS),
          );

          await linkLogin(db, org.tenant, first, party);
          await expect(nameOf(org)).resolves.toBe(REAL);

          await db.query(
            `insert into private.donor_logins (tenant_id, mailbox, login_address, user_id, known_logins)
             values ($1, $2, $3, $4, array[$5::uuid])`,
            [
              org.tenant,
              `first-${first}@example.test`,
              `${first.replaceAll("-", "")}@donor-login.invalid`,
              first,
              org.finance.user,
            ],
          );
          await expect(nameOf(org)).resolves.toBe(ALIAS);
        });
      });

      it("gives no name to a login without one, nor outside the organization, and a protection holds only where it was set", async () => {
        await inTx(db, async () => {
          const { org } = await desk(db);
          const { org: other } = await desk(db);
          await expect(nameOf(org, randomUUID())).resolves.toBeNull();
          await named(db, org.finance.user, " ");
          await expect(nameOf(org)).resolves.toBeNull();
          await named(db, org.finance.user, REAL);
          await expect(
            nameOf(org, org.finance.user, other.tenant),
          ).resolves.toBeNull();

          const party = await partyOf(
            db,
            await worker(db, other, "restricted", ALIAS),
          );

          await linkLogin(db, other.tenant, org.finance.user, party);
          await expect(nameOf(org)).resolves.toBe(REAL);
          await expect(nameOf(other, org.finance.user)).resolves.toBe(ALIAS);
        });
      });

      it("is the only way Accounting reads a login name", async () => {
        const { rows } = await db.query(
          `select p.oid::regprocedure::text as name,
                  regexp_count(p.prosrc, 'private\\.accounting_staff_name\\(') as calls
             from pg_proc p
            where p.prosrc ~ 'private\\.accounting_staff_name\\('
            order by p.oid::regprocedure::text collate "C"`,
        );

        expect(
          Object.fromEntries(
            rows.map((row) => [
              readColumn(row, "name"),
              readColumn(row, "calls"),
            ]),
          ),
        ).toEqual(ACCOUNTING_NAME_LOOKUPS);

        const { rows: left } = await db.query(
          `select p.oid::regprocedure::text as name from pg_proc p
            where p.prosrc ~ 'private\\.profile_display_name\\('
              and p.proname ~ 'accounting|book|bank|opening|restriction|payout|expense|reimburse|field_account|support_cycle'
              and p.oid <> 'private.accounting_staff_name(uuid,uuid)'::regprocedure
            order by p.oid::regprocedure::text collate "C"`,
        );

        expect(left).toEqual([
          {
            name: "private.field_account_close_summary(private.field_account_closes)",
          },
          { name: "tenant_guard.read_expense_program(uuid,uuid)" },
          { name: "tenant_guard.read_reimbursements(uuid,text,uuid,uuid)" },
          { name: "tenant_guard.read_submitted_expenses(uuid,uuid)" },
        ]);
      });
    });
  },
);

describe.skipIf(!ADMIN_URL)(
  "AL-2687 FR-124: Accounting names who released gifts or checked the books by their public name",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    it("in the check of the books after a restore, now and before", async () => {
      await inTx(db, async () => {
        const { org } = await exampleBook(db);
        await named(db, org.finance.user, REAL);

        const holdAndCheck = async () => {
          await expect(
            holdBooks(db, { tenant: org.tenant }),
          ).resolves.toMatchObject({ ok: true });
          await checkAll(db, org);
        };

        await holdAndCheck();
        await expect(confirmCheck(db, org)).resolves.toMatchObject({
          ended: "passed",
        });
        await holdAndCheck();

        const check = await readCheck(db, org);
        expect(check).toMatchObject({
          result: { last_entry: { posted_by_name: REAL } },
        });
        expect(listIn(check.earlier)).toMatchObject([
          {
            recorded_by_name: REAL,
            last_entry: { posted_by_name: REAL },
          },
        ]);

        await onlyTheNameChanges(
          db,
          org,
          [asks("check", async () => await readCheck(db, org))],
          ["check.posted_by_name", "check.recorded_by_name"],
        );
      });
    });

    it("in the changes of bank evidence that someone accepted", async () => {
      await inTx(db, async () => {
        const books = await desk(db);
        const { org } = books;
        const { id } = await finishedMonth(db, books, -3, OPENED_WITH);
        await softClose(db, org, month(-3));
        await closed(db, org, month(-3));
        await imported(db, books, [
          bankRow(day(-3, 27), -40, "Late, a fee"),
          bankRow(day(-3, 28), 40, "Late, given back"),
        ]);
        await expect(accept(db, org, id)).resolves.toMatchObject({
          outcome: "applied",
        });

        await onlyTheNameChanges(
          db,
          org,
          [
            asks("accepted", async () => await changesOf(db, org, id)),
            asks("reconciliations", async () => await overview(db, org)),
          ],
          ["accepted.accepted_by_name", "reconciliations.changed_by_name"],
        );
      });
    });

    it("in releases and the fund mapping", async () => {
      await inTx(db, async () => {
        const org = await keptBooks(db);
        await giftIn(db, org, -1);

        const made = await release(
          db,
          org,
          releasing(org, await reviewOf(db, org, month(-1))),
        );

        expect(made).toMatchObject({ outcome: "applied" });
        await settleReleases(db);

        const ids = { p_tenant_id: org.tenant, p_legal_entity_id: org.entity };

        await onlyTheNameChanges(
          db,
          org,
          [
            asks(
              "releases",
              async () =>
                (
                  await callReleases(
                    db,
                    org.finance,
                    "read_accounting_releases",
                    {
                      ...ids,
                      p_before_sequence: null,
                    },
                  )
                ).data,
            ),
            asks(
              "release",
              async () =>
                (
                  await callReleases(
                    db,
                    org.finance,
                    "read_accounting_release",
                    {
                      ...ids,
                      p_release_id: readText(readRow(made).release_id),
                    },
                  )
                ).data,
            ),
            asks("mapping", async () => (await readMapping(db, org)).data),
          ],
          [
            "mapping.activated_by_name",
            "release.released_by_name",
            "releases.released_by_name",
          ],
        );
      });
    });
  },
);
