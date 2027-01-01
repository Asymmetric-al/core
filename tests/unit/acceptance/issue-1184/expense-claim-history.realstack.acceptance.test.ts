import { readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";
import { GET as readOwn } from "../../../../packages/api/src/field-accounts/expenses/own-expenses";
import {
  staffRequests,
  staffRpc,
} from "../../packages/api/admin/staff-requests";
import {
  callFieldAccounts,
  fieldAccountCallerOf,
  fieldAccountsFor,
} from "../issue-1133/field-accounts-harness";
import type { FieldAccountCaller } from "../issue-1133/field-accounts-harness";
import {
  adding,
  ending,
  supportAssignment,
  currentGrantVersion,
  withdrawing,
} from "../issue-1133/people-harness";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  inTx,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import { filesFrom, undoing } from "../issue-1133/field-files";
import {
  CLAIM_TABLES,
  claimOrg,
  decide,
  expense,
  ownExpense,
  ownExpenses,
  putAway,
  send,
  sentExpense,
  sentExpenses,
  write,
  written,
} from "./expense-claim-harness";
import { save, turningOff } from "./expense-program-harness";

const NOT_FOUND = { outcome: "not_permitted_or_not_found" };

const blocked = (reason: string) => ({ outcome: "blocked", reason });

const withExpenseList = (
  headers: Record<string, string>,
  list: string | null,
) => (list === null ? headers : { ...headers, "x-asym-expense-list": list });

const CORRECTIONS = "20270357366852_al1185_expense_corrections.sql";

const insideOneTransaction = (file: string) =>
  readFileSync(
    path.resolve(import.meta.dirname, "../../../../supabase/migrations", file),
    "utf-8",
  )
    .replace(/^BEGIN;$/mu, "")
    .replace(/^COMMIT;$/mu, "");

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)(
  "the migrate job sets TENANT_GUARD_IT_ADMIN_DATABASE_URL (fails, never skips)",
  () => expect(ADMIN_URL).not.toBe(""),
);

describe.skipIf(!ADMIN_URL)(
  "AL-1184 and AL-1185: what a claimant and a reviewer read, on the real database",
  () => {
    const db = new Client({ connectionString: ADMIN_URL });

    let signedIn: FieldAccountCaller | null = null;

    const listRequests: (string | null)[] = [];

    const requests = staffRequests("caller-token", async (url, request) => {
      if (!signedIn) {
        throw new Error("Select a person first");
      }

      const who = signedIn;

      return await staffRpc(
        url,
        request,
        who.user,
        who.tenant,
        async (name, args) => {
          const list = request.headers.get("x-asym-expense-list");

          if (name === "read_own_expenses") {
            listRequests.push(list);
          }

          const headers = withExpenseList(
            {
              "x-asym-tenant": who.tenant,
              "x-asym-assignment": who.assignment,
            },
            list,
          );

          return await callFieldAccounts(db, who, name, args, headers);
        },
      );
    });

    const signIn = (who: FieldAccountCaller, as: "missionary" | "finance") => {
      signedIn = who;
      requests.select(
        as === "finance"
          ? fieldAccountCallerOf(who, "finance")
          : {
              ...fieldAccountCallerOf(who, "finance"),
              role: "missionary",
              staffRole: null,
            },
      );
    };

    const OWN = "https://missionary.example.test/api/missionary/expenses";

    const asked = (url: string, headers: Record<string, string> = {}) =>
      new NextRequest(url, { headers: { ...requests.headers(), ...headers } });

    const readOwnPage = async (
      who: FieldAccountCaller,
      entryOnly: boolean | null,
      before: string | null = null,
    ) => {
      const { data, error } = await callFieldAccounts(
        db,
        who,
        "read_own_expenses",
        { p_tenant_id: who.tenant, p_before: before, p_entry_only: entryOnly },
      );

      expect(error).toBeNull();

      return readRow(data);
    };

    const claimAcrossAssignments = async () => {
      const org = await claimOrg(db);
      const people = fieldAccountsFor(db, org.finance).service;
      const y = await supportAssignment(db, org, "Assignment Y");

      const added = await people.saveSupportPerson(
        adding(y, org.claimant.worker),
      );

      if (added.outcome !== "applied") {
        throw new Error(added.outcome);
      }

      const readClaim = async () => {
        const { expenses } = await readOwnPage(org.claimant, null);

        if (!Array.isArray(expenses) || expenses.length !== 1) {
          throw new TypeError("Expected the claimant’s one expense");
        }

        return readRow(expenses[0]);
      };

      return { ...org, people, readClaim, y };
    };

    beforeAll(() => db.connect());

    afterAll(() => db.end());

    it("checks participation in the expense’s latest assignment before paging with the program off", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const people = fieldAccountsFor(db, org.finance).service;
        const y = await supportAssignment(db, org, "Assignment Y");
        await expect(
          people.saveSupportPerson(adding(y, org.claimant.worker)),
        ).resolves.toMatchObject({ outcome: "applied" });

        const older = await written(db, org.claimant, expense(org));
        const before = await written(db, org.claimant, expense(org));

        const moved = expense(org, {
          claimId: before,
          expectedVersion: 1,
          supportAssignmentId: y,
        });

        await expect(write(db, org.claimant, moved)).resolves.toMatchObject({
          outcome: "applied",
          version: 2,
        });
        await expect(
          save(db, org.finance, turningOff(org, 1)),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(
          ownExpenses(db, org.claimant, before),
        ).resolves.toMatchObject({
          choices: [],
          expenses: [{ claimId: older }],
          hasMore: false,
        });

        const listed = await people.listSupportPeople({
          supportAssignmentId: y,
        });

        if (listed.outcome !== "found") {
          throw new Error(listed.outcome);
        }

        const participant = readText(
          listed.page.people[0]?.associations[0]?.participantId,
        );

        await expect(
          people.saveSupportPerson(ending(y, participant)),
        ).resolves.toMatchObject({ outcome: "applied", access: "unchanged" });
        await expect(
          fieldAccountsFor(db, org.claimant).service.listOwnExpenses({
            before,
          }),
        ).resolves.toEqual(NOT_FOUND);
      });
    });

    it("AL-1185: detects a withdrawn assignment across pages even when the cursor stays valid and the program is off", async () => {
      await inTx(db, async () => {
        const org = await claimAcrossAssignments();
        const { claimant, people, y } = org;
        const service = fieldAccountsFor(db, claimant).service;

        const claimId = await written(
          db,
          claimant,
          expense(org, { amountMinor: 14_230 }),
        );

        await send(db, claimant, claimId, 1);

        const cursor = await written(
          db,
          claimant,
          expense(org, { supportAssignmentId: y }),
        );

        await written(
          db,
          claimant,
          expense(org, {
            supportAssignmentId: y,
            claimId,
            expectedVersion: 1,
            amountMinor: 13_742,
          }),
        );
        await save(db, org.finance, turningOff(org, 1));

        const before = await readOwnPage(claimant, null);
        expect(before.choices).toEqual([]);
        expect(before.expenses).toContainEqual(
          expect.objectContaining({
            claim_id: claimId,
            sent_details_hidden: false,
            sent_amount_minor: 14_230,
          }),
        );
        const revision = readText(before.assignment_revision);
        expect(revision).toMatch(/^[0-9a-f]{32}$/u);
        await expect(
          service.listOwnExpenses({ before: cursor }),
        ).resolves.toMatchObject({
          outcome: "found",
          answer: { choices: [], assignmentRevision: revision },
        });
        await expect(readOwnPage(claimant, false)).resolves.not.toHaveProperty(
          "assignment_revision",
        );
        await expect(
          people.saveSupportPerson(
            withdrawing(
              org.x,
              claimant.assignment,
              await currentGrantVersion(db, org.x, claimant.assignment),
            ),
          ),
        ).resolves.toMatchObject({ outcome: "applied" });

        const after = await readOwnPage(claimant, null, cursor);
        expect(after.choices).toEqual([]);
        const changed = readText(after.assignment_revision);
        expect(changed).not.toBe(revision);
        const refreshed = await service.listOwnExpenses({});

        if (refreshed.outcome !== "found") {
          throw new Error(refreshed.outcome);
        }

        expect(refreshed.answer.assignmentRevision).toBe(changed);
        expect(
          refreshed.answer.expenses.find((row) => row.claimId === claimId),
        ).toMatchObject({
          sent: { amountMinor: null },
        });
      });
    });

    it("AL-1185: refuses an expense history cursor after participation ends even with the program off", async () => {
      await inTx(db, async () => {
        const org = await claimAcrossAssignments();
        const { claimant, people, y } = org;
        const oldest = await written(db, claimant, expense(org));

        const cursor = await written(
          db,
          claimant,
          expense(org, { supportAssignmentId: y }),
        );

        await save(db, org.finance, turningOff(org, 1));
        await expect(
          readOwnPage(claimant, null, cursor),
        ).resolves.toMatchObject({
          choices: [],
          expenses: [{ claim_id: oldest }],
        });

        const list = await people.listSupportPeople({ supportAssignmentId: y });

        if (list.outcome !== "found") {
          throw new Error(list.outcome);
        }

        const participant = list.page.people[0]?.associations[0]?.participantId;

        await expect(
          people.saveSupportPerson(ending(y, readText(participant))),
        ).resolves.toMatchObject({ outcome: "applied", access: "unchanged" });
        await expect(readOwnPage(claimant, null, cursor)).resolves.toEqual({
          outcome: "not_found",
        });
        await expect(readOwnPage(claimant, false, cursor)).resolves.toEqual({
          outcome: "not_found",
        });
        await expect(
          fieldAccountsFor(db, claimant).service.listOwnExpenses({
            before: cursor,
          }),
        ).resolves.toEqual(NOT_FOUND);
        await expect(readOwnPage(claimant, null)).resolves.toMatchObject({
          choices: [],
          expenses: [{ claim_id: oldest }],
        });
      });
    });

    it("AL-1185: offers an entry only when that client can open its list after the program stops", async () => {
      await inTx(db, async () => {
        const org = await claimAcrossAssignments();
        const { claimant, people, y } = org;
        const claimId = await written(db, claimant, expense(org));
        await send(db, claimant, claimId, 1);
        await written(
          db,
          claimant,
          expense(org, { claimId, expectedVersion: 1, supportAssignmentId: y }),
        );
        await expect(
          people.saveSupportPerson(
            withdrawing(
              org.x,
              claimant.assignment,
              await currentGrantVersion(db, org.x, claimant.assignment),
            ),
          ),
        ).resolves.toMatchObject({ outcome: "applied" });

        signIn(claimant, "missionary");

        const entry = async (
          list: string | null,
          state: "offered" | "not_found",
        ) => {
          listRequests.length = 0;

          const headers = withExpenseList(
            { "x-asym-expense-view": "entry" },
            list,
          );

          const response = await readOwn(asked(OWN, headers));

          expect(response.headers.get("cache-control")).toBe(
            "private, no-store",
          );
          expect.soft(await response.json()).toEqual({ state });
          expect.soft(listRequests).toEqual([list === "history" ? list : null]);
        };

        await entry(null, "offered");
        await entry("history", "offered");
        await save(db, org.finance, turningOff(org, 1));
        await entry(null, "not_found");
        await entry("unknown", "not_found");
        await entry("history", "offered");

        const legacy = await readOwn(
          asked(OWN, { "x-asym-expense-list": "history" }),
        );

        await expect(legacy.json()).resolves.toEqual({ state: "not_found" });

        const current = await readOwn(
          asked(OWN, { "x-asym-expense-view": "history" }),
        );

        await expect(current.json()).resolves.toMatchObject({
          state: "found",
          choices: [],
          expenses: [
            {
              claimId,
              version: 2,
              sent: {
                version: 1,
                sentAt: null,
                amountMinor: null,
                currency: null,
                exponent: null,
                decision: null,
                previousSubmission: null,
              },
            },
          ],
        });
        await expect(
          people.saveSupportPerson(
            withdrawing(
              y,
              claimant.assignment,
              await currentGrantVersion(db, y, claimant.assignment),
            ),
          ),
        ).resolves.toMatchObject({ outcome: "applied" });
        await entry(null, "not_found");
        await entry("history", "not_found");
        requests.select(null);
      });
    });

    it("AL-1185: keeps the draft but hides the prior submission and decision after access is withdrawn", async () => {
      await inTx(db, async () => {
        const org = await claimAcrossAssignments();
        const { claimant, reviewer, people, readClaim, y } = org;

        const claimId = await written(
          db,
          claimant,
          expense(org, { amountMinor: 17_342 }),
        );

        expect.soft(await readClaim()).toMatchObject({
          sent_version: null,
          sent_details_hidden: false,
        });
        await send(db, claimant, claimId, 1);
        const first = await sentExpense(db, reviewer, claimId);

        const question = {
          disposition: "needs_information",
          note: "Which tools were for Assignment X?",
        };

        await expect(
          decide(db, reviewer, first.submissionId, question),
        ).resolves.toMatchObject({ outcome: "applied" });
        await written(
          db,
          claimant,
          expense(org, { claimId, expectedVersion: 1, supportAssignmentId: y }),
        );

        const draft = {
          claim_id: claimId,
          version: 2,
          support_assignment_id: y,
          amount_minor: 13_742,
        };

        const visible = {
          ...draft,
          sent_version: 1,
          sent_at: first.sentAt,
          sent_details_hidden: false,
          sent_amount_minor: 17_342,
          sent_currency: "usd",
          decision: question,
        };

        expect.soft(await readClaim()).toMatchObject(visible);
        await expect(readOwnPage(claimant, false)).resolves.toMatchObject({
          expenses: [visible],
        });

        await expect(
          people.saveSupportPerson(
            withdrawing(
              org.x,
              claimant.assignment,
              await currentGrantVersion(db, org.x, claimant.assignment),
            ),
          ),
        ).resolves.toMatchObject({ outcome: "applied" });
        expect.soft(await readClaim()).toMatchObject({
          ...draft,
          sent_version: 1,
          sent_details_hidden: true,
          sent_at: null,
          sent_amount_minor: null,
          sent_currency: null,
          previous_submission: null,
          decision: null,
        });
        await expect(readOwnPage(claimant, false)).resolves.toMatchObject({
          outcome: "found",
          expenses: [],
          has_more: false,
        });
        await expect(readOwnPage(claimant, true)).resolves.toEqual({
          outcome: "offered",
        });

        const corrected = {
          claimId,
          version: 2,
          amountMinor: 13_742,
          sent: {
            version: 1,
            sentAt: null,
            amountMinor: null,
            currency: null,
            exponent: null,
            previousSubmission: null,
            decision: null,
          },
        };

        await expect(ownExpense(db, claimant, claimId)).resolves.toMatchObject(
          corrected,
        );
        signIn(claimant, "missionary");
        const legacy = await readOwn(asked(OWN));
        await expect(legacy.json()).resolves.toMatchObject({
          state: "found",
          expenses: [],
          hasMore: false,
        });

        const history = await readOwn(
          asked(OWN, { "x-asym-expense-view": "history" }),
        );

        await expect(history.json()).resolves.toMatchObject({
          state: "found",
          expenses: [corrected],
        });
        requests.select(null);
        await expect(putAway(db, claimant, claimId, 2)).resolves.toEqual(
          blocked("already_sent"),
        );
        await expect(sentExpense(db, reviewer, claimId)).resolves.toMatchObject(
          {
            version: 1,
            amountMinor: 17_342,
            changedSince: true,
            decision: question,
          },
        );

        await expect(send(db, claimant, claimId, 2)).resolves.toMatchObject({
          outcome: "applied",
        });
        const second = await sentExpense(db, reviewer, claimId);
        expect(second).toMatchObject({
          version: 2,
          amountMinor: 13_742,
          previousSubmission: { version: 1, amountMinor: 17_342 },
        });
        expect.soft(await readClaim()).toMatchObject({
          ...draft,
          sent_version: 2,
          sent_details_hidden: false,
          sent_at: second.sentAt,
          sent_amount_minor: 13_742,
          sent_currency: "usd",
          previous_submission: null,
          decision: null,
        });
        await expect(readOwnPage(claimant, false)).resolves.toMatchObject({
          expenses: [
            {
              ...draft,
              sent_version: 2,
              sent_at: second.sentAt,
              previous_submission: null,
            },
          ],
        });

        await expect(
          people.saveSupportPerson(
            adding(org.x, claimant.worker, { associate: false }),
          ),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(ownExpense(db, claimant, claimId)).resolves.toMatchObject({
          sent: {
            version: 2,
            previousSubmission: { version: 1, amountMinor: 17_342 },
          },
        });
      });
    });

    it("AL-1185: never skips a hidden submission to compare with an older one when participation ends", async () => {
      await inTx(db, async () => {
        const org = await claimAcrossAssignments();
        const { claimant, reviewer, people, readClaim, y } = org;

        const claimId = await written(
          db,
          claimant,
          expense(org, { amountMinor: 11_821 }),
        );

        await send(db, claimant, claimId, 1);
        await written(
          db,
          claimant,
          expense(org, {
            claimId,
            expectedVersion: 1,
            supportAssignmentId: y,
            amountMinor: 15_893,
          }),
        );
        await send(db, claimant, claimId, 2);
        await written(
          db,
          claimant,
          expense(org, { claimId, expectedVersion: 2 }),
        );
        await expect(readClaim()).resolves.toMatchObject({
          version: 3,
          sent_version: 2,
          sent_amount_minor: 15_893,
          previous_submission: { version: 1, amount_minor: 11_821 },
        });

        const list = await people.listSupportPeople({ supportAssignmentId: y });

        if (list.outcome !== "found") {
          throw new Error(list.outcome);
        }

        const participant = list.page.people[0]?.associations[0]?.participantId;
        await expect(
          people.saveSupportPerson(ending(y, readText(participant))),
        ).resolves.toMatchObject({ outcome: "applied", access: "unchanged" });
        await expect(readOwnPage(claimant, false)).resolves.toMatchObject({
          expenses: [],
        });
        expect.soft(await readClaim()).toMatchObject({
          version: 3,
          sent_version: 2,
          sent_details_hidden: true,
          sent_amount_minor: null,
          previous_submission: null,
        });

        await send(db, claimant, claimId, 3);
        expect.soft(await readClaim()).toMatchObject({
          sent_version: 3,
          sent_details_hidden: false,
          sent_amount_minor: 13_742,
          previous_submission: null,
        });
        await written(
          db,
          claimant,
          expense(org, { claimId, expectedVersion: 3, amountMinor: 12_761 }),
        );
        await send(db, claimant, claimId, 4);
        const fourth = await sentExpense(db, reviewer, claimId);
        await expect(
          decide(db, reviewer, fourth.submissionId),
        ).resolves.toMatchObject({ outcome: "applied" });
        await expect(readClaim()).resolves.toMatchObject({
          sent_version: 4,
          sent_details_hidden: false,
          sent_amount_minor: 12_761,
          previous_submission: { version: 3, amount_minor: 13_742 },
          decision: { disposition: "approved", owed_minor: 12_761 },
        });
      });
    });

    it("reads 50 at a time, newest first, for the claimant and for the reviewer", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        const made: string[] = [];

        for (let index = 0; index < 51; index += 1) {
          const claimId = await written(db, org.claimant, expense(org));
          await send(db, org.claimant, claimId, 1);
          made.unshift(claimId);
        }

        const own = await ownExpenses(db, org.claimant);
        expect(own.hasMore).toBe(true);
        expect(own.expenses.map(({ claimId }) => claimId)).toEqual(
          made.slice(0, 50),
        );
        const rest = await ownExpenses(db, org.claimant, made[49]);
        expect(rest).toMatchObject({
          hasMore: false,
          expenses: [{ claimId: made[50] }],
        });

        const sent = await sentExpenses(db, org.reviewer);
        expect(sent.hasMore).toBe(true);
        expect(sent.expenses.map(({ claimId }) => claimId)).toEqual(
          made.slice(0, 50),
        );
        await expect(
          sentExpenses(db, org.reviewer, sent.expenses.at(-1)?.submissionId),
        ).resolves.toMatchObject({
          hasMore: false,
          expenses: [{ claimId: made[50] }],
        });
      });
    });

    it("AL-1185: refuses to reinstall the correction readers over the card limits", async () => {
      await inTx(db, async () => {
        const hint: unknown = expect.stringContaining("20270357366857");
        await expect(
          db.query(insideOneTransaction(CORRECTIONS)),
        ).rejects.toMatchObject({
          code: "55000",
          message: "later_expense_migrations_applied",
          hint,
        });
      });
    });

    it("AL-1185: filters hidden submissions before legacy pagination through rollback and replay", async () => {
      await inTx(db, async () => {
        const org = await claimAcrossAssignments();
        const { claimant, people, reviewer, y } = org;
        const onY = { x: y, today: org.today };
        const oldest = await written(db, claimant, expense(onY));
        await send(db, claimant, oldest, 1);
        const first = await sentExpense(db, reviewer, oldest);

        const question = {
          disposition: "needs_information",
          note: "Which shop?",
        };

        await expect(
          decide(db, reviewer, first.submissionId, question),
        ).resolves.toMatchObject({ outcome: "applied" });

        const draftIds: string[] = [];

        for (let index = 0; index < 50; index += 1) {
          draftIds.unshift(await written(db, claimant, expense(onY)));
        }

        const drafts = draftIds.map((id) => ({
          claim_id: id,
          sent_version: null,
          sent_at: null,
        }));

        const claimId = await written(
          db,
          claimant,
          expense(onY, { amountMinor: 11_821 }),
        );

        await send(db, claimant, claimId, 1);
        await written(
          db,
          claimant,
          expense(org, { claimId, expectedVersion: 1, amountMinor: 17_342 }),
        );
        await send(db, claimant, claimId, 2);
        const hidden = await sentExpense(db, reviewer, claimId);
        expect(hidden).toMatchObject({
          version: 2,
          previousSubmission: { version: 1, amountMinor: 11_821 },
        });
        await expect(
          decide(db, reviewer, hidden.submissionId, {
            disposition: "needs_information",
            note: "Private question about Assignment X",
          }),
        ).resolves.toMatchObject({ outcome: "applied" });
        await written(
          db,
          claimant,
          expense(onY, { claimId, expectedVersion: 2 }),
        );
        await expect(
          people.saveSupportPerson(
            withdrawing(
              org.x,
              claimant.assignment,
              await currentGrantVersion(db, org.x, claimant.assignment),
            ),
          ),
        ).resolves.toMatchObject({ outcome: "applied" });

        const checkLegacy = async (mode: false | null) => {
          await expect(readOwnPage(claimant, mode)).resolves.toMatchObject({
            has_more: true,
            expenses: drafts,
          });
          await expect(
            readOwnPage(claimant, mode, draftIds.at(-1)),
          ).resolves.toMatchObject({
            has_more: false,
            expenses: [
              {
                claim_id: oldest,
                sent_version: 1,
                sent_at: first.sentAt,
                decision: question,
              },
            ],
          });
        };

        for (const later of undoing(
          filesFrom("20270357366853_al1141_own_expense_command_scope.sql"),
        )) {
          await db.query(insideOneTransaction(later));
        }

        const down = insideOneTransaction(`rollback_${CORRECTIONS}`);
        await db.query(down);
        await db.query(down);
        await checkLegacy(false);
        await checkLegacy(null);
        await expect(readOwnPage(claimant, true)).resolves.toEqual({
          outcome: "offered",
        });

        const up = insideOneTransaction(CORRECTIONS);
        await db.query(up);
        await db.query(up);
        await checkLegacy(false);
        await expect(readOwnPage(claimant, null)).resolves.toMatchObject({
          has_more: true,
          expenses: [
            {
              claim_id: claimId,
              version: 3,
              sent_version: 2,
              sent_details_hidden: true,
              sent_at: null,
              sent_amount_minor: null,
              sent_currency: null,
              previous_submission: null,
              decision: null,
            },
            ...drafts.slice(0, 49),
          ],
        });
      });
    });

    it("reads both lists by index in an organization with 100,000 expenses", async () => {
      await inTx(db, async () => {
        const org = await claimOrg(db);
        await db.query("SET LOCAL session_replication_role = replica");
        await db.query("SET CONSTRAINTS ALL DEFERRED");
        await db.query(
          `CREATE TEMP TABLE many ON COMMIT DROP AS
             SELECT gen_random_uuid() AS id, n,
                    CASE WHEN n <= 200 THEN $1::uuid ELSE gen_random_uuid() END AS party,
                    now() - n * interval '1 minute' AS at
               FROM generate_series(1, 100000) AS n`,
          [org.claimant.party],
        );
        await db.query(
          `INSERT INTO private.expense_claims
             (id, tenant_id, legal_entity_id, claimant_party_id, recorded_at, recorded_by, recorded_by_assignment_id, command_id)
           SELECT id, $1, $2, party, at, $3, $4, id FROM many`,
          [org.tenant, org.entity, org.claimant.user, org.claimant.assignment],
        );
        await db.query(
          `INSERT INTO private.expense_claim_versions
             (tenant_id, legal_entity_id, claim_id, version, incurred_on, merchant, business_purpose, currency,
              amount_minor, paid_by, relationship, recorded_at, recorded_by, recorded_by_assignment_id, command_id)
           SELECT $1, $2, id, 1, current_date, 'Shop', 'Work', 'usd', n, 'claimant', 'unresolved', at, $3, $4, id FROM many`,
          [org.tenant, org.entity, org.claimant.user, org.claimant.assignment],
        );
        await db.query(
          `INSERT INTO private.expense_claim_items
             (tenant_id, legal_entity_id, claim_id, version, item, support_assignment_id, amount_minor)
           SELECT $1, $2, id, 1, 1, $3, n FROM many`,
          [org.tenant, org.entity, org.x],
        );
        await db.query(
          `INSERT INTO private.expense_submissions
             (tenant_id, legal_entity_id, claim_id, version, policy_version, route_version, reviewer_assignment_id,
              recorded_at, recorded_by, recorded_by_assignment_id, command_id)
           SELECT $1, $2, id, 1, 1, 1, $3, at, $4, $5, id FROM many`,
          [
            org.tenant,
            org.entity,
            org.reviewer.assignment,
            org.claimant.user,
            org.claimant.assignment,
          ],
        );
        await db.query("SET LOCAL session_replication_role = origin");

        for (const table of CLAIM_TABLES) {
          await db.query(`ANALYZE ${table}`);
        }

        const rowsRead = async () => {
          await role(db, null);

          const { rows } = await db.query(
            `SELECT sum(seq_tup_read + idx_tup_fetch)::int AS read FROM pg_stat_xact_user_tables
              WHERE schemaname = 'private' AND relname LIKE 'expense\\_%'`,
          );

          return Number(readRow(rows[0]).read);
        };

        for (const read of [
          async () => await ownExpenses(db, org.claimant),
          async () => {
            const legacy = await readOwnPage(org.claimant, false);

            return { expenses: legacy.expenses, hasMore: legacy.has_more };
          },
          async () => await sentExpenses(db, org.reviewer),
        ]) {
          const before = await rowsRead();
          const { expenses, hasMore } = await read();
          expect(expenses).toHaveLength(50);
          expect(hasMore).toBe(true);
          expect((await rowsRead()) - before).toBeLessThan(5000);
        }
      });
    }, 120_000);
  },
);
