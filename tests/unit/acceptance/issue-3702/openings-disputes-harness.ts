import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";
import { expect } from "vitest";

import type { UnvalidatedFields } from "../../../../packages/api/src/shared/json-coerce";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { role } from "../issue-2681/wp8a-rest2a-harness";
import {
  BOOKS_TIME_ZONE,
  OPENING,
  dateIn,
  dayAfter,
} from "./native-books-answers";
import { setTaxTimeZone } from "./native-books-harness";
import {
  NET_ASSETS,
  carried,
  findingsOf,
  givingKit,
  open,
  openingOrg,
  packageAt,
  rowsIn,
  saved,
} from "./openings-harness";
import type { Told } from "./openings-harness";

export const GIVEN = "2025-06-30T12:00:00Z";

export const GIFT_DATE = "2025-06-30";

export const EARLY = "2025-10-01T12:00:00Z";

export function midnightOf(day: string) {
  const summer = new Date(`${day}T04:00:00Z`);
  const isSummer = dateIn(BOOKS_TIME_ZONE, summer) === day;

  return isSummer
    ? { before: `${day}T03:59:59Z`, first: `${day}T04:00:00Z` }
    : { before: `${day}T04:59:59Z`, first: `${day}T05:00:00Z` };
}

export const { before: LAST_MOMENT_BEFORE, first: FIRST_MOMENT } =
  midnightOf(OPENING);

export const noonAfter = (day: string, days: number) =>
  `${dayAfter(day, days)}T12:00:00Z`;

export const noonFromOpening = (days: number) => noonAfter(OPENING, days);

export const LATER = noonFromOpening(19);

export const DISPUTED = "1120";

export const HELD = "2400";

export const OWED = "1400";

export const APPLIED = { outcome: "applied" };

export const INCOMPLETE = { outcome: "refused", reason: "package_unfinished" };

export const CHANGED = {
  outcome: "refused",
  reason: "gift_changes_since_opening",
};

export const disputed = (cents: number, status = "needs_response") => ({
  status,
  cents,
  at: EARLY,
});

export const UNFINISHED = {
  outcome: "refused",
  reason: "gift_changes_unfinished",
};

export const ofGifts = (findings: UnvalidatedFields[]) =>
  findings.filter(({ reference }) => reference !== undefined);

export function disputesKit(db: Client) {
  const giving = givingKit(db);

  async function ready() {
    const org = await giving.books({ confirmed: false });
    await setTaxTimeZone(db, org.entity, BOOKS_TIME_ZONE);
    await openingOrg(db, {}, org);

    return org;
  }

  const holding = (fund: string, cents: number, name: JsonObject) => [
    carried(DISPUTED, fund, cents, name),
    carried(NET_ASSETS, fund, -cents),
  ];

  const missing = (
    reference: string,
    amount: number,
    fund?: string,
  ): JsonObject => {
    const asked = { reason: "dispute_not_carried", reference, amount };

    return fund === undefined ? asked : { ...asked, fund_id: fund };
  };

  const above = (reference: string, amount: number): JsonObject => ({
    reason: "dispute_above_the_gift",
    reference,
    amount,
  });

  const disputesOf = async (org: Books, lines: JsonObject[]) =>
    ofGifts(await findingsOf(db, org, lines));

  const listed = async (org: Books, lines: JsonObject[]) =>
    rowsIn(
      (await packageAt(db, org, await saved(db, org, lines))).open_disputes,
    );

  const opening = async (org: Books) => {
    const { data } = await open(db, org);
    await role(db, null);

    return data;
  };

  const withoutGift = async (org: Books, told: Told) =>
    await giving.dispute(
      org,
      { pi: `pi_${randomUUID().replaceAll("-", "")}` },
      told,
    );

  async function givenUp(
    kind: "refund" | "dispute",
    event: string,
    reason: string | null = "unmatched_payment",
  ) {
    for (let tries = 0; tries < 12; tries += 1) {
      await role(db, null);
      await db.query(
        "UPDATE public.stripe_connect_events SET next_attempt_at = clock_timestamp() - interval '1 second' WHERE id = $1",
        [event],
      );

      const job = await giving.machine(
        `select public.claim_deferred_${kind}($1) r`,
        [event],
      );

      if (job.claimed !== true) {
        break;
      }

      await giving.machine(`select public.reduce_deferred_${kind}($1,$2) r`, [
        event,
        job.attempt,
      ]);
    }

    await role(db, null);

    const { rows } = await db.query(
      "SELECT processing_outcome ->> 'reason' AS reason FROM public.stripe_connect_events WHERE id = $1",
      [event],
    );

    expect(rows).toEqual([{ reason }]);
  }

  const abandoned = async (org: Books, told: Told) => {
    const heard = await withoutGift(org, told);
    await givenUp("dispute", heard.event);

    return heard;
  };

  return {
    giving,
    ready,
    holding,
    missing,
    above,
    disputesOf,
    listed,
    opening,
    withoutGift,
    givenUp,
    abandoned,
  };
}
