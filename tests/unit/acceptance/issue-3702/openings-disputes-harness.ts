import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import type { UnvalidatedFields } from "../../../../packages/api/src/shared/json-coerce";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { role } from "../issue-2681/wp8a-rest2a-harness";
import { OPENING } from "./native-books-answers";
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

export const LAST_MOMENT_BEFORE = `${OPENING}T04:59:59Z`;

export const FIRST_MOMENT = `${OPENING}T05:00:00Z`;

export const LATER = `${OPENING.slice(0, 4)}-01-20T12:00:00Z`;

export const DISPUTED = "1120";

export const HELD = "2400";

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
    await openingOrg(db, {}, org);
    await setTaxTimeZone(db, org.entity, "America/New_York");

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

  return {
    giving,
    ready,
    holding,
    missing,
    disputesOf,
    listed,
    opening,
    withoutGift,
  };
}
