import { randomUUID } from "node:crypto";

import type { JsonObject } from "@asym/database/types";
import type { Client } from "pg";

import { effectsKit } from "../issue-1041/accounting-effects-harness";
import type { Books } from "../issue-1041/accounting-effects-harness";
import {
  listOf,
  mapFunds,
  settle,
} from "../issue-1041/accounting-release-harness";
import { grantAllEntities } from "../issue-1041/accounting-doorway-harness";
import {
  FIRST_OPEN,
  confirmCorrections,
} from "../issue-1090/correction-policy-harness";
import {
  approvedAt,
  booksWithAnOpening,
  dayIn,
  refundReview,
  releaseRefunds,
} from "../issue-1091/refunds-harness";
import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
import { role } from "../issue-2681/wp8a-rest2a-harness";
import type { Line } from "../issue-1091/refunds-harness";
import { month, opensIn } from "./accounting-periods-harness";
import { disputeTold, paymentOf } from "./dispute-books-harness";
import type { DisputeStatus } from "./dispute-books-harness";
import { confirmNativePolicy } from "./native-books-harness";
import { DISPUTED, HELD } from "./openings-disputes-harness";
import {
  BANK,
  NET_ASSETS,
  carried,
  opened,
  packageAt,
  rowsIn,
  saved,
} from "./openings-harness";
import { faultsIn } from "./restore-check-harness";

export const OPENING_DAY = month(-3);

export const GIVEN_ON = dayIn(-4, 10);

export const BEFORE = dayIn(-4, 20);

export const STILL_BEFORE = dayIn(-4, 25);

export const AFTER = dayIn(-3, 10);

export const LATER = dayIn(-2, 12);

export const disputeId = () => `dp_${randomUUID().replaceAll("-", "")}`;

export type Heard = [status: DisputeStatus, cents: number, on: string];

export const heardOf = async (
  db: Client,
  org: Books,
  pi: string,
  id: string,
  steps: Heard[],
) => {
  for (const [status, cents, on] of steps) {
    await disputeTold(db, org, { stage: { pi } }, { status, cents, on, id });
  }
};

export const holding = (
  fund: string,
  name: JsonObject,
  { owed, liability = 0 }: { owed: number; liability?: number },
) => [
  carried(BANK, fund, 20_000),
  carried(DISPUTED, fund, owed, name),
  ...(liability > 0 ? [carried(HELD, fund, -liability, name)] : []),
  carried(NET_ASSETS, fund, liability - owed - 20_000),
];

export async function disputeHeld(
  db: Client,
  {
    cents = 10_000,
    owed = cents,
    liability = 0,
    before = [["needs_response", cents, BEFORE]],
    lines,
    carriedFor,
  }: {
    cents?: number;
    owed?: number;
    liability?: number;
    before?: Heard[];
    lines?: (org: Books) => Line[] | Promise<Line[]>;
    carriedFor?: (
      org: Books,
      gift: string,
    ) => JsonObject[] | Promise<JsonObject[]>;
  } = {},
) {
  const id = disputeId();

  const { org, gift } = await booksWithAnOpening(
    db,
    async (books, posted) => {
      await heardOf(db, books, await paymentOf(db, posted), id, before);

      return carriedFor === undefined
        ? holding(books.fund, { gift_id: posted }, { owed, liability })
        : await carriedFor(books, posted);
    },
    lines,
  );

  return { org, gift, id };
}

export async function booksOpenedWith<Made>(
  db: Client,
  prepared: (org: Books) => Promise<Made & { lines: JsonObject[] }>,
  { mapped = false }: { mapped?: boolean } = {},
) {
  const org = await effectsKit(db).books({ confirmed: false, ready: true });
  await grantAllEntities(db, org.admin);
  await saved(db, org, []);
  await confirmNativePolicy(db, org, {
    opening_restriction_evidence: "accountant_schedule",
  });

  if (mapped) {
    await mapFunds(db, org);
  }

  const made = await prepared(org);
  await saved(db, org, made.lines, {
    answers: opensIn(OPENING_DAY),
    attested: true,
  });
  await opened(db, org);

  if (!mapped) {
    await mapFunds(db, org);
  }

  await confirmCorrections(db, org, FIRST_OPEN);

  return { org, ...made };
}

export async function askedFor(db: Client, org: Books, name: JsonObject) {
  const preparation = await saved(db, org, [], {
    answers: opensIn(OPENING_DAY),
  });

  const asked = rowsIn((await packageAt(db, org, preparation)).findings).filter(
    ({ reason }) => reason === "dispute_not_carried",
  );

  return asked.flatMap((finding) => {
    const fund = readText(finding.fund_id);
    const amount = readInteger(finding.amount);

    return [
      carried(DISPUTED, fund, amount, name),
      carried(NET_ASSETS, fund, -amount),
    ];
  });
}

async function immutable(db: Client, how: "DISABLE" | "ENABLE ALWAYS") {
  await db.query(
    `ALTER TABLE private.gift_dispute_steps ${how} TRIGGER gift_dispute_steps_no_mutate`,
  );
  await db.query(
    `ALTER TABLE public.posted_gift_entries ${how} TRIGGER posted_gift_entries_no_mutate`,
  );
}

export async function stepHeardAfterTheApproval(
  db: Client,
  org: Books,
  id: string,
  later = "1 millisecond",
) {
  const at = await approvedAt(db, org.tenant);
  await role(db, null);
  await settle(db);
  await immutable(db, "DISABLE");
  await db.query(
    `UPDATE private.gift_dispute_steps AS s
        SET recorded_at = $2::timestamptz + $3::interval
       FROM public.gift_disputes AS d
      WHERE d.id = s.gift_dispute_id AND d.dispute_id = $1
        AND s.step = (SELECT max(o.step) FROM private.gift_dispute_steps AS o
                       WHERE o.gift_dispute_id = d.id)`,
    [id, at, later],
  );
  await db.query(
    `UPDATE public.posted_gift_entries
        SET created_at = $2::timestamptz + $3::interval
      WHERE split_part(source_key, '/', 1) = $1
        AND entry_number = (SELECT max(entry_number) FROM public.posted_gift_entries
                             WHERE split_part(source_key, '/', 1) = $1)`,
    [id, at, later],
  );
  await immutable(db, "ENABLE ALWAYS");
}

export async function messageHeardAfterTheApproval(
  db: Client,
  org: Books,
  id: string,
) {
  const at = await approvedAt(db, org.tenant);

  await db.query(
    `UPDATE public.stripe_connect_events
        SET received_at = $2::timestamptz + interval '1 millisecond'
      WHERE id = (SELECT e.id FROM public.stripe_connect_events AS e
                   WHERE e.raw_payload #>> '{data,object,id}' = $1
                   ORDER BY e.event_created_at, e.id
                   OFFSET 1 LIMIT 1)`,
    [id, at],
  );
}

export async function bookFaults(db: Client, org: Books) {
  await role(db, null);

  const { rows } = await db.query(
    `SELECT max(preparation)::int AS preparation FROM private.accounting_native_decisions
      WHERE tenant_id = $1 AND legal_entity_id = $2 AND outcome = 'approved'`,
    [org.tenant, org.entity],
  );

  return await faultsIn(db, org, Number(readRow(rows[0]).preparation));
}

export async function releasedInTheFirstOpenMonth(db: Client, org: Books) {
  const waiting = listOf((await refundReview(db, org)).refunds);

  return await releaseRefunds(db, org, {
    p_refunds: waiting.map((refund) => ({
      refund_id: readText(refund.refund_id),
      treatment: "first_open_month",
    })),
  });
}
