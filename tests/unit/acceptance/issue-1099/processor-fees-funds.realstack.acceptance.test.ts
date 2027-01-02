import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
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
import { preparedOrg } from "../issue-3702/native-books-harness";
import { read } from "../issue-1041/accounting-policy-harness";
import { listOf } from "../issue-1041/accounting-release-harness";
import { dayIn, refundBooks } from "../issue-1091/refunds-harness";
import { fundNamed } from "../issue-1081/payout-story";
import { readRow, readText } from "../issue-2681/postgres-result";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  role,
  seedTwoTenants,
} from "../issue-2681/wp8a-rest2a-harness";
import {
  blocksIn,
  chargeOn,
  confirmFeeRule,
  costReview,
  feeChoices,
  feeRule,
  readFees,
} from "./fees-harness";

const DAY = dayIn(-1, 10);

describe.runIf(ADMIN_URL !== "" || IN_MIGRATE_JOB)(
  "#1099 in books that Asym keeps: which Funds can bear what the payment processor charges",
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

    it("takes only a Fund that can bear costs", async () => {
      const org = await refundBooks(db);
      const closed = await fundNamed(db, org, "Closed");
      const restricted = await fundNamed(db, org, "Wells");
      const theirs = await seedTwoTenants(db);
      await role(db, null);
      await db.query(
        "UPDATE public.funds SET is_active = false WHERE id = $1",
        [closed],
      );
      await db.query(
        "UPDATE public.funds SET restriction_class = 'purpose_restricted' WHERE id = $1",
        [restricted],
      );

      const told = async (costs: JsonObject | string) =>
        readRow(
          (
            await read(db, org, {
              p_choices: feeChoices(costs),
            })
          ).data,
        );

      for (const fund of [closed, restricted, theirs.A.fund, randomUUID()]) {
        await expect(
          told(feeRule(org, { fund_id: fund })),
        ).resolves.toMatchObject({
          outcome: "refused",
          reason: "cost_fund_not_usable",
        });
      }

      for (const wrong of [
        "general",
        {},
        feeRule(org, { fund_id: "no fund" }),
        feeRule(org, { expense_function: "shared_cost_pool" }),
        feeRule(org, { activity_region: null }),
        feeRule(org, { exceptions: [] }),
      ]) {
        await expect(told(wrong)).resolves.toMatchObject({
          outcome: "refused",
          reason: "choice_answer_unknown",
        });
      }
    });

    it("says in rules without a Fund for costs that costs aren't recorded yet", async () => {
      const org = await refundBooks(db);

      await expect(
        read(db, org, { p_choices: feeChoices(null) }),
      ).resolves.toMatchObject({
        data: { outcome: "refused", reason: "cost_fund_missing" },
      });

      const without = readRow(
        (await read(db, await preparedOrg(db), { p_choices: feeChoices(null) }))
          .data,
      );

      const proposed = readRow(readRow(without.proposed).content);
      expect(proposed.rules_version).toBe(6);
      expect(proposed.not_covered_yet).toEqual(
        expect.arrayContaining(["processor_fee", "dispute_fee", "payout"]),
      );

      const named = readRow(
        (await read(db, org, { p_choices: feeChoices(feeRule(org)) })).data,
      );

      const content = readRow(readRow(named.proposed).content);
      expect(content).toMatchObject({
        rules_version: 7,
        account_roles: {
          processor_fee: "expense",
          dispute_fee: "expense",
          payout_in_transit: "asset",
          bank: "asset",
        },
        events: {
          processor_cost: {
            debit: "processor_fee",
            credit: "processor_clearing",
          },
          payout_left: {
            debit: "payout_in_transit",
            credit: "processor_clearing",
          },
          payout_arrived: { debit: "bank", credit: "payout_in_transit" },
          payout_returned: { undoes: "payout_left" },
        },
      });
      expect(content.not_covered_yet).not.toContain("payout");
      expect(content.not_covered_yet).not.toContain("processor_fee");
      expect(content.not_covered_yet).not.toContain("dispute_fee");
    });

    it("asks for another Fund once the named one is closed, and the rules page still opens", async () => {
      const org = await refundBooks(db);
      const fund = await fundNamed(db, org, "Office");
      await confirmFeeRule(db, org, feeRule(org, { fund_id: fund }));
      await readFees(db, org, [chargeOn(DAY, 10_000, 320)]);
      await role(db, null);
      await db.query(
        "UPDATE public.funds SET is_active = false WHERE id = $1",
        [fund],
      );
      expect(blocksIn(await costReview(db, org))).toStrictEqual([
        ["policy", "cost_fund_not_usable"],
      ]);
      const page = readRow((await read(db, org)).data);
      expect(page.outcome).toBe("found");
      expect(readRow(readRow(page.proposed).content).choices).toHaveProperty(
        "native_books.processor_costs",
        feeRule(org),
      );
    });

    it("offers the Funds that can bear the costs, and still names one that earlier rules chose", async () => {
      const org = await refundBooks(db);
      const office = await fundNamed(db, org, "Office");
      const closed = await fundNamed(db, org, "Closed");
      const wells = await fundNamed(db, org, "Wells");
      await db.query(
        "UPDATE public.funds SET is_active = false WHERE id = $1",
        [closed],
      );
      await db.query(
        "UPDATE public.funds SET restriction_class = 'purpose_restricted' WHERE id = $1",
        [wells],
      );

      const { rows } = await db.query(
        `INSERT INTO public.funds (id, tenant_id, legal_entity_id, name, system_purpose)
         VALUES (gen_random_uuid(), $1, $2, 'Fee cover', 'fee_cover')
         ON CONFLICT (legal_entity_id) WHERE system_purpose = 'fee_cover'
         DO UPDATE SET name = 'Fee cover' RETURNING id`,
        [org.tenant, org.entity],
      );

      const cover = readText(readRow(rows[0]).id);

      const offered = async () =>
        listOf(readRow((await read(db, org)).data).cost_funds);

      const first = await offered();
      expect(first).toStrictEqual(
        first.toSorted((one, other) =>
          readText(one.name) < readText(other.name) ? -1 : 1,
        ),
      );
      expect(new Set(first.map(({ fund_id }) => fund_id))).toStrictEqual(
        new Set([org.fund, office, cover]),
      );
      expect(first).toContainEqual({
        fund_id: cover,
        name: "Fee cover",
        usable: true,
        holds_added_fees: true,
      });

      await confirmFeeRule(db, org, feeRule(org, { fund_id: office }));
      await role(db, null);
      await db.query(
        "UPDATE public.funds SET is_active = false WHERE id = $1",
        [office],
      );
      await expect(offered()).resolves.toContainEqual({
        fund_id: office,
        name: "Office",
        usable: false,
        holds_added_fees: false,
      });
    });

    it("offers no Fund for costs to an organization whose books Asym doesn't keep", async () => {
      const { A: org } = await seedTwoTenants(db);
      await role(db, null);

      const { rows } = await db.query(
        "SELECT private.accounting_cost_funds($1, $2) AS r",
        [org.tenant, org.entity],
      );

      expect(readRow(rows[0]).r).toStrictEqual([]);
    });
  },
);
