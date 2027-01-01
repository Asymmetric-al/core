import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import type { Books } from "../issue-1041/accounting-effects-harness";
import { listOf, reviewOf } from "../issue-1041/accounting-release-harness";
import { addFund } from "../issue-1055/fund-mapping-harness";
import { noonOf, refundBooks } from "../issue-1091/refunds-harness";
import type { Line } from "../issue-1091/refunds-harness";
import { readRow, readRowId, readText } from "../issue-2681/postgres-result";
import { asCaller, outcomeOf } from "../issue-2681/wp8a-rest2a-harness";
import { monthlyKit } from "../issue-2685/al695-signup-terms-harness";
import type {
  SignUpLine,
  SignUpOptions,
} from "../issue-2685/al695-signup-terms-harness";
import { PLAIN, RESTRICTED, callTerms } from "./donor-terms-harness";
import { givingKit } from "./openings-harness";

export const GIFTS_MIGRATION = "20270358100600_al3702_gift_terms_and_kinds.sql";

export type Choices = {
  donor_restriction: string;
  support_condition: string;
  held_as: string;
  ends_by?: string | null;
  ends_on?: string | null;
};

export const lineKey = (line: string) => `line:${line}`;

export const secondsAt = (at: string) => Date.parse(at) / 1000;

export async function placedBooks(db: Client) {
  const org = await refundBooks(db);
  const relief = await addFund(db, org, "Relief");

  return { org, relief };
}

type Stage = Awaited<ReturnType<ReturnType<typeof givingKit>["given"]>>;

export async function changedInReview(
  db: Client,
  org: Books,
  stage: Pick<Stage, "stageId">,
  lines: Line[],
  reason = "The donor asked for this by e-mail",
) {
  const kit = givingKit(db);

  const [row] = await kit.rows(
    "select updated_at::text as rev from public.staged_gifts where id=$1",
    [stage.stageId],
  );

  outcomeOf(
    await asCaller(
      db,
      org.admin,
      "select public.review_staged_gift_allocations($1,$2,$3::jsonb,$4::timestamptz,$5) as r",
      [
        org.tenant,
        stage.stageId,
        JSON.stringify(
          lines.map(({ amount, fund, missionary }, index) => ({
            amount,
            line_number: index + 1,
            ...(missionary
              ? { missionary_id: missionary }
              : { fund_id: fund ?? org.fund }),
          })),
        ),
        readText(readRow(row).rev),
        reason,
      ],
    ),
  );
  await kit.clearHolds(org.admin, stage.stageId);
}

export async function placed(
  db: Client,
  org: Books,
  date: string,
  given: Line[],
  changed: Line[],
) {
  const kit = givingKit(db);

  const stage = await kit.given(
    org,
    noonOf(date),
    given.map((line) => ({ ...line, fund: line.fund ?? org.fund })),
  );

  await changedInReview(db, org, stage, changed);

  return { stage, gift: (await kit.approve(stage)).posted_gift_id };
}

export const linesOf = async (db: Client, gift: string) =>
  (
    await givingKit(db).rows(
      `select id, fund_id, amount::int as amount from public.posted_gift_lines
        where posted_gift_id=$1 and not is_fee_cover order by line_number`,
      [gift],
    )
  ).map((row) => ({
    id: readRowId(row),
    fund: row.fund_id === null ? null : readText(row.fund_id),
    amount: row.amount,
  }));

export async function onlyLine(db: Client, gift: string) {
  const [line, ...rest] = await linesOf(db, gift);

  if (!line || rest.length > 0) {
    throw new Error("Expected one line");
  }

  return line.id;
}

export const kindsOf = async (
  db: Client,
  org: Books,
  periodStart: string | null = null,
) =>
  listOf((await reviewOf(db, org, periodStart)).gifts).map(
    ({ posted_gift_id: gift, state, reason }) => [gift, state, reason],
  );

type AskedKeys = string[] | { keys: string[]; version: number };

const linesAsked = (asked: AskedKeys) => {
  const { keys, version } = Array.isArray(asked)
    ? { keys: asked, version: 0 }
    : asked;

  return keys.map((key) => ({ terms_key: key, expected_version: version }));
};

export const answering = (
  org: Pick<Books, "tenant" | "entity">,
  fund: string,
  asked: AskedKeys,
  choices: Choices = PLAIN,
  extra: JsonObject = {},
): JsonObject => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
  p_fund_id: fund,
  p_lines: linesAsked(asked),
  p_donor_restriction: choices.donor_restriction,
  p_support_condition: choices.support_condition,
  p_held_as: choices.held_as,
  p_reason: "The donor asked for this by e-mail.",
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  p_ends_by: choices.ends_by ?? null,
  p_ends_on: choices.ends_on ?? null,
  ...extra,
});

export const answerWith = async (
  db: Client,
  args: JsonObject,
  who: Books["finance"],
) => await callTerms(db, who, "decide_accounting_placed_gifts", args);

export async function answered(
  db: Client,
  org: Books,
  fund: string,
  asked: AskedKeys,
  choices: Choices = PLAIN,
  extra: JsonObject = {},
) {
  const { data, error } = await answerWith(
    db,
    answering(org, fund, asked, choices, extra),
    org.finance,
  );

  if (error || readRow(data).outcome !== "applied") {
    throw new Error("Expected an answer");
  }

  return readRow(data);
}

export async function readPlaced(
  db: Client,
  org: Pick<Books, "tenant" | "entity" | "finance">,
  extra: JsonObject = {},
  who = org.finance,
) {
  const { data, error } = await callTerms(
    db,
    who,
    "read_accounting_placed_gifts",
    {
      p_tenant_id: org.tenant,
      p_legal_entity_id: org.entity,
      p_fund_id: null,
      p_toward_missionaries: false,
      p_skip: 0,
      ...extra,
    },
  );

  if (error) {
    throw new Error(`Accounting request failed (${error.code})`);
  }

  return readRow(data);
}

export async function placedIn(
  db: Client,
  org: Pick<Books, "tenant" | "entity" | "finance">,
  fund: string,
  extra: JsonObject = {},
) {
  return listOf(
    (await readPlaced(db, org, { p_fund_id: fund, ...extra })).lines,
  );
}

export const FOR_A_PURPOSE: Choices = {
  ...RESTRICTED,
  ends_by: "purpose",
  ends_on: null,
};

export async function takenInByStaff(
  db: Client,
  org: Books,
  date: string,
  fund: string,
  reason = "The donor paid by our old payment link",
) {
  const monthly = monthlyKit(db);

  const { donation } = await monthly.adoptParked(org, org.admin, fund, {
    at: secondsAt(noonOf(date)),
    reason,
  });

  return await monthly.post(org, org.admin, donation);
}

type ChargeTakenIn = SignUpOptions & { takenIn?: number[]; reason?: string };

export async function chargeTakenIn(
  db: Client,
  org: Books,
  date: string,
  signedUp: SignUpLine[],
  charged: number[],
  { takenIn = charged, reason, ...options }: ChargeTakenIn = {},
) {
  const monthly = monthlyKit(db);
  const pledge = await monthly.signUp(org, signedUp, options);
  const at = secondsAt(noonOf(date));

  const answer = await monthly.charge(pledge, {
    cents: charged,
    start: at,
    at,
  });

  const donation = await monthly.adopt(
    org.admin,
    pledge,
    answer.case_id,
    takenIn,
    [...takenIn.keys()].filter((index) => takenIn[index] !== 0),
    reason,
  );

  return { pledge, donation };
}

export async function chargedOtherwise(
  ...args: Parameters<typeof chargeTakenIn>
) {
  const [db, org] = args;
  const { donation } = await chargeTakenIn(...args);

  return await monthlyKit(db).post(org, org.admin, donation);
}
