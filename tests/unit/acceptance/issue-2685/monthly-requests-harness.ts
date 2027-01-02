import { randomUUID } from "node:crypto";

import type { Database } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import type { Client } from "pg";
import { expect } from "vitest";

import { listContributionNeedsAttention } from "../../../../packages/api/src/admin/mission-control-tasks/store";
import type { RecurringProviderAnswer } from "../../../../packages/api/src/donate/recurring-contract";
import { readInteger, readRow, readText } from "../issue-2681/postgres-result";
import {
  asCaller,
  outcomeOf,
  requiredFixture,
} from "../issue-2681/wp8a-rest1-harness";
import type { Staff } from "../issue-2681/wp8a-rest1-harness";
import {
  claim,
  invoiceEvent,
  invoiceFor,
  lastAttempt,
  report,
  rowsOf,
} from "./al813-skip-harness";
import type { Gift } from "./al813-skip-harness";

export const UNKNOWN = {
  result: "unknown",
  errorCode: "stripe_unconfirmed",
} as const;

export const NOT_PERFORMED = {
  result: "not_performed",
  errorCode: "setup_unavailable",
} as const;

function orderAndLimit(asked: URLSearchParams) {
  const order = asked.get("order") ?? "";
  const limit = Number(asked.get("limit"));

  expect(order).toMatch(/^[a-z_]+\.(asc|desc)(,[a-z_]+\.(asc|desc))*$/);
  expect(limit).toBeGreaterThan(0);

  return `ORDER BY ${order.replaceAll(".", " ")} LIMIT ${limit}`;
}

export async function listAttention(db: Client, who: Staff) {
  const sessionClient = createClient<Database>("http://127.0.0.1", "fixture", {
    accessToken: async () => null,
    global: {
      fetch: async (url) => {
        const asked = new URL(new Request(url).url);

        if (
          !asked.pathname.endsWith("/mission_control_attention_items") ||
          asked.searchParams.get("issue_type") === "eq.receipt_answer_missing"
        ) {
          return Response.json([]);
        }

        const result = await asCaller(
          db,
          who,
          `SELECT id, task_id, issue_type, urgency, status, summary, dedupe_key,
                    first_seen_at::text, last_seen_at::text, details
               FROM public.mission_control_attention_items
              WHERE tenant_id=$1 AND status='open'
              ${orderAndLimit(asked.searchParams)}`,
          [who.tenant],
        );

        expect(result.ok, result.message).toBe(true);

        return Response.json(result.rows);
      },
    },
  });

  return await listContributionNeedsAttention({
    sessionClient,
    tenantId: who.tenant,
  });
}

export async function readAttention(db: Client, who: Staff) {
  return (await listAttention(db, who)).items;
}

export async function donorStops(db: Client, gift: Gift, revision = 1) {
  return readText(
    outcomeOf(
      await asCaller(
        db,
        gift.donor,
        "SELECT public.cancel_recurring($1,$2,$3,$4) AS r",
        [gift.side.tenant, gift.group, revision, randomUUID()],
      ),
    ).op_id,
  );
}

export async function staffStops(
  db: Client,
  who: Staff,
  gift: Gift,
  revision = 1,
) {
  return outcomeOf(
    await asCaller(
      db,
      who,
      "SELECT public.cancel_recurring_staff($1,$2,$3,$4,$5) AS r",
      [who.tenant, gift.group, "Requested by phone", revision, randomUUID()],
    ),
  );
}

export async function changeAmount(
  db: Client,
  gift: Gift,
  line: number,
  revision = 1,
) {
  return readText(
    outcomeOf(
      await asCaller(
        db,
        gift.donor,
        "SELECT public.change_recurring_amount($1,$2,$3,$4,$5,$6,$7) AS r",
        [
          gift.side.tenant,
          gift.group,
          requiredFixture(gift.lines[line]).id,
          5000 + revision,
          0,
          revision,
          randomUUID(),
        ],
      ),
    ).op_id,
  );
}

export async function changeCard(db: Client, gift: Gift, revision = 1) {
  const setup = readText(
    outcomeOf(
      await asCaller(
        db,
        gift.donor,
        "SELECT public.prepare_recurring_pm_setup($1,$2,$3) AS r",
        [gift.side.tenant, gift.group, revision],
      ),
    ).setup_id,
  );

  outcomeOf(
    await asCaller(
      db,
      gift.donor,
      "SELECT public.attach_recurring_setup($1,$2,$3) AS r",
      [gift.side.tenant, setup, "seti_Unconfirmed"],
    ),
  );

  return readText(
    outcomeOf(
      await asCaller(
        db,
        gift.donor,
        "SELECT public.set_recurring_pm($1,$2,$3,$4,$5,$6,$7) AS r",
        [
          gift.side.tenant,
          gift.group,
          setup,
          "pm_Replacement",
          JSON.stringify({
            brand: "visa",
            last4: "4242",
            exp_month: 5,
            exp_year: 2031,
            setup_intent_id: "seti_Unconfirmed",
          }),
          revision,
          randomUUID(),
        ],
      ),
    ).op_id,
  );
}

export async function startRequest(db: Client, gift: Gift) {
  await rowsOf(
    db,
    "UPDATE public.recurring_execution_legs SET sub_id=NULL, p_status=NULL WHERE id=$1",
    [gift.leg],
  );

  const [row] = await rowsOf(
    db,
    `INSERT INTO public.recurring_provider_ops
      (tenant_id,group_id,cohort_id,cohort_seq,binding_id,provider_account_id,livemode,request_kind,
       idem_key,req_params,req_digest,status,attempts,max_attempts,next_at,unknown_out)
     VALUES ($1,$2,$3,1,$4,$5,false,'create_subscription','rec:'||$2::uuid||':create','{}',repeat('c',64),
             'queued',0,8,now(),false) RETURNING id`,
    [
      gift.side.tenant,
      gift.group,
      gift.cohort,
      gift.side.binding,
      gift.side.account,
    ],
  );

  return readText(readRow(row).id);
}

export async function failedPayment(db: Client, gift: Gift) {
  const invoice = invoiceFor(gift, gift.next);
  await invoiceEvent(db, gift, "payment_failed", invoice);

  const [row] = await rowsOf(
    db,
    "SELECT id FROM public.recurring_provider_ops WHERE cohort_id=$1 AND request_kind='disable_invoice_auto_advance'",
    [gift.cohort],
  );

  return { invoice, op: readText(readRow(row).id) };
}

export async function endAttempts(
  db: Client,
  op: string,
  answer: RecurringProviderAnswer,
) {
  await lastAttempt(db, op, false);
  const claimed = await claim(db, op);

  return await report(db, op, readInteger(claimed.attempt), answer);
}
