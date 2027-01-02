import type { Client } from "pg";

import { grantAllEntities } from "../issue-1041/accounting-doorway-harness";
import { effectsKit } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import { mapFunds } from "../issue-1041/accounting-release-harness";
import { addFund, addMissionary } from "../issue-1055/fund-mapping-harness";
import {
  FIRST_OPEN,
  confirmCorrections,
} from "../issue-1090/correction-policy-harness";
import { dayIn } from "../issue-1091/refunds-harness";
import { readRows, readText } from "../issue-2681/postgres-result";
import { role } from "../issue-2681/wp8a-rest2a-harness";
import { month, opensIn } from "./accounting-periods-harness";
import { PLAIN, RESTRICTED } from "./donor-terms-harness";
import { assigned } from "./missionary-gifts-harness";
import { confirmNativePolicy } from "./native-books-harness";
import { BANK, NET_ASSETS, carried, opened, saved } from "./openings-harness";
import { lineKey, onlyLine, placed } from "./placed-gifts-harness";
import { behindTheGuards, faultsIn } from "./restore-check-harness";

export const TERMS = "private.accounting_terms_decisions";

export const TERMS_FAULT = "terms_decision_differs";

export const AGENT = { ...PLAIN, held_as: "agent" };

export const CONDITIONAL = { ...PLAIN, support_condition: "conditional" };

export const OPENINGS = [
  "nothing owed",
  "held for others",
  "held under a condition",
  "a part under a condition",
] as const;

export type Opening = (typeof OPENINGS)[number];

const openingOf = (
  opening: Opening,
  fund: string,
  gift: string,
): ReturnType<typeof carried>[] => {
  const named = { gift_id: gift };

  return {
    "nothing owed": [carried(NET_ASSETS, fund, -10_000)],
    "held for others": [carried("2400", fund, -10_000, named)],
    "held under a condition": [carried("2300", fund, -10_000, named)],
    "a part under a condition": [
      carried("2300", fund, -3000, named),
      carried(NET_ASSETS, fund, -7000),
    ],
  }[opening];
};

export const ANSWERS = [
  ["own", PLAIN],
  ["restricted", RESTRICTED],
  ["held for others", AGENT],
  ["conditional", CONDITIONAL],
] as const;

export async function decisionsOf(
  db: Client,
  { tenant }: Pick<Books, "tenant">,
) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT fund_id, command_id FROM ${TERMS} WHERE tenant_id = $1 ORDER BY fund_id, terms_key, version, command_id`,
    [tenant],
  );

  return readRows(rows).map((row) => ({
    fund: readText(row.fund_id),
    id: readText(row.command_id),
  }));
}

export type Decision = Awaited<ReturnType<typeof decisionsOf>>[number];

export async function onlyDecision(db: Client, org: Pick<Books, "tenant">) {
  const [decision, ...rest] = await decisionsOf(db, org);

  if (!decision || rest.length > 0) {
    throw new Error("Expected one decision");
  }

  return decision;
}

export const changedDecision = async (db: Client, id: string, set: string) =>
  await behindTheGuards(
    db,
    [TERMS],
    `UPDATE ${TERMS} SET ${set} WHERE command_id = $1`,
    [id],
  );

export const lostDecision = async (db: Client, id: string) =>
  await behindTheGuards(
    db,
    [TERMS],
    `DELETE FROM ${TERMS} WHERE command_id = $1`,
    [id],
  );

export const unproven = ({ fund, id }: Decision) => ({
  fault: TERMS_FAULT,
  fund_id: fund,
  decision_id: id,
});

export async function faultsOf(db: Client, org: Books, preparation = 1) {
  const found = await faultsIn(db, org, preparation);

  return {
    entries: found
      .filter((one) => one.entry_id !== undefined)
      .map((one) => [one.fault, one.entry_id]),
    decisions: found.filter((one) => one.entry_id === undefined),
  };
}

export async function placedBefore(
  db: Client,
  opening: Opening,
  { toMissionary = false }: { toMissionary?: boolean } = {},
) {
  const org = await effectsKit(db).books({ confirmed: false, ready: true });
  await grantAllEntities(db, org.admin);
  await saved(db, org, []);
  await confirmNativePolicy(db, org, {
    opening_restriction_evidence: "accountant_schedule",
    gifts_held_as_agent: "accepted_terms_decide",
  });
  const relief = await addFund(db, org, "Relief");
  const program = await addFund(db, org, "Field work");
  const ada = await addMissionary(db, org, "Ada Field");

  const { gift, stage } = await placed(
    db,
    org,
    dayIn(-4, 10),
    [{ amount: 10_000 }],
    [
      {
        amount: 10_000,
        ...(toMissionary ? { missionary: ada } : { fund: relief }),
      },
    ],
  );

  await saved(
    db,
    org,
    [carried(BANK, relief, 10_000), ...openingOf(opening, relief, gift)],
    { answers: opensIn(month(-3)), attested: true },
  );
  await opened(db, org);
  await mapFunds(db, org);
  await assigned(db, org, { [ada]: program });
  await confirmCorrections(db, org, FIRST_OPEN);
  const key = lineKey(await onlyLine(db, gift));

  return {
    org,
    gift,
    stage,
    ada,
    fund: toMissionary ? program : relief,
    key: toMissionary ? `missionary:${key}` : key,
  };
}
