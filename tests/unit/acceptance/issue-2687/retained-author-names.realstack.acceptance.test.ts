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

import { linkLogin, partyOf } from "../issue-1133/people-harness";
import {
  claimOrg,
  sentExpenses,
  waitingExpense,
} from "../issue-1184/expense-claim-harness";
import {
  expenseOrg,
  named,
  plantVersion,
  setupOf,
} from "../issue-1184/expense-program-harness";
import {
  approvedExpense,
  prepared,
  reimbursementOf,
} from "../issue-1212/claim-payment-harness";
import { ADMIN_URL, IN_MIGRATE_JOB } from "../issue-2674/harness";
import { workerNames } from "../issue-2678/worker-name-sweep.fixture";
import { role, staff, worker } from "../issue-2681/wp8a-rest1-harness";
import {
  adminOf,
  alsoStaffInB,
  erasePerson,
  erasureWorld,
  openErasure,
} from "./erased-staff-names-harness";
import {
  AGENT_NAME,
  leavesRecords,
  maskedAs,
  mergeInto,
  namesShown,
  supportReply,
} from "./retained-author-names-harness";

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("migrate supplies its database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2687: what a protected worker wrote or started keeps their name withheld after an erasure",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    beforeAll(() => db.connect());

    beforeEach(() => db.query("begin"));

    afterEach(() => db.query("rollback"));

    afterAll(() => db.end());

    it.each(["restricted", "high_risk"] as const)(
      "of a %s worker, and leaves the other organization as it was",
      async (level) => {
        const f = await erasureWorld(db);
        const user = await alsoStaffInB(db, f, level);
        await leavesRecords(db, f, "A", user);
        await leavesRecords(db, f, "B", user);
        const names = workerNames("A", level);
        const elsewhere = await namesShown(db, f, "B", user);
        expect(elsewhere).toMatchObject({
          note: names.loginDisplay,
          importList: names.loginDisplay,
          importPeople: [names.loginDisplay],
          support: names.loginDisplay,
          reply: AGENT_NAME,
          comment: null,
          commentPhoto: null,
        });
        await expect(namesShown(db, f, "A", user)).resolves.toEqual(
          maskedAs(names.publicName),
        );

        await erasePerson(db, adminOf(f, "A"), f.ids.A.workers[level].party);

        await expect(namesShown(db, f, "A", user)).resolves.toEqual(
          maskedAs(null),
        );
        await expect(namesShown(db, f, "B", user)).resolves.toEqual(elsewhere);
      },
    );

    it("but not of an ordinary person", async () => {
      const f = await erasureWorld(db);
      const user = await alsoStaffInB(db, f, "sensitive");
      await leavesRecords(db, f, "A", user);
      const { loginDisplay } = workerNames("A", "sensitive");
      await erasePerson(db, adminOf(f, "A"), f.ids.A.workers.sensitive.party);
      await expect(namesShown(db, f, "A", user)).resolves.toMatchObject({
        note: loginDisplay,
        importList: loginDisplay,
        importPeople: [loginDisplay],
        import: loginDisplay,
        comment: loginDisplay,
        reply: AGENT_NAME,
        accounting: loginDisplay,
      });
    });

    it.each([
      ["standard", "restricted"],
      ["restricted", "standard"],
    ] as const)(
      "of someone whose %s record was merged into a %s one, before the erasure by the alias",
      async (merged, survivor) => {
        const f = await erasureWorld(db);
        const { workers } = f.ids.A;
        const user = await alsoStaffInB(db, f, "standard");
        await leavesRecords(db, f, "A", user);
        await leavesRecords(db, f, "B", user);
        const before = await namesShown(db, f, "A", user);
        expect(before.note).toBe(workerNames("A", "standard").loginDisplay);

        await mergeInto(db, workers[merged].party, workers[survivor].party);
        const elsewhere = await namesShown(db, f, "B", user);
        await expect(namesShown(db, f, "A", user)).resolves.toEqual(
          maskedAs(workerNames("A", "restricted").publicName),
        );

        await erasePerson(db, adminOf(f, "A"), workers[survivor].party);
        await expect(namesShown(db, f, "A", user)).resolves.toEqual(
          maskedAs(null),
        );
        await expect(namesShown(db, f, "B", user)).resolves.toEqual(elsewhere);
      },
    );

    it("through a chain of merges, and never through another person's record", async () => {
      const f = await erasureWorld(db);
      const { workers } = f.ids.A;
      const user = await alsoStaffInB(db, f, "standard");
      const other = workers.high_risk.user;
      await leavesRecords(db, f, "A", user);
      await mergeInto(db, workers.standard.party, workers.sensitive.party);
      await expect(namesShown(db, f, "A", user)).resolves.toMatchObject({
        note: workerNames("A", "standard").loginDisplay,
      });
      await mergeInto(db, workers.sensitive.party, workers.restricted.party);
      await expect(namesShown(db, f, "A", user)).resolves.toEqual(
        maskedAs(workerNames("A", "restricted").publicName),
      );

      const { rows } = await db.query(
        "select public_alias from private.withheld_login($1, $2)",
        [f.ids.A.tenant, other],
      );

      expect(rows).toEqual([
        { public_alias: workerNames("A", "high_risk").publicName },
      ]);
    });

    it("when the login comes back on an ordinary record, while a new protected record gives its own alias", async () => {
      const f = await erasureWorld(db);
      const user = await alsoStaffInB(db, f, "restricted");
      await leavesRecords(db, f, "A", user);
      await erasePerson(db, adminOf(f, "A"), f.ids.A.workers.restricted.party);

      const party = await partyOf(
        db,
        await worker(
          db,
          { tenant: f.ids.A.tenant, entity: f.ids.A.entity },
          "standard",
          "Birch",
        ),
      );

      await linkLogin(db, f.ids.A.tenant, user, party);
      await expect(namesShown(db, f, "A", user)).resolves.toEqual(
        maskedAs(null),
      );

      await db.query(
        "update public.parties set security_level = 'restricted' where id = $1",
        [party],
      );
      await expect(namesShown(db, f, "A", user)).resolves.toEqual(
        maskedAs("Birch"),
      );
    });

    it("so a Support reply that was reviewed under the alias is not sent under another name", async () => {
      const f = await erasureWorld(db);
      const user = await alsoStaffInB(db, f, "restricted");
      await leavesRecords(db, f, "A", user);
      const { tenant } = f.ids.A;
      const reviewed = await supportReply(db, tenant, user);
      await erasePerson(db, adminOf(f, "A"), f.ids.A.workers.restricted.party);
      const now = await supportReply(db, tenant, user);
      expect(now.mark).toMatch(/^worker_[0-9a-f]{64}$/);
      expect(now.mark).not.toBe(reviewed.mark);
    });

    it("as the reviewer of an Expense Program, whose setup does not change", async () => {
      await openErasure(db);
      const org = await expenseOrg(db);
      const { user, assignment } = org.reviewer;
      await named(db, user, "Real Name");
      await plantVersion(db, org, 1, "2026-01-01");

      const party = await partyOf(
        db,
        await worker(db, org, "restricted", "Birch"),
      );

      await linkLogin(db, org.tenant, user, party);

      const shown = async () => {
        const setup = await setupOf(db, org.finance);
        await role(db, null);

        return {
          current: setup.current,
          names: setup.reviewers
            .filter(({ reviewerId }) => reviewerId === assignment)
            .map(({ name }) => name),
        };
      };

      const before = await shown();
      expect(before.names).toEqual(["Birch"]);
      await erasePerson(db, await staff(db, org, "admin"), party);
      await expect(shown()).resolves.toEqual({
        ...before,
        names: ["Name withheld"],
      });
    });

    it("as the reviewer of a sent expense and as who prepared a reimbursement package", async () => {
      await openErasure(db);
      const org = await claimOrg(db);
      const { amountId } = await approvedExpense(db, org);
      await prepared(db, org, [amountId]);
      await waitingExpense(db, org);
      const reader = await staff(db, org, "finance");
      const admin = await staff(db, org, "admin");
      const parties: string[] = [];

      for (const [{ user }, alias] of [
        [org.reviewer, "Birch"],
        [org.finance, "Cedar"],
      ] as const) {
        await named(db, user, "Real Name");

        const party = await partyOf(
          db,
          await worker(db, org, "restricted", alias),
        );

        await linkLogin(db, org.tenant, user, party);
        parties.push(party);
      }

      const shown = async () => {
        const { expenses } = await sentExpenses(db, reader);
        const owed = await reimbursementOf(db, reader, amountId);

        return {
          reviewers: expenses.map(({ reviewer }) => reviewer.name),
          preparedBy: (owed.packages ?? []).map((one) => one.preparedBy),
        };
      };

      await expect(shown()).resolves.toEqual({
        reviewers: ["Birch", "Birch"],
        preparedBy: ["Cedar"],
      });

      for (const party of parties) {
        await erasePerson(db, admin, party);
      }

      await expect(shown()).resolves.toEqual({
        reviewers: ["Name withheld", "Name withheld"],
        preparedBy: ["Name withheld"],
      });
    });

    it("asked for another organization it answers nothing, and only commands may ask", async () => {
      const f = await erasureWorld(db);
      const user = await alsoStaffInB(db, f, "restricted");
      await erasePerson(db, adminOf(f, "A"), f.ids.A.workers.restricted.party);

      for (const [org, seen] of [
        ["A", 1],
        ["B", 0],
      ] as const) {
        await db.query("select set_config('app.current_tenant_id', $1, true)", [
          f.ids[org].tenant,
        ]);
        await role(db, "tenant_guard");

        const { rows } = await db.query(
          "select user_id from private.withheld_login($1, $2)",
          [f.ids.A.tenant, user],
        );

        await role(db, null);
        expect(rows).toHaveLength(seen);
      }

      const { rows } = await db.query(
        `select distinct r as role
           from unnest(array['anon','authenticated','service_role','tenant_guard']) as r,
                unnest(array['private.withheld_login(uuid,uuid)','private.person_parties(uuid,uuid)']) as f
          where has_function_privilege(r, f, 'execute')`,
      );

      expect(rows).toEqual([{ role: "tenant_guard" }]);
    });
  },
);
