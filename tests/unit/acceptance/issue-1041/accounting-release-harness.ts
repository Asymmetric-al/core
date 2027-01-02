import { randomUUID } from "node:crypto";

import type { Database, JsonObject } from "@asym/database/types";
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";

import { createAccountingOperationsService } from "../../../../packages/api/src/admin/accounting/service";
import { rpcFetch } from "../../packages/api/admin/organization-funds-fixture";
import {
  readInteger,
  readRow,
  readRows,
  readText,
} from "../issue-2681/postgres-result";
import { asCaller, pidOf, role } from "../issue-2681/wp8a-rest2a-harness";
import type { Line, Staff } from "../issue-2681/wp8a-rest2a-harness";
import { booksSince, month } from "../issue-3702/accounting-periods-harness";
import { callerOf, grantAllEntities } from "./accounting-doorway-harness";
import { effectsKit } from "./accounting-effects-harness";
import type { Books } from "./accounting-effects-harness";

export const RELEASES = "private.accounting_releases";

export const RELEASE_GIFTS = "private.accounting_release_gifts";

export const EVIDENCE = "private.accounting_evidence_artifacts";

export const TABLES = [RELEASES, RELEASE_GIFTS, EVIDENCE] as const;

const ARGUMENTS = {
  read_accounting_release_review: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_period_start",
    "p_after_posted_gift_id",
  ],
  create_accounting_release: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_posted_gift_ids",
    "p_review_sha256",
    "p_reason",
    "p_command_id",
    "p_correlation_id",
    "p_refunds",
    "p_costs",
    "p_payouts",
  ],
  read_accounting_refund_review: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_period_start",
    "p_after_refund_id",
    "p_refunds",
  ],
  read_accounting_cost_review: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_month_start",
    "p_after_cost_id",
    "p_treatment",
  ],
  read_accounting_payout_review: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_month_start",
    "p_after_fact_id",
    "p_treatment",
  ],
  read_accounting_releases: [
    "p_tenant_id",
    "p_legal_entity_id",
    "p_before_sequence",
  ],
  read_accounting_release: ["p_tenant_id", "p_legal_entity_id", "p_release_id"],
} as const;

type ReleaseCall = keyof typeof ARGUMENTS;

export const RELEASE_CALLS = [
  "read_accounting_release_review",
  "create_accounting_release",
  "read_accounting_refund_review",
  "read_accounting_cost_review",
  "read_accounting_payout_review",
  "read_accounting_releases",
  "read_accounting_release",
] as const satisfies readonly ReleaseCall[];

const OPTIONAL = new Set<string>(["p_refunds", "p_costs", "p_payouts"]);

const isReleaseCall = (name: string): name is ReleaseCall => name in ARGUMENTS;

export async function callReleases(
  db: Client,
  who: Staff,
  name: string,
  args: JsonObject,
) {
  if (!isReleaseCall(name)) {
    throw new Error(`Unexpected call ${name}`);
  }

  const named = ARGUMENTS[name].filter(
    (argument) => !OPTIONAL.has(argument) || argument in args,
  );

  if (Object.keys(args).toSorted().join(",") !== named.toSorted().join(",")) {
    throw new Error(`Unexpected arguments for ${name}`);
  }

  const answer = await asCaller(
    db,
    who,
    `SELECT public.${name}(${named
      .map((argument, index) => `${argument} => $${index + 1}`)
      .join(", ")}) AS r`,
    named.map((argument) => {
      const value = args[argument] ?? null;

      return OPTIONAL.has(argument) && value !== null
        ? JSON.stringify(value)
        : value;
    }),
  );

  return answer.ok
    ? { data: answer.rows[0]?.r ?? null, error: null }
    : {
        data: null,
        error: {
          code: answer.code ?? null,
          message: answer.message ?? null,
          hint: answer.hint ?? null,
          details: null,
        },
      };
}

export function releasesServiceFor(db: Client, who: Staff) {
  return createAccountingOperationsService(
    { tenantId: who.tenant, correlationId: randomUUID() },
    createClient<Database>("http://database.test", "fixture", {
      auth: { persistSession: false, autoRefreshToken: false },
      global: {
        headers: {
          "x-asym-tenant": who.tenant,
          "x-asym-assignment": who.assignment,
        },
        fetch: rpcFetch(
          callerOf(who, "finance"),
          async (name, args) => await callReleases(db, who, name, args),
        ),
      },
    }),
  );
}

export const inMonth = (offset: number, day = 10) => {
  const start = month(offset);

  return (
    Date.parse(
      `${start.slice(0, 8)}${String(day).padStart(2, "0")}T12:00:00Z`,
    ) / 1000
  );
};

export async function mapFunds(db: Client, org: Books) {
  const answer = await asCaller(
    db,
    org.finance,
    "SELECT public.activate_accounting_fund_mapping($1, $2, 0, '[]'::jsonb, NULL, $3, $4) AS r",
    [org.tenant, org.entity, randomUUID(), randomUUID()],
  );

  if (!answer.ok || readRow(answer.rows[0]?.r).outcome !== "applied") {
    throw new Error("Expected the first mapping to be activated");
  }
}

export async function keptBooks(
  db: Client,
  { mapped = true, ready = true }: { mapped?: boolean; ready?: boolean } = {},
): Promise<Books> {
  const org = await effectsKit(db).books({ confirmed: false, ready });
  await grantAllEntities(db, org.admin);
  await booksSince(db, 3, org);

  if (mapped) {
    await mapFunds(db, org);
  }

  return org;
}

export const giftIn = async (
  db: Client,
  org: Books,
  offset: number,
  lines: Line[] = [{ amount: 5000 }],
  day = 10,
) => await effectsKit(db, () => inMonth(offset, day)).gift(org, lines);

export const reviewOf = async (
  db: Client,
  org: Books,
  periodStart: string | null = null,
  after: string | null = null,
  who = org.finance,
) => {
  const { data, error } = await callReleases(
    db,
    who,
    "read_accounting_release_review",
    {
      p_tenant_id: org.tenant,
      p_legal_entity_id: org.entity,
      p_period_start: periodStart,
      p_after_posted_gift_id: after,
    },
  );

  if (error) {
    throw new Error(`${error.code} ${error.message}`);
  }

  return readRow(data);
};

export const listOf = (value: unknown) =>
  readRows(Array.isArray(value) ? value : []);

export const included = (review: ReturnType<typeof readRow>) =>
  listOf(review.gifts)
    .filter(({ state }) => state === "in")
    .map((gift) => readText(gift.posted_gift_id));

export const releasing = (
  org: Books,
  review: ReturnType<typeof readRow>,
  extra: JsonObject = {},
): JsonObject => ({
  p_tenant_id: org.tenant,
  p_legal_entity_id: org.entity,
  p_posted_gift_ids: included(review),
  p_review_sha256: readText(review.review_sha256),
  p_reason: "The gifts of the month are checked.",
  p_command_id: randomUUID(),
  p_correlation_id: randomUUID(),
  ...extra,
});

export async function release(
  db: Client,
  org: Books,
  args: JsonObject,
  who = org.finance,
) {
  const { data, error } = await callReleases(
    db,
    who,
    "create_accounting_release",
    args,
  );

  return error ? { error: error.code } : readRow(data);
}

export async function settle(db: Client) {
  await role(db, null);
  await db.query("SET CONSTRAINTS ALL IMMEDIATE");
  await db.query("SET CONSTRAINTS ALL DEFERRED");
}

export async function storedReleases(db: Client, tenant: string) {
  await role(db, null);

  const row = readRow(
    (
      await db.query(
        `SELECT (SELECT count(*)::int FROM ${RELEASES} WHERE tenant_id = $1) AS releases,
                (SELECT count(*)::int FROM ${RELEASE_GIFTS} WHERE tenant_id = $1) AS gifts,
                (SELECT count(*)::int FROM ${EVIDENCE} WHERE tenant_id = $1) AS evidence,
                (SELECT count(*)::int FROM private.accounting_posting_intents WHERE tenant_id = $1) AS intents,
                (SELECT count(*)::int FROM private.accounting_entries WHERE tenant_id = $1) AS entries,
                (SELECT count(*)::int FROM public.audit_logs
                  WHERE tenant_id = $1 AND action = 'accounting_release_created') AS audits`,
        [tenant],
      )
    ).rows[0],
  );

  return {
    releases: readInteger(row.releases),
    gifts: readInteger(row.gifts),
    evidence: readInteger(row.evidence),
    intents: readInteger(row.intents),
    entries: readInteger(row.entries),
    audits: readInteger(row.audits),
  };
}

export const NOTHING = {
  releases: 0,
  gifts: 0,
  evidence: 0,
  intents: 0,
  entries: 0,
  audits: 0,
};

export async function withTwoReleaseSessions(
  db: Client,
  url: string,
  run: (sessions: {
    org: Books;
    gifts: string[];
    s1: Client;
    s2: Client;
    pid1: number;
    pid2: number;
  }) => Promise<void>,
) {
  const s1 = new Client({ connectionString: url });
  const s2 = new Client({ connectionString: url });
  await Promise.all([s1.connect(), s2.connect()]);

  try {
    await db.query("BEGIN");
    const org = await keptBooks(db);

    const gifts = [
      await giftIn(db, org, -1, [{ amount: 5000 }], 5),
      await giftIn(db, org, -1, [{ amount: 7000 }], 6),
    ];

    await role(db, null);
    await db.query("COMMIT");
    await s1.query("BEGIN");
    await s2.query("BEGIN");
    await run({
      org,
      gifts,
      s1,
      s2,
      pid1: await pidOf(s1),
      pid2: await pidOf(s2),
    });
  } finally {
    await Promise.all([s1.end(), s2.end()]);
  }
}
