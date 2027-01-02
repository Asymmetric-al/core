import { randomUUID } from "node:crypto";

import { Client } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";

import { copyWithTermsOwner } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { addAccount } from "../issue-1086/bank-evidence-harness";
import { withoutTheRight } from "../issue-1091/refunds-harness";
import { readRow, readRows } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  role,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  ARRIVED,
  DESTINATION,
  callDestinations,
  checking,
  link,
  linkingTo,
  onePayout,
  payoutBooks,
  settlementAccount,
} from "./payouts-harness";

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#3702 books in Asym: which bank account a destination of the payouts is",
  () => {
    let copy: Awaited<ReturnType<typeof copyWithTermsOwner>>;
    let db: Client;

    beforeAll(async () => {
      copy = await copyWithTermsOwner();
      db = new Client({ connectionString: copy.url });
      await db.connect();
    }, 300_000);

    beforeEach(async () => {
      await db.query("BEGIN");
    });

    afterEach(async () => {
      await db.query("ROLLBACK");
    });

    afterAll(async () => {
      await db.end();
      await copy.drop();
    }, 60_000);

    async function paidOnce() {
      const books = await payoutBooks(db);
      const one = await onePayout(db, books);

      return { ...books, ...one, ...(await checking(db, books.org)) };
    }

    const asked = async (org: Books, who = org.finance) =>
      await callDestinations(db, who, "read_payout_destinations", {
        p_tenant_id: org.tenant,
        p_legal_entity_id: org.entity,
      });

    const destinations = async (org: Books) => readRow((await asked(org)).data);

    it("shows each destination with what has been said about it, and the bank accounts to choose from", async () => {
      const { org, paid, bank } = await paidOnce();
      const second = await addAccount(db, org, { p_label: "Savings" });

      const before = await destinations(org);
      expect(before).toMatchObject({
        outcome: "found",
        may_change: true,
        destinations: [
          {
            destination_id: DESTINATION,
            settlement_account_id: await settlementAccount(db, org),
            livemode: false,
            payouts: 1,
            last_payout: {
              payout_id: paid.id,
              amount: 9700,
              currency: "usd",
              arrival_date: ARRIVED,
            },
            revision: 0,
            bank_account_id: null,
            problem: "destination_not_linked",
          },
        ],
        bank_accounts: [
          { id: bank, label: "Checking", account: { retired: false } },
          { id: second, label: "Savings", account: null },
        ],
      });

      await link(db, org, bank);
      await expect(destinations(org)).resolves.toMatchObject({
        destinations: [{ revision: 1, bank_account_id: bank, problem: null }],
      });
    });

    it("keeps each change with who made it, when and why", async () => {
      const { org, bank } = await paidOnce();
      const second = await addAccount(db, org, { p_label: "Savings" });
      await expect(link(db, org, bank)).resolves.toMatchObject({
        outcome: "applied",
        revision: 1,
      });
      await expect(
        link(db, org, second, {
          p_expected_revision: 1,
          p_reason: "  The payouts moved to savings.  ",
        }),
      ).resolves.toMatchObject({ outcome: "applied", revision: 2 });
      await expect(
        link(db, org, null, { p_expected_revision: 2 }),
      ).resolves.toMatchObject({ outcome: "applied", revision: 3 });

      await role(db, null);

      const { rows } = await db.query(
        `SELECT revision::int AS revision, bank_account_id, reason, changed_by
           FROM private.payout_destination_links WHERE tenant_id = $1 ORDER BY revision`,
        [org.tenant],
      );

      expect(readRows(rows)).toMatchObject([
        { revision: 1, bank_account_id: bank, changed_by: org.finance.user },
        { bank_account_id: second, reason: "The payouts moved to savings." },
        { bank_account_id: null },
      ]);

      const audit = await db.query(
        `SELECT count(*)::int AS rows FROM public.audit_logs
          WHERE tenant_id = $1 AND action = 'payout_destination_linked'`,
        [org.tenant],
      );

      expect(audit.rows).toStrictEqual([{ rows: 3 }]);
    });

    it("answers the same command once, and refuses it for something else", async () => {
      const { org, bank } = await paidOnce();
      const second = await addAccount(db, org, { p_label: "Savings" });
      const command = { p_command_id: randomUUID() };
      await expect(link(db, org, bank, command)).resolves.toMatchObject({
        outcome: "applied",
      });
      await expect(link(db, org, bank, command)).resolves.toMatchObject({
        outcome: "exact_replay",
      });
      await expect(link(db, org, second, command)).resolves.toMatchObject({
        outcome: "semantic_conflict",
      });
      await expect(link(db, org, second)).resolves.toMatchObject({
        outcome: "stale",
      });
    });

    it("says why it refuses", async () => {
      const { org, bank } = await paidOnce();
      await expect(link(db, org, null)).resolves.toMatchObject({
        outcome: "refused",
        reason: "nothing_changes",
      });
      await expect(
        link(db, org, bank, { p_reason: "  " }),
      ).resolves.toMatchObject({
        outcome: "refused",
        reason: "reason_missing",
      });
      await expect(
        link(db, org, bank, { p_reason: "a".repeat(501) }),
      ).resolves.toMatchObject({
        outcome: "refused",
        reason: "reason_too_long",
      });
      await expect(
        link(db, org, bank, { p_expected_revision: -1 }),
      ).resolves.toStrictEqual({ error: "22023" });
      await expect(
        link(db, org, bank, { p_destination_id: "ba_never_seen" }),
      ).resolves.toMatchObject({ outcome: "not_found" });
    });

    it("takes no destination and no bank account of another organization", async () => {
      const ours = await paidOnce();
      const theirs = await paidOnce();
      await expect(link(db, ours.org, theirs.bank)).resolves.toMatchObject({
        outcome: "not_found",
      });
      await expect(
        link(db, ours.org, ours.bank, {
          p_settlement_account_id: await settlementAccount(db, theirs.org),
        }),
      ).resolves.toMatchObject({ outcome: "not_found" });
      await expect(
        callDestinations(
          db,
          theirs.org.finance,
          "link_payout_destination",
          await linkingTo(db, ours.org, ours.bank),
        ),
      ).resolves.toMatchObject({ error: { code: "42501" } });
      await expect(asked(ours.org, theirs.org.finance)).resolves.toMatchObject({
        error: { code: "42501" },
      });
    });

    it("lets only who sets up the accounting change a link", async () => {
      const { org, bank } = await paidOnce();
      await withoutTheRight(db, "staff_finance", "accounting.manage_setup");
      await expect(destinations(org)).resolves.toMatchObject({
        may_change: false,
      });
      await expect(link(db, org, bank)).resolves.toStrictEqual({
        error: "42501",
      });
    });
  },
);
