import type { Client } from "pg";

import type { Books } from "../issue-1041/accounting-effects-harness";
import { readRows } from "../issue-2681/postgres-result";
import { role } from "../issue-2681/wp8a-rest2a-harness";
import {
  GIVEN,
  OPENING,
  disputed,
  disputesKit,
} from "./openings-disputes-harness";
import {
  packageAt,
  rowsIn,
  saved,
  secondsAt,
  simple,
} from "./openings-harness";
import { settleKit } from "./settle-message-harness";

const year = Number(OPENING.slice(0, 4));

export const LAST_YEAR = year - 1;
export const BEGAN = `${year - 1}-12-20T12:00:00Z`;
export const DECEMBER_21 = `${year - 1}-12-21T12:00:00Z`;
export const PREVENTED = `${year - 1}-12-27T12:00:00Z`;
export const JANUARY_2 = `${year}-01-02T12:00:00Z`;
export const JANUARY_3 = `${year}-01-03T12:00:00Z`;

export const withdrawn = (...days: string[]) => ({
  status: "under_review",
  balance_transactions: days.map((day) => ({
    amount: -4000,
    created: secondsAt(day),
  })),
});

export function providerDaysKit(db: Client) {
  const kit = disputesKit(db);
  const { giving, ready } = kit;
  const reports = settleKit(db);

  async function withGift(isPosted: boolean) {
    const org = await ready();

    const preparation = await saved(db, org, simple(org.fund), {
      attested: true,
    });

    const stage = isPosted
      ? (await giving.posted(org, GIVEN)).stage
      : await giving.given(org, GIVEN);

    const review = () => packageAt(db, org, preparation);

    const giftsBefore = async () =>
      rowsIn((await review()).gifts_before).map(({ amount }) => amount);

    return { org, stage, giftsBefore, review };
  }

  async function heldGift(at = BEGAN) {
    const gift = await withGift(true);
    const hold = { ...disputed(15_000), at, created: at };
    const { org, stage } = gift;
    const { id } = await giving.dispute(org, stage, hold);

    const tell = (status: string, when: string) =>
      giving.dispute(org, stage, { ...hold, id, status, at: when });

    return { ...gift, tell };
  }

  async function changesSince(org: Books, from: string) {
    await role(db, null);
    await db.query("SELECT set_config('app.current_tenant_id', $1, true)", [
      org.tenant,
    ]);

    const { rows } = await db.query(
      "SELECT private.accounting_gift_changes_since($1, $2, $3) AS changed",
      [org.tenant, org.entity, from],
    );

    return readRows(rows);
  }

  async function stagedAt(org: Books, donation: string, day: string) {
    const { rows } = await db.query(
      "SELECT amount::int FROM private.accounting_staged_gifts_left($1, $2, $3, ARRAY[$4]::uuid[])",
      [org.tenant, org.entity, day, donation],
    );

    return readRows(rows);
  }

  async function effectiveSteps(org: Books) {
    const { rows } = await db.query(
      `SELECT kind, event_id, happened_at FROM private.effective_gift_dispute_steps
            WHERE tenant_id = $1 ORDER BY step`,
      [org.tenant],
    );

    return readRows(rows);
  }

  async function disputesFrom(org: Books, from: string | null) {
    const { rows } = await db.query(
      `SELECT status, opened_on::text, last_change_on::text
             FROM private.accounting_gift_disputes($1, $2, $3)`,
      [org.tenant, org.entity, from],
    );

    return readRows(rows);
  }

  return {
    ...kit,
    reports,
    withGift,
    heldGift,
    changesSince,
    stagedAt,
    effectiveSteps,
    disputesFrom,
  };
}
