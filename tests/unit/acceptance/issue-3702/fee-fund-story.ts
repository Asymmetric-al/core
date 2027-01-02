import { randomUUID } from "node:crypto";

import type { Client } from "pg";

import { NO_WORDS_TO_A_FUND, decided } from "./missionary-gifts-harness";
import { RESTRICTED } from "./donor-terms-harness";
import { free, moved, transferOf } from "./fund-transfers-harness";
import {
  chargeOf,
  disputeMoved,
  linkedChecking,
  paidOn,
  payoutBooks,
  processorFor,
  refundOf,
  releaseAll,
  secondAccount,
} from "./payouts-harness";
import { accountFor } from "./chart-of-accounts-harness";
import { disputeTold } from "./dispute-books-harness";
import type { DisputeStatus } from "./dispute-books-harness";
import { named, organizationFund, rentPaid } from "./fee-fund-harness";
import { ENTRIES, LINES } from "./accounting-entries-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import type { ComponentFacts } from "../issue-1080/settlement-kit";
import { dayIn, giftOn, refunded } from "../issue-1091/refunds-harness";
import type { Gift } from "../issue-1091/refunds-harness";
import { changed, providerFeeOn } from "../issue-1099/fees-harness";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { feeFund, role } from "../issue-2681/wp8a-rest2a-harness";

export const FEE_FUND = "Processing fees of donors";

export const PAYER = "General";

export const RESTRICTED_FUND = "Building";

const RESTRICTED_MONEY = "with_donor_restrictions";

export async function heldByFund(db: Client, org: Pick<Books, "tenant">) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT f.name, l.donor_restriction AS restriction,
            sum(COALESCE(l.credit_amount, -l.debit_amount))::int AS cents
       FROM ${LINES} AS l
       JOIN ${ENTRIES} AS e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
       JOIN public.funds AS f ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
      WHERE l.tenant_id = $1 AND l.donor_restriction <> 'not_applicable'
      GROUP BY 1, 2
     HAVING sum(COALESCE(l.credit_amount, -l.debit_amount)) <> 0
      ORDER BY 1, 2`,
    [org.tenant],
  );

  return Object.fromEntries(
    readRows(rows).map(({ name, restriction, cents }) => [
      restriction === RESTRICTED_MONEY
        ? `${readText(name)}, restricted`
        : readText(name),
      readInteger(cents),
    ]),
  );
}

export async function feeStory(db: Client, opened?: Books) {
  const org = opened ?? (await payoutBooks(db)).org;
  const fees = await feeFund(db, org);
  await role(db, null);

  for (const [name, fund] of [
    [PAYER, org.fund],
    [FEE_FUND, fees],
  ]) {
    await db.query("UPDATE public.funds SET name = $2 WHERE id = $1", [
      fund,
      name,
    ]);
  }

  const funds = new Map([
    [PAYER, org.fund],
    [FEE_FUND, fees],
  ]);

  const processor = processorFor(db, org);
  const settled = new Set<string>();
  const counted = new Map<string, ComponentFacts>();

  async function fundOf(name: string) {
    const known = funds.get(name);

    if (known) {
      return known;
    }

    const fund = await organizationFund(db, org, name);
    funds.set(name, fund);

    return fund;
  }

  async function gift(
    given: Record<string, number>,
    added = 0,
    { on = dayIn(-1, 8), to = org }: { on?: string; to?: Books } = {},
  ) {
    const lines = [];

    for (const [name, amount] of Object.entries(given)) {
      lines.push({ amount, fund: await fundOf(name) });
    }

    const made = await giftOn(
      db,
      to,
      on,
      added === 0
        ? lines
        : [...lines, { amount: added, fund: fees, fee: true }],
    );

    for (const name of Object.keys(given)) {
      if (!settled.has(name)) {
        settled.add(name);
        await decided(
          db,
          org,
          await fundOf(name),
          NO_WORDS_TO_A_FUND,
          name === RESTRICTED_FUND
            ? {
                p_donor_restriction: RESTRICTED.donor_restriction,
                p_support_condition: RESTRICTED.support_condition,
                p_held_as: RESTRICTED.held_as,
              }
            : {},
        );
      }
    }

    return made;
  }

  async function books(...components: ComponentFacts[]) {
    for (const one of components) {
      counted.set(one.id, one);
    }

    await processor.counts(...components);
    await releaseAll(db, org);
  }

  async function paidByCard(
    given: Record<string, number>,
    {
      added = 0,
      fee,
      on = dayIn(-1, 8),
    }: {
      added?: number;
      fee: number;
      on?: string;
    },
  ) {
    const made = await gift(given, added, { on });

    const whole = Object.values(given).reduce(
      (sum, amount) => sum + amount,
      added,
    );

    const charge = chargeOf(made, on, whole, fee);
    await books(charge);

    return { ...made, charge, whole };
  }

  async function givesBack(made: Gift, cents: number, on = dayIn(-1, 12)) {
    const id = await refunded(db, org, made, cents, on);
    await books(refundOf(made, id, on, cents));
  }

  const dispute = `dp_${randomUUID().replaceAll("-", "")}`;

  async function disputed(
    made: Gift & { whole: number },
    status: DisputeStatus,
    on: string,
    ...components: ComponentFacts[]
  ) {
    await disputeTold(db, org, made, {
      status,
      cents: made.whole,
      on,
      id: dispute,
    });
    await books(...components);
  }

  const disputeOpens = async (made: Gift & { whole: number }, fee: number) =>
    await disputed(
      made,
      "needs_response",
      dayIn(-1, 12),
      disputeMoved(made, dispute, dayIn(-1, 12), made.whole, { fee }),
    );

  const disputeIsLost = async (made: Gift & { whole: number }) =>
    await disputed(made, "lost", dayIn(-1, 16));

  const disputeIsWon = async (
    made: Gift & { whole: number },
    on = dayIn(-1, 18),
  ) =>
    await disputed(
      made,
      "won",
      on,
      disputeMoved(made, dispute, on, made.whole, { back: true }),
    );

  async function toTheBank(left = dayIn(-1, 14), arrives = dayIn(-1, 16)) {
    const listed = [...counted.values()];

    await processor.pays(
      paidOn(
        left,
        arrives,
        listed.reduce((sum, { net }) => sum + net, 0),
      ),
      listed,
    );
    await linkedChecking(db, org);
    await releaseAll(db, org);
  }

  async function atAnotherAccount() {
    const other = await secondAccount(db, org);

    const { rows } = await db.query(
      "SELECT id FROM public.payment_account_bindings WHERE provider_account_ref = $1",
      [other.account],
    );

    return { ...other, binding: readText(readRow(rows[0]).id) };
  }

  async function transfers(
    from: string,
    to: string,
    cents: number,
    on = dayIn(-1, 20),
  ) {
    const bank = await accountFor(db, org, "bank");
    await moved(
      db,
      org,
      transferOf({ bank }, free(await fundOf(from)), await fundOf(to), cents, {
        entry_date: on,
      }),
    );
  }

  return {
    org,
    fees,
    processor,
    fundOf,
    gift,
    books,
    paidByCard,
    givesBack,
    disputeOpens,
    disputeIsLost,
    disputeIsWon,
    transfers,
    costs: async (name: string, cents: number, on = dayIn(-1, 21)) =>
      await rentPaid(db, org, await fundOf(name), cents, on),
    ownFee: async (cents: number, on = dayIn(-1, 14)) =>
      await books(providerFeeOn(on, cents)),
    feeBecomes: async (charge: ComponentFacts, fee: number) =>
      await books(changed(charge, fee)),
    pays: async (name: string) => await named(db, org, await fundOf(name)),
    toTheBank,
    atAnotherAccount,
    held: async () => await heldByFund(db, org),
  };
}

export type FeeStory = Awaited<ReturnType<typeof feeStory>>;
