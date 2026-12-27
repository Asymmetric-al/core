import {
  isBoolean,
  isNumber,
  isObject,
  isString,
} from "../../helpers/workflow-values";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { Client } from "pg";
import type { QueryConfig } from "pg";
import { afterAll, beforeAll, describe, expect, it, test } from "vitest";

import { fixtureSessionId } from "../shared/provider-session";
import {
  ADMIN_URL,
  IN_MIGRATE_JOB,
  asCaller,
  attempt,
  claim,
  claimEvent,
  feeFund,
  giftIntake,
  giftOf,
  inTx,
  pay,
  person,
  role,
  seedTwoTenants,
  staff,
  storeEvent,
  uniqueEmail,
  worker,
} from "./wp8a-rest1-harness";
import type { Side, Staff } from "./wp8a-rest1-harness";
import {
  readCommand,
  readInteger,
  readPostedLines,
  readRow,
  readRowId,
  readText,
} from "./postgres-result";

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) {
    throw new TypeError("Missing required fixture value");
  }

  return value;
}

const BASE_MIGRATION =
  "supabase/migrations/20270189010000_al2681_giving_report_aggregate.sql";

const MIGRATION =
  "supabase/migrations/20270195010000_al2681_giving_report_export_members.sql";

const REPORT = "public.staff_giving_report(text,date,date,jsonb,text,integer)";
const POPULATION = "private.giving_report_population(uuid,date,date)";

const REQUEST = "private.giving_report_request(text,date,date,jsonb,integer)";

const MEMBERS =
  "public.staff_giving_report_members(text,text,text,date,date,jsonb,text,uuid,integer)";

const ROWS =
  "private.giving_report_rows(uuid,text,date,date,text,boolean,boolean,boolean)";

const BALANCE =
  "public.posted_gifts_lines_balance, public.posted_gift_lines_balance";

const INSPECTED = [
  "private.legacy_split_share(bigint,numeric[],boolean[])",
  "private.legacy_gift_worker_view(uuid,uuid,uuid)",
  "private.refund_fee_balance(uuid,uuid)",
  "public.posted_gift_effective_lines_for_staff(uuid,uuid,uuid,date,date)",
  "public.posted_gift_anonymity_for_staff(uuid[])",
  "public.crm_missionary_labels(uuid,uuid[])",
];

const MARCH = ["2026-03-01", "2026-04-01"] as const;

const migrationText = (file: string) => readFileSync(file, "utf-8");

const downBody = (file: string) =>
  /^-- Down begins\n-- BEGIN;\n([\s\S]+?)\n-- COMMIT;\n-- Down ends$/m
    .exec(migrationText(file))?.[1]
    ?.replaceAll(/^-- ?/gm, "");

const upBody = (file: string) =>
  migrationText(file)
    .replace(/^[\s\S]*?^BEGIN;\n/m, "")
    .replace(/^COMMIT;\s*$/m, "");

type ReportFilters = { fundKind?: string; purpose?: string; search?: string };

type ReportInput =
  | ReportFilters
  | { dateFrom: string }
  | { unknown: true }
  | { search: number };

const reportRow = z.looseObject({
  group_id: z.string(),
  currency: z.string().nullable(),
  label: z.string(),
  status: z.string().nullable(),
  fund_kind: z.string().nullable(),
  resolved: z.boolean(),
  amount_cents: z.number(),
  designated_cents: z.number(),
  fee_cover_cents: z.number(),
  given_cents: z.number(),
  gift_count: z.number(),
  donor_count: z.number(),
  last_gift_at: z.string(),
});

const exportRow = reportRow.extend({
  group_id: z.string().nullable(),
  label: z.string().nullable(),
  identity_withheld: z.boolean(),
});

const reportEnvelope = z.looseObject({
  slice: z.string(),
  purpose: z.string(),
  rows: z.array(reportRow),
  next_key: z.string().nullable(),
  totals: z.looseObject({
    slice: z.array(
      z.looseObject({
        currency: z.string().nullable(),
        amount_cents: z.number(),
        distinct_gift_count: z.number(),
        distinct_donor_count: z.number(),
      }),
    ),
    organization: z.array(
      z.looseObject({
        currency: z.string().nullable(),
        designated_cents: z.number(),
        fee_cover_cents: z.number(),
        given_cents: z.number(),
        gift_count: z.number(),
      }),
    ),
  }),
  completeness: z.looseObject({
    complete: z.boolean(),
    population_gift_count: z.number(),
    unresolved_reference_count: z.number(),
  }),
});

const exportEnvelope = reportEnvelope.extend({ rows: z.array(exportRow) });

const memberSchema = z.looseObject({
  source: z.enum(["legacy", "posted"]),
  gift_id: z.string(),
  donation_id: z.string().nullable(),
  canonical_date: z.string(),
  currency: z.string().nullable(),
  amount_cents: z.number(),
});

type Member = z.infer<typeof memberSchema>;

type Row = z.infer<typeof reportRow>;

type ExportRow = z.infer<typeof exportRow>;

type Envelope = z.infer<typeof reportEnvelope>;

type ExportEnvelope = z.infer<typeof exportEnvelope>;

type Line = { amount: number; fund?: string; fee?: boolean };

type Posted = { id: string; lines: string[] };

type Figure = [string, string | null, number, number, number, number, number];

const figures = (env: Envelope): Figure[] =>
  env.rows.map((r) => [
    r.group_id,
    r.currency,
    r.designated_cents,
    r.fee_cover_cents,
    r.given_cents,
    r.gift_count,
    r.donor_count,
  ]);

const amounts = (env: Envelope) =>
  Object.fromEntries(env.rows.map((r) => [r.group_id, r.amount_cents]));

function pageGuard(label: string, expectedRows: number, take: number) {
  const most = Math.ceil(expectedRows / take) + 1;
  const seen = new Set<string>();
  let rounds = 0;

  return (cursor: unknown) => {
    rounds += 1;
    expect(
      rounds,
      `${label}: ${expectedRows} rows at ${take} a page take at most ${most} pages`,
    ).toBeLessThanOrEqual(most);

    if (cursor === null) {
      return;
    }

    const key = JSON.stringify(cursor);
    expect(
      seen.has(key),
      `${label}: page key ${key} came back, so the walk would never end`,
    ).toBe(false);
    seen.add(key);
  };
}

function reportFieldType(value: unknown) {
  if (value === null) {
    return "null";
  }

  if (isObject(value)) {
    return "object";
  }

  if (isNumber(value)) {
    return "number";
  }

  if (isString(value)) {
    return "string";
  }

  if (isBoolean(value)) {
    return "boolean";
  }

  throw new TypeError("Expected a JSON field in the giving report");
}

function numbersIn(value: unknown): number[] {
  if (isNumber(value)) {
    return [value];
  }

  if (isObject(value)) {
    return Object.values(value).flatMap(numbersIn);
  }

  return [];
}

type PlanNode = {
  "Node Type": string;
  "Relation Name"?: string;
  "Index Name"?: string;
  "Index Cond"?: string;
  "Recheck Cond"?: string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  "Rows Removed by Index Recheck"?: number;
  "Shared Hit Blocks"?: number;
  Filter?: string;
  Plans?: PlanNode[];
};

const planNode: z.ZodType<PlanNode> = z.lazy(() =>
  z.looseObject({
    "Node Type": z.string(),
    "Relation Name": z.string().optional(),
    "Index Name": z.string().optional(),
    "Index Cond": z.string().optional(),
    "Recheck Cond": z.string().optional(),
    "Actual Rows": z.number(),
    "Actual Loops": z.number(),
    "Rows Removed by Filter": z.number().optional(),
    "Rows Removed by Index Recheck": z.number().optional(),
    "Shared Hit Blocks": z.number().optional(),
    Filter: z.string().optional(),
    Plans: z.array(planNode).optional(),
  }),
);

function loggedPlan(message: string) {
  const logged = readRow(JSON.parse(message.slice(message.indexOf("{"))));

  return {
    text: readText(logged["Query Text"]),
    plan: planNode.parse(logged.Plan),
  };
}

const flattenPlan = (node: PlanNode): PlanNode[] => [
  node,
  ...(node.Plans ?? []).flatMap(flattenPlan),
];

function reportPlanLevel(control: string | undefined) {
  return control === "1" ? "log" : "notice";
}

const planLevel = reportPlanLevel(process.env.CORE_GIVING_LOG_CONTROL);

function reportPlanCapture(
  query: QueryConfig<(string | null)[]>,
  expectedPostedGifts: number,
) {
  const statements: PlanNode[] = [];
  const layers: string[] = [];
  let outerPlans = 0;
  let populationPlans = 0;
  let giftDetails = 0;
  let malformed = false;

  const collect = ({ message }: { message?: string }) => {
    if (
      message &&
      !message.includes('"Query Text"') &&
      !message.includes("plan:")
    ) {
      return;
    }

    try {
      const { text, plan } = loggedPlan(message ?? "");

      const layer =
        /\bprivate\.(giving_report_(?:request|population|rows))\s*\(/.exec(
          text,
        )?.[1];

      if (text === query.text) {
        outerPlans += 1;
      } else if (layer) {
        layers.push(layer);
      } else if (
        text.includes("public.posted_gift_entries") &&
        text.includes("public.posted_gift_lines")
      ) {
        const scans = flattenPlan(plan);

        if (
          scans.some(
            (node) => node["Relation Name"] === "posted_gift_entries",
          ) &&
          scans.some((node) => node["Relation Name"] === "posted_gift_lines")
        ) {
          giftDetails += 1;
        }
      } else if (
        text.includes("public.donations") &&
        text.includes("public.posted_gifts")
      ) {
        const scans = flattenPlan(plan);

        if (
          scans.some((node) => node["Relation Name"] === "donations") &&
          scans.some((node) => node["Relation Name"] === "posted_gifts")
        ) {
          populationPlans += 1;
        }
      }

      statements.push(plan);
    } catch {
      malformed = true;
    }
  };

  const finish = () => {
    expect(malformed, `${query.name} malformed plan message`).toBe(false);
    expect(outerPlans, `${query.name} outer plans through role reset`).toBe(1);
    expect(populationPlans, `${query.name} nested gift population plans`).toBe(
      1,
    );
    expect(layers.sort(), `${query.name} report layers`).toEqual([
      "giving_report_population",
      "giving_report_request",
      "giving_report_rows",
    ]);
    expect(giftDetails, `${query.name} posted gift detail plans`).toBe(
      expectedPostedGifts,
    );

    return statements;
  };

  return { collect, finish };
}

async function preparedReportCall(
  db: Client,
  query: QueryConfig<(string | null)[]>,
  expectedPostedGifts: number,
) {
  const { collect, finish } = reportPlanCapture(query, expectedPostedGifts);

  await role(db, "authenticated");
  db.on("notice", collect);

  try {
    const { rows } = await db.query<
      { e: Envelope } | Pick<Member, "source" | "gift_id" | "amount_cents">
    >(query);

    await role(db, null);

    return { rows, statements: finish() };
  } finally {
    db.off("notice", collect);
  }
}

const indexNodes = (node: PlanNode): PlanNode[] => {
  if (
    node["Node Type"] === "Index Scan" ||
    node["Node Type"] === "Index Only Scan"
  ) {
    return [node];
  }

  if (node["Node Type"] !== "Bitmap Heap Scan") {
    return [];
  }

  const walk = (child: PlanNode): PlanNode[] => {
    if (child["Node Type"] === "Bitmap Index Scan") {
      return [child];
    }

    return child["Node Type"] === "BitmapAnd" ||
      child["Node Type"] === "BitmapOr"
      ? (child.Plans ?? []).flatMap(walk)
      : [];
  };

  return (node.Plans ?? []).flatMap(walk);
};

const indexCond = (node: PlanNode) =>
  indexNodes(node)
    .map((c) => c["Index Cond"] ?? "")
    .filter(Boolean)
    .join(" ");

const scanText = (node: PlanNode) =>
  [
    node["Index Cond"],
    node.Filter,
    node["Recheck Cond"],
    ...(node["Node Type"] === "Bitmap Heap Scan"
      ? indexNodes(node).map((c) => c["Index Cond"])
      : []),
  ]
    .filter(Boolean)
    .join(" ");

const hasIndex = (node: PlanNode, names: readonly string[]) =>
  indexNodes(node).some((c) => names.includes(c["Index Name"] ?? ""));

function planProblems(
  statements: PlanNode[],
  oneDay: boolean,
  label: string,
): string[] {
  const problems: string[] = [];
  const scans = statements.flatMap(flattenPlan);

  const byRel = (rel: string) =>
    scans.filter((s) => s["Relation Name"] === rel);

  const dated = (s: PlanNode) => {
    const t = scanText(s);

    return (
      t.includes("gift_date >= '2026-03-10'::date") &&
      t.includes("gift_date < '2026-03-11'::date")
    );
  };

  if (statements.length <= 1) {
    problems.push(`${label}: expected nested plans, got ${statements.length}`);
  }

  for (const s of scans) {
    const t = scanText(s);

    if (t.includes("gift_date") && /\$\d/.test(t)) {
      problems.push(
        `${label}: generic date parameter (${s["Node Type"]}): ${t}`,
      );
    }
  }

  if (!oneDay) {
    return problems;
  }

  const donations = byRel("donations");

  for (const s of donations) {
    const cond = indexCond(s);

    const ok =
      indexNodes(s).length > 0 &&
      /\btenant_id\b/.test(scanText(s)) &&
      (/\btenant_id\b/.test(cond) ||
        (hasIndex(s, ["donations_pkey"]) && /\bid\s*=/.test(cond)));

    if (!ok) {
      problems.push(
        `${label}: donations ${s["Node Type"]} missing org key (${cond || scanText(s)})`,
      );
    }
  }

  if (
    !donations.some(
      (s) =>
        indexNodes(s).length > 0 &&
        /\btenant_id\b/.test(indexCond(s)) &&
        indexCond(s).includes("gift_date >= '2026-03-10'::date") &&
        indexCond(s).includes("gift_date < '2026-03-11'::date") &&
        dated(s),
    )
  ) {
    problems.push(
      `${label}: donations missing keyed org-and-date scan with both date bounds in its index condition`,
    );
  }

  const heads = byRel("posted_gifts");

  for (const s of heads) {
    const cond = indexCond(s);

    const ok =
      indexNodes(s).length > 0 &&
      /\btenant_id\b/.test(scanText(s)) &&
      (/\btenant_id\b/.test(cond) ||
        (hasIndex(s, ["posted_gifts_pkey"]) && /\bid\s*=/.test(cond)));

    if (!ok) {
      problems.push(
        `${label}: posted_gifts ${s["Node Type"]} missing org key (${cond || scanText(s)})`,
      );
    }
  }

  if (
    !heads.some(
      (s) =>
        hasIndex(s, [
          "posted_gifts_tenant_gift_date_idx",
          "posted_gifts_report_idx",
        ]) &&
        /\btenant_id\b/.test(indexCond(s)) &&
        indexCond(s).includes("gift_date >= '2026-03-10'::date") &&
        indexCond(s).includes("gift_date < '2026-03-11'::date") &&
        dated(s),
    )
  ) {
    problems.push(
      `${label}: posted_gifts missing scan of an index on organization and gift date with the org and both date bounds in its index condition`,
    );
  }

  const lines = byRel("posted_gift_lines");

  if (lines.length === 0) {
    problems.push(`${label}: missing posted_gift_lines scans`);
  }

  let hasGiftLineIndex = false;

  for (const s of lines) {
    const cond = indexCond(s);
    const text = scanText(s);

    const keyed =
      indexNodes(s).length > 0 &&
      /\btenant_id\b/.test(cond) &&
      /\bposted_gift_id\b/.test(cond);

    const pkey =
      indexNodes(s).length > 0 &&
      hasIndex(s, [
        "posted_gift_lines_pkey",
        "posted_gift_lines_tenant_id_id_key",
      ]) &&
      /\bid\s*=/.test(cond) &&
      /\btenant_id\b/.test(text) &&
      /\bposted_gift_id\b/.test(text);

    if (keyed) {
      hasGiftLineIndex = true;
    } else if (!pkey) {
      problems.push(
        `${label}: posted_gift_lines ${s["Node Type"]} missing org-and-gift key (${cond || text})`,
      );
    }
  }

  if (lines.length > 0 && !hasGiftLineIndex) {
    problems.push(
      `${label}: posted_gift_lines missing scan keyed by tenant_id and posted_gift_id`,
    );
  }

  const entries = byRel("posted_gift_entries");

  if (entries.length === 0) {
    problems.push(`${label}: missing posted_gift_entries scans`);
  }

  for (const s of entries) {
    const cond = indexCond(s);

    if (
      indexNodes(s).length === 0 ||
      !/\btenant_id\b/.test(cond) ||
      !/\bposted_gift_id\b/.test(cond)
    ) {
      problems.push(
        `${label}: posted_gift_entries ${s["Node Type"]} missing org-and-gift key (${cond || scanText(s)})`,
      );
    }
  }

  return problems;
}

const ONE_DAY_OWN_ROWS = {
  donations: 1,
  posted_gifts: 1,
  posted_gift_lines: 2,
  posted_gift_entries: 1,
  contribution_adjustments: 0,
} as const;

const ONE_DAY_READS =
  "each scan of a one-day call reads only that day's own rows, however many gifts other organizations and other days hold";

const examinedPerLoop = (node: PlanNode) =>
  node["Actual Rows"] +
  (node["Rows Removed by Filter"] ?? 0) +
  (node["Rows Removed by Index Recheck"] ?? 0);

function examinedProblems(statements: PlanNode[], label: string): string[] {
  const scans = statements.flatMap(flattenPlan);

  return Object.entries(ONE_DAY_OWN_ROWS).flatMap(([relation, own]) => {
    const read = scans.filter((s) => s["Relation Name"] === relation);

    if (read.length === 0) {
      return [`${label}: ${relation} was never read`];
    }

    return read.flatMap((s) =>
      examinedPerLoop(s) > own ||
      s["Actual Loops"] > ONE_DAY_OWN_ROWS.posted_gift_lines
        ? [
            `${label}: ${relation} ${s["Node Type"]} examined ${examinedPerLoop(s)} rows in each of ${s["Actual Loops"]} loops; the day holds ${own}`,
          ]
        : [],
    );
  });
}

const examinedTotals = (statements: PlanNode[]) =>
  Object.fromEntries(
    Object.keys(ONE_DAY_OWN_ROWS).map((relation) => [
      relation,
      statements
        .flatMap(flattenPlan)
        .filter((s) => s["Relation Name"] === relation)
        .reduce((sum, s) => sum + examinedPerLoop(s) * s["Actual Loops"], 0),
    ]),
  );

test("only the explicit logging control duplicates report plans in the service log", () => {
  expect(reportPlanLevel(undefined)).toBe("notice");
  expect(reportPlanLevel("0")).toBe("notice");
  expect(reportPlanLevel("1")).toBe("log");
});

test("a previous report cannot supply missing or duplicated gift plans for this call", () => {
  const query = { name: "report", text: "SELECT public.staff_giving_report()" };
  const node = { "Node Type": "Result", "Actual Rows": 1, "Actual Loops": 1 };

  const notice = (text: string, plan: PlanNode) => ({
    message: JSON.stringify({ "Query Text": text, Plan: plan }),
  });

  const outer = notice(query.text, node);

  const population = notice(
    "SELECT * FROM public.donations, public.posted_gifts",
    {
      ...node,
      Plans: ["donations", "posted_gifts"].map((relation) => ({
        ...node,
        "Relation Name": relation,
      })),
    },
  );

  const layers = [
    notice("SELECT * FROM private.giving_report_request()", node),
    notice("SELECT * FROM private.giving_report_population()", node),
    notice("SELECT * FROM private.giving_report_rows()", node),
  ];

  const detail = notice(
    "SELECT * FROM public.posted_gift_lines, public.posted_gift_entries",
    {
      ...node,
      Plans: ["posted_gift_lines", "posted_gift_entries"].map((relation) => ({
        ...node,
        "Relation Name": relation,
      })),
    },
  );

  const previous = reportPlanCapture(query, 2);
  [detail, detail, population, ...layers, outer].forEach(previous.collect);
  expect(previous.finish()).toHaveLength(7);

  const current = reportPlanCapture(query, 2);
  current.collect(notice("SELECT 1", node));
  current.collect(outer);
  expect(() => current.finish()).toThrow("nested gift population");

  const repeated = reportPlanCapture(query, 2);
  repeated.collect(population);
  repeated.collect(population);
  repeated.collect(outer);
  expect(() => repeated.finish()).toThrow("nested gift population");

  const incomplete = reportPlanCapture(query, 2);
  [population, outer].forEach(incomplete.collect);
  expect(() => incomplete.finish()).toThrow("report layers");

  for (const omitted of layers) {
    const missing = reportPlanCapture(query, 2);
    const retained = layers.filter((layer) => layer !== omitted);
    [detail, detail, population, ...retained, outer].forEach(missing.collect);
    expect(() => missing.finish()).toThrow("report layers");
  }

  const partial = reportPlanCapture(query, 2);
  [detail, population, ...layers, outer].forEach(partial.collect);
  expect(() => partial.finish()).toThrow("posted gift");

  const missingScans = reportPlanCapture(query, 1);

  const emptyDetail = notice(
    "SELECT * FROM public.posted_gift_lines, public.posted_gift_entries",
    node,
  );

  [emptyDetail, population, ...layers, outer].forEach(missingScans.collect);
  expect(() => missingScans.finish()).toThrow("posted gift");
});

test.each([
  ["", SyntaxError],
  ['duration: 1 ms plan: {"Query Text":', SyntaxError],
  [
    '{"Plan":{"Node Type":"Result","Actual Rows":1,"Actual Loops":1}}',
    TypeError,
  ],
  [
    '{"Query Text":"SELECT 1","Plan":{"Node Type":"Result","Actual Loops":1}}',
    z.ZodError,
  ],
  [
    '{"Query Text":"SELECT 1","Plan":{"Node Type":"Result","Actual Rows":1}}',
    z.ZodError,
  ],
] as const)(
  "rejects an incomplete report plan message %#",
  (message, error) => {
    expect(() => loggedPlan(message)).toThrow(error);
  },
);

test.runIf(IN_MIGRATE_JOB && !ADMIN_URL)("requires the migrated database", () =>
  expect(ADMIN_URL).toBeTruthy(),
);

describe.skipIf(!ADMIN_URL)(
  "AL-2681 staff giving report aggregate over one filtered population",
  { timeout: 1_200_000 },
  () => {
    const db = new Client({ connectionString: ADMIN_URL });
    beforeAll(() => db.connect());

    afterAll(() => db.end());

    let clock = 0;

    async function call(
      who: Staff,
      slice: string,
      period: readonly [string | null, string | null],
      filters: ReportInput = {},
      after: string | null = null,
      take = 1000,
    ) {
      return await asCaller(
        db,
        who,
        "SELECT public.staff_giving_report($1, $2::date, $3::date, $4::jsonb, $5, $6) AS e",
        [slice, period[0], period[1], JSON.stringify(filters), after, take],
      );
    }

    async function report(
      who: Staff,
      slice: string,
      period: readonly [string | null, string | null] = MARCH,
      filters: ReportFilters = {},
      after: string | null = null,
      take = 1000,
    ): Promise<Envelope> {
      const result = await call(who, slice, period, filters, after, take);
      expect(result.ok, result.message).toBe(true);

      return reportEnvelope.parse(must(result.rows[0]).e);
    }

    async function donor(
      side: Side,
      name: string,
      preferences: {
        defaultAnonymousToPublic?: boolean;
        defaultAnonymousToRecipient?: boolean;
      } = {},
    ) {
      await role(db, null);
      const party = randomUUID();
      await db.query(
        "INSERT INTO public.parties (id, tenant_id, display_name) VALUES ($1, $2, $3)",
        [party, side.tenant, name],
      );

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.donors (tenant_id, party_id, name, giving_preferences)
           VALUES ($1, $2, $3, $4::jsonb) RETURNING id`,
            [side.tenant, party, name, JSON.stringify(preferences)],
          )
        ).rows[0],
      );
    }

    async function fund(
      side: Side,
      name: string,
      kind: "organization" | "project" = "project",
      workerId: string | null = null,
    ) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.funds (tenant_id, legal_entity_id, name, fund_kind, missionary_id, public_visibility)
           VALUES ($1, $2, $3, $4, $5, 'direct_link_only') RETURNING id`,
            [
              side.tenant,
              side.entity,
              name,
              workerId ? "missionary" : kind,
              workerId,
            ],
          )
        ).rows[0],
      );
    }

    async function post(
      side: Side,
      donorId: string,
      date: string,
      lines: Line[],
      options: {
        anonymous?: boolean;
        donation?: string;
        currency?: string;
      } = {},
    ): Promise<Posted> {
      await role(db, null);
      const id = randomUUID();
      const fee = await feeFund(db, side);
      const amount = lines.reduce((sum, l) => sum + l.amount, 0);

      const feeCents = lines
        .filter((l) => l.fee)
        .reduce((sum, l) => sum + l.amount, 0);

      await db.query(
        `INSERT INTO public.posted_gifts(id,tenant_id,donation_id,source_occurrence_key,posting_kind,donor_id,
           legal_entity_id,amount,fee_cover_amount_cents,currency,gift_date,is_anonymous,recorded_outside_asym,
           receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
         VALUES($1,$2,$3,$1::uuid::text,'manual',$4,$5,$6,$7,$10,$8::date,$9,false,
           'issuer_tax_id_missing','issuer_tax_id_missing','human')`,
        [
          id,
          side.tenant,
          options.donation ?? null,
          donorId,
          side.entity,
          amount,
          feeCents,
          date,
          options.anonymous ?? false,
          options.currency ?? "usd",
        ],
      );

      const { rows } = await db.query(
        `INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,
           fund_id,amount,is_fee_cover)
         SELECT $1,$2,$3,$5,a.n,a.fund,a.amount,a.fee
           FROM jsonb_to_recordset($4::jsonb) AS a(n integer,fund uuid,amount bigint,fee boolean)
         RETURNING id,line_number`,
        [
          side.tenant,
          id,
          side.entity,
          JSON.stringify(
            lines.map((l, i) => ({
              n: i + 1,
              fund: l.fee ? fee : (l.fund ?? side.fund),
              amount: l.amount,
              fee: l.fee ?? false,
            })),
          ),
          options.currency ?? "usd",
        ],
      );

      await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
      await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);

      return {
        id,
        lines: readPostedLines(rows)
          .sort((a, b) => a.line_number - b.line_number)
          .map((row) => row.id),
      };
    }

    async function entry(
      side: Side,
      gift: string,
      line: string | null | undefined,
      cents: number,
      kind = cents < 0 ? "refund_reversal" : "refund_reinstatement",
      currency = "usd",
      bookedAt?: string,
    ) {
      await role(db, null);
      clock += 1;
      await db.query(
        `INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
           currency,entry_kind,amount_delta_cents,source_key,created_at,effective_at)
         VALUES($1,$2,$3,$4,$8,$5,$6,gen_random_uuid()::text,
           COALESCE($9::timestamptz,now()+make_interval(secs=>$7)),
           COALESCE($9::timestamptz,now()+make_interval(secs=>$7)))`,
        [
          side.tenant,
          gift,
          line,
          side.entity,
          kind,
          cents,
          clock,
          currency,
          bookedAt ?? null,
        ],
      );
    }

    async function moveFund(
      side: Side,
      actor: Staff,
      gift: string,
      line: string | undefined,
      from: string,
      to: string,
      bookedAt?: string,
    ) {
      await role(db, null);
      await db.query(
        `INSERT INTO public.posted_gift_successors(tenant_id,posted_gift_id,revision,previous_id,command_id,
           command_digest,action,posted_gift_line_id,previous_fund_id,fund_id,reason,actor_user_id,actor_assignment_id,created_at)
         SELECT $1::uuid,$2::uuid,COALESCE(max(s.revision),0)+1,(array_agg(s.id ORDER BY s.revision DESC))[1],
           gen_random_uuid(),decode(repeat('03',32),'hex'),'fund_correction',$3::uuid,$4::uuid,$5::uuid,
           'Giving report fixture',$6::uuid,$7::uuid,COALESCE($8::timestamptz,clock_timestamp())
           FROM public.posted_gift_successors AS s WHERE s.tenant_id=$1 AND s.posted_gift_id=$2`,
        [
          side.tenant,
          gift,
          line,
          from,
          to,
          actor.user,
          actor.assignment,
          bookedAt ?? null,
        ],
      );
    }

    async function legacy(
      side: Side,
      donorId: string | null,
      amount: number,
      options: {
        date?: string | null;
        createdAt?: string;
        status?: string;
        currency?: string;
        refund?: number;
        fund?: string | null;
        anonymous?: boolean;
      } = {},
    ) {
      await role(db, null);

      return readRowId(
        (
          await db.query(
            `INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status, gift_date, refund_amount,
             fund_id, intake_format, is_anonymous, created_at)
           VALUES ($1, $2, $3, $4, $5, $6::date, $7, $8, 'legacy_header', $9, COALESCE($10::timestamptz, now()))
           RETURNING id`,
            [
              side.tenant,
              donorId,
              amount,
              options.currency ?? "usd",
              options.status ?? "completed",
              options.date === undefined ? "2026-03-15" : options.date,
              options.refund ?? 0,
              options.fund === undefined ? side.fund : options.fund,
              options.anonymous ?? null,
              options.createdAt ?? null,
            ],
          )
        ).rows[0],
      );
    }

    async function correct(
      side: Side,
      donation: string,
      values: {
        amountCents?: number;
        currency?: string;
        paymentStatus?: string;
        fundId?: string;
        missionaryId?: string;
        designationLines?: { amountCents: number; fundId: string }[];
      },
      status = "applied",
      bookedAt?: string,
    ) {
      await role(db, null);
      clock += 1;
      await db.query(
        `INSERT INTO public.contribution_adjustments (tenant_id, donation_id, adjustment_type, status,
           effective_values, reason, source_surface, created_at)
         VALUES ($1, $2, 'correction', $3, $4::jsonb, 'Giving report fixture', 'api',
           COALESCE($6::timestamptz, now() + make_interval(secs => $5)))`,
        [
          side.tenant,
          donation,
          status,
          JSON.stringify(values),
          clock,
          bookedAt ?? null,
        ],
      );
    }

    async function tenantAdmin(side: Side): Promise<Staff> {
      await role(db, null);
      const user = randomUUID();
      await db.query(
        "INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())",
        [user, uniqueEmail("reportadmin")],
      );

      const assignment = readRowId(
        (
          await db.query(
            `INSERT INTO authz.memberships (user_id, tenant_id, role, staff_role, is_active, is_tenant_admin)
           VALUES ($1, $2, 'staff', 'development', true, true) RETURNING id`,
            [user, side.tenant],
          )
        ).rows[0],
      );

      return { user, assignment, tenant: side.tenant };
    }

    async function member(side: Side, kind: "donor" | "missionary") {
      const actor = await person(db, side, {
        link: true,
        donor: kind === "donor",
        worker: kind === "missionary",
      });

      const { rows } = await db.query(
        "INSERT INTO authz.memberships(tenant_id,user_id,role) VALUES($1,$2,$3) RETURNING id",
        [side.tenant, actor.user, kind],
      );

      const caller: Staff = {
        user: actor.user,
        tenant: side.tenant,
        assignment: readRowId(rows[0]),
      };

      return caller;
    }

    async function fnState(signature: string) {
      return (
        await db.query<{
          definition: string;
          provolatile: string;
          proparallel: string;
          prosecdef: boolean;
          proconfig: string[] | null;
          owner: string;
          acl: string | null;
        }>(
          `SELECT pg_catalog.pg_get_functiondef(p.oid) AS definition,
                  p.provolatile, p.proparallel, p.prosecdef, p.proconfig,
                  pg_catalog.pg_get_userbyid(p.proowner) AS owner, p.proacl::text AS acl
             FROM pg_catalog.pg_proc AS p
            WHERE p.oid = pg_catalog.to_regprocedure($1)`,
          [signature],
        )
      ).rows[0];
    }

    async function exportReport(
      who: Staff,
      slice: string,
      period: readonly [string | null, string | null] = MARCH,
      filters: ReportFilters = {},
      after: string | null = null,
      take = 1000,
    ): Promise<ExportEnvelope> {
      const result = await call(
        who,
        slice,
        period,
        { ...filters, purpose: "export" },
        after,
        take,
      );

      expect(result.ok, result.message).toBe(true);

      return exportEnvelope.parse(must(result.rows[0]).e);
    }

    async function callMembers(
      who: Staff,
      slice: string,
      group: string | null,
      currency: string | null,
      period: readonly [string | null, string | null] = MARCH,
      filters: ReportInput = {},
      after: readonly [string | null, string | null] = [null, null],
      take = 1000,
    ) {
      return await asCaller(
        db,
        who,
        `SELECT m.source, m.gift_id, m.donation_id, m.canonical_date::text AS canonical_date, m.currency,
                m.amount_cents::integer AS amount_cents
           FROM public.staff_giving_report_members($1, $2, $3, $4::date, $5::date, $6::jsonb, $7, $8::uuid, $9) AS m`,
        [
          slice,
          group,
          currency,
          period[0],
          period[1],
          JSON.stringify(filters),
          after[0],
          after[1],
          take,
        ],
      );
    }

    async function members(
      ...args: Parameters<typeof callMembers>
    ): Promise<Member[]> {
      const result = await callMembers(...args);
      expect(result.ok, result.message).toBe(true);

      return z.array(memberSchema).parse(result.rows);
    }

    async function withCapability<T>(
      capability: string,
      change: { grantTo: string } | "refused",
      body: () => Promise<T>,
    ): Promise<T> {
      await role(db, null);

      const holds = readText(
        readRow(
          (
            await db.query(
              "SELECT prosrc FROM pg_proc WHERE oid = 'authz.assignment_holds(text)'::regprocedure",
            )
          ).rows[0],
        ).prosrc,
      );

      const original = holds.trim().replace(/;$/, "");

      const rule =
        change === "refused"
          ? `p_capability <> '${capability}' AND (${original})`
          : `(p_capability = '${capability}' AND EXISTS (
               SELECT 1 FROM authz.request_assignment() AS a
                WHERE a.membership_id = '${change.grantTo}'::uuid)) OR (${original})`;

      await db.query("SAVEPOINT capability_changed");
      await db.query(
        `CREATE OR REPLACE FUNCTION authz.assignment_holds(p_capability text) RETURNS boolean
           LANGUAGE sql STABLE PARALLEL SAFE SECURITY DEFINER SET search_path = ''
           AS $body$ SELECT ${rule} $body$`,
      );

      try {
        return await body();
      } finally {
        await role(db, null);
        await db.query("ROLLBACK TO SAVEPOINT capability_changed");
      }
    }

    async function changePosted(
      actor: Staff,
      gift: string,
      action: "fund_correction" | "anonymity_correction",
      proposal:
        | { anonymous: boolean }
        | { lineId: string | undefined; fundId: string },
    ) {
      await role(db, null);

      const revision = readInteger(
        readRow(
          (
            await db.query(
              "SELECT revision FROM private.posted_gift_revision_state WHERE posted_gift_id = $1",
              [gift],
            )
          ).rows[0],
        ).revision,
      );

      const policy = await asCaller(
        db,
        actor,
        "SELECT public.set_contribution_approval_policy('no_approval_required', '{}', '{}', 'Giving report fixture', true) AS r",
      );

      expect(policy.ok, policy.message).toBe(true);
      await role(db, null);

      const result = await asCaller(
        db,
        actor,
        "SELECT public.correct_posted_gift($1, $2, $3, $4, $5::jsonb, 'Giving report fixture', true) AS r",
        [gift, revision, randomUUID(), action, JSON.stringify(proposal)],
      );

      expect(result.ok, result.message).toBe(true);
      expect(readCommand(result.rows[0]).status).toBe("applied");
    }

    async function postThroughIntake(
      side: Side,
      approver: Staff,
      lines: { amount: number; fund?: string; fee?: boolean }[],
    ) {
      await role(db, null);
      await db.query(
        "UPDATE public.legal_entities SET tax_id = '99-0011223' WHERE id = $1",
        [side.entity],
      );
      const fee = await feeFund(db, side);

      const intake = await giftIntake(db, side, {
        lines: lines.map((l) => ({
          amount: l.amount,
          fund: l.fee ? fee : (l.fund ?? side.fund),
          fee: l.fee ?? false,
        })),
      });

      const { pi } = await pay(db, intake);
      const stage = must(await giftOf(db, intake.donationId));
      await role(db, null);

      const revision = readText(
        readRow(
          (
            await db.query(
              "SELECT updated_at::text AS rev FROM public.staged_gifts WHERE id = $1",
              [stage.id],
            )
          ).rows[0],
        ).rev,
      );

      const posted = await asCaller(
        db,
        approver,
        "SELECT public.approve_and_post_staged_gift($1, $2, $3, $4, $5) AS r",
        [side.tenant, stage.id, revision, randomUUID(), "Post report gift"],
      );

      expect(posted.ok, posted.message).toBe(true);

      const id = readText(readCommand(posted.rows[0]).posted_gift_id);

      await role(db, null);

      const head = must(
        (
          await db.query<{
            date: string;
            donation_id: string;
            donor_id: string;
          }>(
            "SELECT gift_date::text AS date, donation_id, donor_id FROM public.posted_gifts WHERE id = $1",
            [id],
          )
        ).rows[0],
      );

      const lineIds = (
        await db.query(
          "SELECT id FROM public.posted_gift_lines WHERE posted_gift_id = $1 ORDER BY line_number",
          [id],
        )
      ).rows.map((r) => readRowId(r));

      return {
        id,
        donation: head.donation_id,
        donor: head.donor_id,
        date: head.date,
        lines: lineIds,
        pi,
      };
    }

    async function namedWorker(side: Side, name: string) {
      const actor = await person(db, side, {
        link: true,
        worker: true,
        partyName: name,
      });

      await role(db, null);
      await db.query(
        "INSERT INTO authz.memberships (tenant_id, user_id, role, is_active) VALUES ($1, $2, 'missionary', true)",
        [side.tenant, actor.user],
      );
      await db.query(
        "UPDATE public.profiles SET display_name = $2 WHERE id = $1",
        [actor.user, name],
      );

      return readText(actor.worker);
    }

    async function serviceRpc(sql: string, params: unknown[]) {
      await role(db, null);
      await db.query(
        "SELECT pg_catalog.set_config('app.current_tenant_id', '', true)",
      );
      await role(db, "service_role");
      const result = await attempt(db, sql, params);
      await role(db, null);
      expect(result.ok, result.message).toBe(true);

      return readCommand(result.rows[0]);
    }

    async function refundThroughProduct(
      side: Side,
      approver: Staff,
      gift: { id: string; donation: string; pi: string },
      amount: number,
      lines: Record<string, number> | null = null,
    ) {
      await role(db, null);
      await db.query(
        "INSERT INTO private.staff_refund_activation (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING",
        [side.tenant],
      );

      const policy = await asCaller(
        db,
        approver,
        "SELECT public.set_contribution_approval_policy('no_approval_required', '{}', '{}', 'Giving report fixture', true) AS r",
      );

      expect(policy.ok, policy.message).toBe(true);

      const queued = await asCaller(
        db,
        approver,
        "SELECT public.request_gift_refund($1, $2, $3::jsonb, $4, 'Giving report refund fixture', true) AS r",
        [
          gift.id,
          amount,
          lines === null ? null : JSON.stringify(lines),
          randomUUID(),
        ],
      );

      expect(queued.ok, queued.message).toBe(true);
      const queuedResult = readCommand(queued.rows[0]);
      expect(queuedResult.status).toBe("queued");

      const claimedOp = await claim(db, readText(queuedResult.id), 900);
      expect(claimedOp.outcome).toBe("claimed");

      const refundId = `re_${randomUUID().replaceAll("-", "")}`;

      const event = await storeEvent(db, side, {
        type: "refund.updated",
        payload: (base) => ({
          ...base,
          data: {
            object: {
              object: "refund",
              id: refundId,
              status: "succeeded",
              amount,
              currency: "usd",
              livemode: false,
              payment_intent: gift.pi,
              metadata: {
                asym_operation: queuedResult.id,
                asym_intake: gift.donation,
              },
            },
          },
        }),
      });

      const claimedEvent = await claimEvent(db, event.id);
      expect(claimedEvent.outcome).toBe("claimed");

      const deferred = await serviceRpc(
        "SELECT public.defer_payment_event($1, $2) AS r",
        [event.id, claimedEvent.attempt],
      );

      expect(deferred.outcome).toBe("deferred");

      const claimedRefund = await serviceRpc(
        "SELECT public.claim_deferred_refund($1) AS r",
        [event.id],
      );

      expect(claimedRefund.claimed).toBe(true);

      const reduced = await serviceRpc(
        "SELECT public.reduce_deferred_refund($1, $2) AS r",
        [event.id, claimedRefund.attempt],
      );

      expect(reduced.outcome).toBe("applied");
    }

    const byMemberKey = (list: Member[]) =>
      [...list].sort((x, y) => {
        if (x.source === y.source) {
          return x.gift_id < y.gift_id ? -1 : 1;
        }

        return x.source < y.source ? -1 : 1;
      });

    const memberRow = (
      source: Member["source"],
      gift: string,
      donation: string | null,
      date: string,
      currency: string | null,
      cents: number,
    ): Member => ({
      source,
      gift_id: gift,
      donation_id: donation,
      canonical_date: date,
      currency,
      amount_cents: cents,
    });

    const nextDay = (date: string) =>
      new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000)
        .toISOString()
        .slice(0, 10);

    async function walkPages(
      who: Staff,
      slice: string,
      filters: ReportFilters,
      take: number,
      whole: Envelope,
    ) {
      const walked: Row[] = [];
      const keys: string[] = [];
      let after: string | null = null;
      const turn = pageGuard(`${slice} take ${take}`, whole.rows.length, take);

      do {
        const page: Envelope = await report(
          who,
          slice,
          MARCH,
          filters,
          after,
          take,
        );

        expect(page.rows.length).toBeLessThanOrEqual(take);
        expect(page.totals).toEqual(whole.totals);
        expect(page.completeness).toEqual(whole.completeness);
        walked.push(...page.rows);
        after = page.next_key;
        turn(after);

        if (after) {
          keys.push(after);
        }
      } while (after);

      expect(walked, `take ${take}`).toEqual(whole.rows);

      return keys;
    }

    it("registers the population, the shared filter step, the request check, the report and its members with exact marks, owners and grants", () =>
      inTx(db, async () => {
        const config = ['search_path=""', "plan_cache_mode=force_custom_plan"];

        for (const [signature, definer, acl] of [
          [POPULATION, false, "{postgres=X/postgres}"],
          [ROWS, false, "{postgres=X/postgres}"],
          [REQUEST, false, "{postgres=X/postgres}"],
          [REPORT, true, "{postgres=X/postgres,authenticated=X/postgres}"],
          [MEMBERS, true, "{postgres=X/postgres,authenticated=X/postgres}"],
        ] as const) {
          const state = await fnState(signature);
          expect(state, signature).toMatchObject({
            provolatile: "s",
            proparallel: "u",
            prosecdef: definer,
            proconfig: config,
            owner: "postgres",
            acl,
          });
        }

        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");

        for (const name of ["authenticated", "service_role", "tenant_guard"]) {
          for (const [sql, params] of [
            [
              `SELECT * FROM ${POPULATION.replace("(uuid,date,date)", "")}($1, NULL, NULL)`,
              [A.tenant],
            ],
            [
              `SELECT * FROM ${ROWS.replace(/\(.*$/, "")}($1, 'funds', NULL, NULL, NULL, false, true, true)`,
              [A.tenant],
            ],
            [
              `SELECT * FROM ${REQUEST.replace(/\(.*$/, "")}('funds', NULL, NULL, '{}'::jsonb, 10)`,
              [],
            ],
          ] as const) {
            let refused;

            if (name === "authenticated") {
              refused = await asCaller(db, finance, sql, [...params]);
            } else {
              await role(db, name);
              refused = await attempt(db, sql, [...params]);
              await role(db, null);
            }

            expect(refused.code, `${name} ${sql}`).toBe("42501");
          }
        }
      }));

    it("counts a designation with its donor-paid fee as donor and organization giving, the designation alone for the fund and worker, through each reversal", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const workerId = await worker(db, A, "standard");
        const workerFund = await fund(A, "Worker fund", "project", workerId);
        const giver = await donor(A, "Fee Giver");
        const control = await donor(A, "Control Giver");

        const gift = await post(A, giver, "2026-03-10", [
          { amount: 10_000, fund: workerFund },
          { amount: 300, fee: true },
        ]);

        await post(A, control, "2026-03-11", [{ amount: 10_000 }]);

        const check = async (
          giverFigure: [number, number, number] | null,
          fundCents: number | null,
          organization: [number, number, number, number],
        ) => {
          const donors = await report(finance, "donors");

          const expected: Figure[] = [
            [control, "usd", 10_000, 0, 10_000, 1, 1],
          ];

          if (giverFigure) {
            expected.push([giver, "usd", ...giverFigure, 1, 1]);
          }

          expect(figures(donors)).toEqual(
            expected.sort((x, y) => y[4] - x[4] || (x[0] < y[0] ? -1 : 1)),
          );

          expect(donors.totals.organization).toEqual([
            {
              currency: "usd",
              designated_cents: organization[0],
              fee_cover_cents: organization[1],
              given_cents: organization[2],
              gift_count: organization[3],
            },
          ]);

          const funds = await report(finance, "funds");

          const expectedFunds =
            fundCents === null
              ? { [A.fund]: 10_000 }
              : { [A.fund]: 10_000, [workerFund]: fundCents };

          const expectedWorkers =
            fundCents === null
              ? { unassigned: 10_000 }
              : { unassigned: 10_000, [workerId]: fundCents };

          expect(amounts(funds)).toEqual(expectedFunds);
          expect(funds.rows.every((r) => r.fee_cover_cents === 0)).toBe(true);

          const workers = await report(finance, "missionaries");
          expect(workers.rows.every((r) => r.fee_cover_cents === 0)).toBe(true);
          expect(amounts(workers)).toEqual(expectedWorkers);
        };

        await check([10_000, 300, 10_300], 10_000, [20_000, 300, 20_300, 2]);

        await entry(A, gift.id, gift.lines[0], -3000);
        await check([7000, 300, 7300], 7000, [17_000, 300, 17_300, 2]);

        await entry(A, gift.id, gift.lines[1], -100);
        await check([7000, 200, 7200], 7000, [17_000, 200, 17_200, 2]);

        await entry(A, gift.id, gift.lines[0], -7000);
        await check([0, 200, 200], null, [10_000, 200, 10_200, 2]);

        await entry(A, gift.id, gift.lines[1], -200);
        await check(null, null, [10_000, 0, 10_000, 1]);

        const disputed = await post(A, control, "2026-03-12", [
          { amount: 5000 },
        ]);

        await entry(
          A,
          disputed.id,
          disputed.lines[0],
          -5000,
          "dispute_reversal",
        );
        expect(amounts(await report(finance, "donors"))).toEqual({
          [control]: 10_000,
        });

        await entry(
          A,
          disputed.id,
          disputed.lines[0],
          5000,
          "dispute_reinstatement",
        );

        const restored = await report(finance, "donors");
        expect(figures(restored)).toEqual([
          [control, "usd", 15_000, 0, 15_000, 2, 1],
        ]);
      }));

    it("restates a gift's original period after corrections booked in a fixed later month, and shows nothing in that booking month", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const giver = await donor(A, "Corrected Giver");
        const moved = await fund(A, "Moved to fund");
        const bookingMonth = ["2026-12-01", "2027-01-01"] as const;

        const gift = await post(A, giver, "2026-03-05", [{ amount: 6000 }]);

        await entry(
          A,
          gift.id,
          gift.lines[0],
          -2000,
          "correction_delta",
          "usd",
          "2026-12-10T12:00:00Z",
        );
        await moveFund(
          A,
          finance,
          gift.id,
          gift.lines[0],
          A.fund,
          moved,
          "2026-12-11T12:00:00Z",
        );

        const old = await legacy(A, giver, 5000, { date: "2026-03-06" });

        await correct(
          A,
          old,
          { amountCents: 4500, fundId: moved },
          "applied",
          "2026-12-12T12:00:00Z",
        );

        expect(amounts(await report(finance, "funds"))).toEqual({
          [moved]: 8500,
        });

        const booked = await report(finance, "funds", bookingMonth);

        expect(
          booked.rows,
          "fixed booking month 2026-12 must report no fund rows",
        ).toEqual([]);
        expect(
          booked.totals.organization,
          "fixed booking month 2026-12 must report no organization totals",
        ).toEqual([]);
      }));

    it("reads a half-open period at both edges, dating a legacy gift without a gift date by the UTC date of its creation", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const giver = await donor(A, "Edge Giver");

        for (const [date, cents] of [
          ["2026-02-28", 1],
          ["2026-03-01", 20],
          ["2026-03-30", 300],
          ["2026-03-31", 4000],
        ] as const) {
          await post(A, giver, date, [{ amount: cents }]);
        }

        await role(db, null);
        await db.query(
          "ALTER TABLE public.donations ALTER COLUMN gift_date DROP NOT NULL",
        );

        for (const [createdAt, cents] of [
          ["2026-02-28T23:59:59Z", 50_000],
          ["2026-03-30T23:59:00Z", 600_000],
          ["2026-03-31T00:00:00Z", 7_000_000],
        ] as const) {
          await legacy(A, giver, cents, { date: null, createdAt });
        }

        const env = await report(finance, "donors", [
          "2026-03-01",
          "2026-03-31",
        ]);

        expect(figures(env)).toEqual([
          [giver, "usd", 600_320, 0, 600_320, 3, 1],
        ]);
        expect(must(env.rows[0]).last_gift_at).toBe("2026-03-30T23:59:00.000Z");
      }));

    it("keys every figure by currency and keeps an unsupported currency in its own bucket", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const traveller = await donor(A, "Two Currency Giver");
        const odd = await donor(A, "Odd Currency Giver");

        await legacy(A, traveller, 5000);
        await legacy(A, traveller, 4000, { currency: "eur" });
        const unknown = await legacy(A, odd, 3000);
        await correct(A, unknown, { currency: "zzz" });

        const env = await report(finance, "donors");

        expect(figures(env)).toEqual([
          [traveller, "eur", 4000, 0, 4000, 1, 1],
          [traveller, "usd", 5000, 0, 5000, 1, 1],
          [odd, null, 3000, 0, 3000, 1, 1],
        ]);

        expect(
          env.totals.slice.map((t) => [t.currency, t.amount_cents]),
        ).toEqual([
          ["eur", 4000],
          ["usd", 5000],
          [null, 3000],
        ]);

        const sums = new Set([9000, 7000, 8000, 12_000]);
        expect(numbersIn(env).filter((n) => sums.has(n))).toEqual([]);
      }));

    it("counts a split gift once, its fee once on the donor, and splits a corrected legacy gift to the cent", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const giver = await donor(A, "Split Giver");
        const second = await fund(A, "Second fund");

        await post(A, giver, "2026-03-03", [
          { amount: 6000 },
          { amount: 4000, fund: second },
          { amount: 300, fee: true },
        ]);

        const funds = await report(finance, "funds");
        expect(amounts(funds)).toEqual({ [A.fund]: 6000, [second]: 4000 });
        expect(funds.totals.slice).toEqual([
          {
            currency: "usd",
            amount_cents: 10_000,
            distinct_gift_count: 1,
            distinct_donor_count: 1,
          },
        ]);

        expect(figures(await report(finance, "donors"))).toEqual([
          [giver, "usd", 10_000, 300, 10_300, 1, 1],
        ]);

        const [x, y, thirdFund] = [
          await fund(A, "Share x"),
          await fund(A, "Share y"),
          await fund(A, "Share z"),
        ];

        const shared = await legacy(A, giver, 1000, { date: "2026-03-04" });
        await correct(A, shared, {
          designationLines: [
            { amountCents: 3, fundId: x },
            { amountCents: 3, fundId: y },
            { amountCents: 1, fundId: thirdFund },
          ],
        });

        expect(amounts(await report(finance, "funds"))).toEqual({
          [A.fund]: 6000,
          [second]: 4000,
          [x]: 429,
          [y]: 429,
          [thirdFund]: 142,
        });
      }));

    it("counts only settled legacy gifts with money left, applies the last correction, and counts a linked legacy gift once through its posting", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const giver = await donor(A, "Legacy Giver");

        await legacy(A, giver, 1, { status: "pending" });
        await legacy(A, giver, 2, { status: "failed" });
        await legacy(A, giver, 4, { refund: 4 });
        await legacy(A, giver, 0);

        const settling = await legacy(A, giver, 30, { status: "pending" });
        await correct(A, settling, { paymentStatus: "completed" });

        const restated = await legacy(A, giver, 100);
        await correct(A, restated, { amountCents: 200 });
        await correct(A, restated, { amountCents: 500 });
        await correct(A, restated, { amountCents: 900_000 }, "reversed");

        await role(db, null);
        await db.query(
          "ALTER TABLE public.posted_gifts DROP CONSTRAINT posted_gifts_donation_fk",
        );

        const linked = await legacy(A, giver, 7000);
        await post(A, giver, "2026-03-20", [{ amount: 7000 }], {
          donation: linked,
        });

        await legacy(A, giver, 60_000);
        await post(A, giver, "2026-03-21", [{ amount: 60_000 }]);

        const env = await report(finance, "donors");
        expect(figures(env)).toEqual([
          [giver, "usd", 127_530, 0, 127_530, 5, 1],
        ]);
        expect(env.completeness).toEqual({
          complete: true,
          population_gift_count: 5,
          unresolved_reference_count: 0,
        });
      }));

    it("agrees with the donor giving summary for one donor over all time in two currencies, across the fee, a partial and a full reversal", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const giver = await donor(A, "Summary Giver");

        await post(A, giver, "2026-02-01", [
          { amount: 10_000 },
          { amount: 300, fee: true },
        ]);

        const partial = await post(A, giver, "2026-03-01", [{ amount: 5000 }]);
        await entry(A, partial.id, partial.lines[0], -2000);

        const full = await post(A, giver, "2026-04-01", [
          { amount: 4000 },
          { amount: 100, fee: true },
        ]);

        await entry(A, full.id, full.lines[0], -4000);
        await entry(A, full.id, full.lines[1], -100);

        await role(db, null);

        await db.query(
          "ALTER TABLE public.legal_entities DROP CONSTRAINT legal_entities_currency_check",
        );

        const euroEntity = readRowId(
          (
            await db.query(
              `INSERT INTO public.legal_entities (tenant_id, name, country_code, currency, legal_name)
             VALUES ($1, 'Euro entity', 'US', 'eur', 'Euro Entity Inc.') RETURNING id`,
              [A.tenant],
            )
          ).rows[0],
        );

        const euroSide: Side = { ...A, entity: euroEntity };
        euroSide.fund = await fund(euroSide, "Euro fund");

        const euro = await post(
          euroSide,
          giver,
          "2026-05-01",
          [{ amount: 8000 }, { amount: 200, fee: true }],
          { currency: "eur" },
        );

        await entry(
          euroSide,
          euro.id,
          euro.lines[0],
          -1000,
          "refund_reversal",
          "eur",
        );

        await role(db, null);
        await db.query("SELECT private.rebuild_donor_giving($1, NULL, 1000)", [
          A.tenant,
        ]);

        const summary = (
          await db.query<{ currency: string; d: number; f: number; n: number }>(
            `SELECT currency, designated_cents::int AS d, fee_cover_cents::int AS f, gift_count::int AS n
               FROM private.donor_giving WHERE tenant_id = $1 AND donor_id = $2 AND gift_count > 0
              ORDER BY currency`,
            [A.tenant, giver],
          )
        ).rows;

        expect(summary).toEqual([
          { currency: "eur", d: 7000, f: 200, n: 1 },
          { currency: "usd", d: 13_000, f: 300, n: 2 },
        ]);

        const env = await report(finance, "donors", [null, null]);
        expect(figures(env)).toEqual(
          summary.map((s) => [giver, s.currency, s.d, s.f, s.d + s.f, s.n, 1]),
        );
      }));

    it("withholds donors by each source's own rule for each staff audience, before grouping, search and counting", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const restricted = await staff(db, A, "development");
        const finance = await staff(db, A, "finance");
        const admin = await tenantAdmin(A);

        await role(db, null);
        await db.query(
          "ALTER TABLE public.donations DROP CONSTRAINT donations_identity_inputs_check",
        );

        const hiddenPosted = await donor(A, "Hidden Posted");
        const hiddenLegacy = await donor(A, "Hidden Legacy");

        const prefPublic = await donor(A, "Hidden Public Preference", {
          defaultAnonymousToPublic: true,
        });

        const prefRecipient = await donor(A, "Hidden Recipient Preference", {
          defaultAnonymousToRecipient: true,
        });

        const prefPosted = await donor(A, "Named Posted Preference", {
          defaultAnonymousToPublic: true,
        });

        const plain = await donor(A, "Named Legacy");

        await post(A, hiddenPosted, "2026-03-02", [{ amount: 1100 }], {
          anonymous: true,
        });
        await legacy(A, hiddenLegacy, 1200, { anonymous: true });
        await legacy(A, prefPublic, 1300);
        await legacy(A, prefRecipient, 1400);
        await post(A, prefPosted, "2026-03-03", [{ amount: 1500 }]);
        await legacy(A, plain, 1600);

        const hidden = [hiddenPosted, hiddenLegacy, prefPublic, prefRecipient];

        const shown = await report(restricted, "donors");
        expect(figures(shown)).toEqual([
          ["unassigned", "usd", 5000, 0, 5000, 4, 0],
          [plain, "usd", 1600, 0, 1600, 1, 1],
          [prefPosted, "usd", 1500, 0, 1500, 1, 1],
        ]);
        expect(must(shown.rows[0]).label).toBe("Anonymous donor");
        expect(must(shown.totals.slice[0]).distinct_donor_count).toBe(2);

        for (const id of hidden) {
          expect(JSON.stringify(shown)).not.toContain(id);
        }

        const searched = await report(restricted, "donors", MARCH, {
          search: "hidden",
        });

        expect(searched.rows).toEqual([]);
        expect(searched.totals.slice).toEqual([]);

        const anonymous = await report(restricted, "donors", MARCH, {
          search: "ANONYMOUS",
        });

        expect(figures(anonymous)).toEqual([
          ["unassigned", "usd", 5000, 0, 5000, 4, 0],
        ]);
        expect(must(anonymous.totals.slice[0]).distinct_donor_count).toBe(0);

        const restrictedFund = await report(restricted, "funds");
        expect(must(restrictedFund.rows[0]).donor_count).toBe(5);
        expect(JSON.stringify(restrictedFund)).not.toContain(hiddenPosted);

        for (const who of [finance, admin]) {
          const all = await report(who, "donors");
          expect(all.rows).toHaveLength(6);
          expect(must(all.totals.slice[0]).distinct_donor_count).toBe(6);
          expect(
            (await report(who, "donors", MARCH, { search: "hidden" })).rows,
          ).toHaveLength(4);
          expect(must((await report(who, "funds")).rows[0]).donor_count).toBe(
            6,
          );
        }
      }));

    it("leaves one organization's envelope unchanged by another's writes and refuses its cursor", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const financeA = await staff(db, A, "finance");
        const financeB = await staff(db, B, "finance");
        const giverA = await donor(A, "Giver A");

        await post(A, giverA, "2026-03-02", [{ amount: 2000 }]);
        await post(A, await donor(A, "Giver A2"), "2026-03-02", [
          { amount: 1000 },
        ]);

        const before = await report(financeA, "donors");

        const giverB = await donor(B, "Giver B");
        await post(B, giverB, "2026-03-02", [{ amount: 9000 }]);
        await post(B, await donor(B, "Giver B2"), "2026-03-02", [
          { amount: 8000 },
        ]);
        await legacy(B, giverB, 7000);

        await expect(report(financeA, "donors")).resolves.toEqual(before);

        const pageB = await report(financeB, "donors", MARCH, {}, null, 1);
        expect(pageB.next_key).not.toBeNull();

        const foreign = await call(
          financeA,
          "donors",
          MARCH,
          {},
          pageB.next_key,
          1,
        );

        expect(foreign.code).toBe("22023");
      }));

    it("refuses callers outside staff report access and malformed input", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const giver = await donor(A, "Refusal Giver");
        await post(A, giver, "2026-03-02", [{ amount: 2000 }]);
        await post(A, await donor(A, "Second"), "2026-03-02", [
          { amount: 1000 },
        ]);

        await role(db, "anon");

        const anon = await attempt(
          db,
          "SELECT public.staff_giving_report('funds', NULL, NULL)",
        );

        await role(db, null);
        expect(anon.code).toBe("42501");

        for (const who of [
          await member(A, "donor"),
          await member(A, "missionary"),
        ]) {
          expect((await call(who, "funds", MARCH)).code).toBe("42501");
        }

        const revoked = await staff(db, A, "development");
        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active = false WHERE id = $1",
          [revoked.assignment],
        );
        expect((await call(revoked, "funds", MARCH)).code).toBe("42501");

        const holds = readText(
          readRow(
            (
              await db.query(
                "SELECT prosrc FROM pg_proc WHERE oid = 'authz.assignment_holds(text)'::regprocedure",
              )
            ).rows[0],
          ).prosrc,
        );

        for (const capability of ["admin.reports.view", "admin.crm.manage"]) {
          await db.query("SAVEPOINT capability_removed");
          await db.query(
            `CREATE OR REPLACE FUNCTION authz.assignment_holds(p_capability text) RETURNS boolean
               LANGUAGE sql STABLE PARALLEL SAFE SECURITY DEFINER SET search_path = ''
               AS $body$ SELECT p_capability <> '${capability}' AND (${holds.trim().replace(/;$/, "")}) $body$`,
          );
          expect((await call(finance, "funds", MARCH)).code, capability).toBe(
            "42501",
          );
          await db.query("ROLLBACK TO SAVEPOINT capability_removed");
        }

        await post(B, await donor(B, "Elsewhere One"), "2026-03-02", [
          { amount: 2000 },
        ]);
        await post(B, await donor(B, "Elsewhere Two"), "2026-03-02", [
          { amount: 1000 },
        ]);

        const pageB = await report(
          await staff(db, B, "finance"),
          "donors",
          MARCH,
          {},
          null,
          1,
        );

        const firstPage = await report(finance, "donors", MARCH, {}, null, 1);
        const key = readRow(JSON.parse(readText(firstPage.next_key)));
        const { group: _group, ...partial } = key;

        for (const [label, slice, period, filters, after, take] of [
          ["unknown slice", "people", MARCH, {}, null, 10],
          ["sync failures", "sync-failures", MARCH, {}, null, 10],
          [
            "unknown filter",
            "funds",
            MARCH,
            { dateFrom: "2026-03-01" },
            null,
            10,
          ],
          [
            "fund kind off funds",
            "donors",
            MARCH,
            { fundKind: "organization" },
            null,
            10,
          ],
          [
            "unknown fund kind",
            "funds",
            MARCH,
            { fundKind: "project" },
            null,
            10,
          ],
          ["unknown purpose", "funds", MARCH, { purpose: "print" }, null, 10],
          ["search not text", "funds", MARCH, { search: 7 }, null, 10],
          ["empty period", "funds", ["2026-03-01", "2026-03-01"], {}, null, 10],
          [
            "reversed period",
            "funds",
            ["2026-03-02", "2026-03-01"],
            {},
            null,
            10,
          ],
          ["partial cursor", "donors", MARCH, {}, JSON.stringify(partial), 10],
          [
            "cursor of another slice",
            "funds",
            MARCH,
            {},
            firstPage.next_key,
            10,
          ],
          [
            "cursor of another organization",
            "donors",
            MARCH,
            {},
            pageB.next_key,
            10,
          ],
          ["cursor not a key", "donors", MARCH, {}, "not json", 10],
          ["take 0", "funds", MARCH, {}, null, 0],
          ["take 1001", "funds", MARCH, {}, null, 1001],
        ] as const) {
          const refused = await call(
            finance,
            slice,
            period,
            filters,
            after,
            take,
          );

          expect(refused.code, label).toBe("22023");
        }

        const nonObject = await asCaller(
          db,
          finance,
          "SELECT public.staff_giving_report('funds', NULL, NULL, '[]'::jsonb)",
        );

        expect(nonObject.code).toBe("22023");
      }));

    it("marks a group whose fund no longer resolves and reports the period incomplete", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const giver = await donor(A, "Unresolved Giver");
        const lost = randomUUID();
        const gift = await legacy(A, giver, 2500);
        await correct(A, gift, { fundId: lost });

        const env = await report(finance, "funds");
        expect(env.rows).toMatchObject([
          { group_id: lost, label: "Unnamed fund", resolved: false },
        ]);
        expect(env.completeness).toEqual({
          complete: false,
          population_gift_count: 1,
          unresolved_reference_count: 1,
        });
        expect(
          (await report(finance, "funds", MARCH, { fundKind: "organization" }))
            .completeness.complete,
        ).toBe(false);
      }));

    it("walks pages with tied amounts at every page size without losing or repeating a group", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const giver = await donor(A, "Page Giver");

        for (const cents of [1000, 1000, 1000, 1000, 1000, 2000, 2000]) {
          await post(A, giver, "2026-03-09", [
            { amount: cents, fund: await fund(A, `Tie ${cents}`) },
          ]);
        }

        for (const cents of [500, 500]) {
          await legacy(A, giver, cents, {
            currency: "eur",
            fund: await fund(A, `Euro ${cents}`),
          });
        }

        await legacy(A, giver, 300, { fund: null });

        const whole = await report(finance, "funds");
        expect(whole.rows).toHaveLength(10);
        expect(whole.next_key).toBeNull();
        expect(whole.rows.map((r) => r.currency)).toEqual([
          "eur",
          "eur",
          ...Array.from({ length: 8 }, () => "usd"),
        ]);

        for (let take = 1; take <= whole.rows.length; take += 1) {
          const walked: Row[] = [];
          let after: string | null = null;
          const turn = pageGuard(`funds take ${take}`, whole.rows.length, take);

          do {
            const page: Envelope = await report(
              finance,
              "funds",
              MARCH,
              {},
              after,
              take,
            );

            expect(page.rows.length).toBeLessThanOrEqual(take);
            expect(page.totals).toEqual(whole.totals);
            expect(page.completeness).toEqual(whole.completeness);
            walked.push(...page.rows);
            after = page.next_key;
            turn(after);
          } while (after);

          expect(walked, `take ${take}`).toEqual(whole.rows);
        }
      }));

    it("refuses a page key that is not an object with exactly the report's keys", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        await post(A, await donor(A, "Key Giver"), "2026-03-02", [
          { amount: 2000 },
        ]);

        for (const key of ["{}", "[]", "null", "123", '"text"']) {
          expect(
            (await call(finance, "donors", MARCH, {}, key, 10)).code,
            key,
          ).toBe("22023");
        }
      }));

    it("keeps the view envelope's keys and types for the call the report client makes", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const giver = await donor(A, "Shape Giver");
        await post(A, giver, "2026-03-02", [{ amount: 2000 }]);
        await post(A, await donor(A, "Shape Second"), "2026-03-03", [
          { amount: 1000 },
        ]);

        const result = await call(finance, "donors", MARCH, {}, null, 1);
        expect(result.ok, result.message).toBe(true);
        const env = readRow(readRow(result.rows[0]).e);

        const typed = (value: ReturnType<typeof readRow>) =>
          Object.fromEntries(
            Object.entries(value)
              .sort(([a], [b]) => (a < b ? -1 : 1))
              .map(([k, v]) => [k, reportFieldType(v)]),
          );

        expect(typed(env)).toEqual({
          completeness: "object",
          from: "string",
          next_key: "string",
          purpose: "string",
          rows: "object",
          slice: "string",
          to_exclusive: "string",
          totals: "object",
        });

        function firstRow(value: unknown) {
          if (!Array.isArray(value)) {
            throw new TypeError("Expected report rows");
          }

          return readRow(value[0]);
        }

        const row = firstRow(env.rows);
        expect(typed(row)).toEqual({
          amount_cents: "number",
          currency: "string",
          designated_cents: "number",
          donor_count: "number",
          fee_cover_cents: "number",
          fund_kind: "null",
          gift_count: "number",
          given_cents: "number",
          group_id: "string",
          label: "string",
          last_gift_at: "string",
          resolved: "boolean",
          restriction_class: "null",
          status: "string",
        });

        const totals = readRow(env.totals);
        expect(Object.keys(totals).sort()).toEqual(["organization", "slice"]);
        expect(typed(firstRow(totals.slice))).toEqual({
          amount_cents: "number",
          currency: "string",
          distinct_donor_count: "number",
          distinct_gift_count: "number",
        });
        expect(typed(firstRow(totals.organization))).toEqual({
          currency: "string",
          designated_cents: "number",
          fee_cover_cents: "number",
          gift_count: "number",
          given_cents: "number",
        });
        expect(typed(readRow(env.completeness))).toEqual({
          complete: "boolean",
          population_gift_count: "number",
          unresolved_reference_count: "number",
        });
        expect(typed(readRow(JSON.parse(readText(env.next_key))))).toEqual({
          amount: "number",
          currency: "string",
          group: "string",
          slice: "string",
          tenant: "string",
          v: "number",
        });
        expect(env.purpose).toBe("view");

        const exported = await exportReport(finance, "donors");
        expect(exported.purpose).toBe("export");
        expect(Object.keys(must(exported.rows[0])).sort()).toEqual(
          [...Object.keys(row), "identity_withheld"].sort(),
        );
      }));

    it("withholds posted anonymous donors on every slice and shows legacy anonymous donors to a caller who manages contribution settings only", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const settings = await staff(db, A, "development");

        await role(db, null);
        await db.query(
          "ALTER TABLE public.donations DROP CONSTRAINT donations_identity_inputs_check",
        );

        const legacyAnonymous = await donor(A, "Legacy Anonymous");
        const postedAnonymous = await donor(A, "Posted Anonymous");
        const named = await donor(A, "Posted Named");

        await legacy(A, legacyAnonymous, 1200, { anonymous: true });
        await post(A, postedAnonymous, "2026-03-02", [{ amount: 1300 }], {
          anonymous: true,
        });
        await post(A, named, "2026-03-03", [{ amount: 1400 }]);

        await withCapability(
          "contributions.manage_settings",
          { grantTo: settings.assignment },
          async () => {
            const donors = await report(settings, "donors");
            expect(figures(donors)).toEqual([
              [named, "usd", 1400, 0, 1400, 1, 1],
              ["unassigned", "usd", 1300, 0, 1300, 1, 0],
              [legacyAnonymous, "usd", 1200, 0, 1200, 1, 1],
            ]);

            const funds = await report(settings, "funds");
            expect(figures(funds)).toEqual([
              [A.fund, "usd", 3900, 0, 3900, 3, 2],
            ]);

            const workers = await report(settings, "missionaries");
            expect(figures(workers)).toEqual([
              ["unassigned", "usd", 3900, 0, 3900, 3, 2],
            ]);

            for (const env of [donors, funds, workers]) {
              expect(JSON.stringify(env)).not.toContain(postedAnonymous);
            }
          },
        );
      }));

    it("exports each donor's own row and withholds an identity exactly where today's export does, for each staff audience", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const restricted = await staff(db, A, "development");
        const settings = await staff(db, A, "development");
        const finance = await staff(db, A, "finance");
        const admin = await tenantAdmin(A);
        const approver = await staff(db, A, "admin");

        await role(db, null);
        await db.query(
          "ALTER TABLE public.donations DROP CONSTRAINT donations_identity_inputs_check",
        );

        const legacyAnonymous = await donor(A, "Legacy Anonymous");

        const preferring = await donor(A, "Preferring Donor", {
          defaultAnonymousToRecipient: true,
        });

        const postedAnonymous = await donor(A, "Posted Anonymous");
        const named = await donor(A, "Posted Named");

        await legacy(A, legacyAnonymous, 1200, { anonymous: true });
        await legacy(A, legacyAnonymous, 900, { currency: "eur" });
        await legacy(A, preferring, 1200);

        const turned = await post(A, postedAnonymous, "2026-03-02", [
          { amount: 1300 },
        ]);

        await changePosted(approver, turned.id, "anonymity_correction", {
          anonymous: true,
        });

        await post(A, named, "2026-03-03", [{ amount: 1400 }]);

        type Cell = [
          string | null,
          string | null,
          string | null,
          number,
          boolean,
        ];

        const cells = (env: ExportEnvelope): Cell[] =>
          env.rows.map((r) => [
            r.group_id,
            r.currency,
            r.label,
            r.amount_cents,
            r.identity_withheld,
          ]);

        const ordered: [string, string] = [legacyAnonymous, preferring];
        ordered.sort();
        const [first, second] = ordered;

        const labelOf = (id: string) =>
          id === legacyAnonymous ? "Legacy Anonymous" : "Preferring Donor";

        const restrictedCells: Cell[] = [
          [null, "eur", null, 900, true],
          [named, "usd", "Posted Named", 1400, false],
          ["unassigned", "usd", "Anonymous donor", 1300, false],
          [null, "usd", null, 1200, true],
          [null, "usd", null, 1200, true],
        ];

        const settingsCells: Cell[] = [
          [legacyAnonymous, "eur", "Legacy Anonymous", 900, true],
          [named, "usd", "Posted Named", 1400, false],
          ["unassigned", "usd", "Anonymous donor", 1300, false],
          [first, "usd", labelOf(first), 1200, true],
          [second, "usd", labelOf(second), 1200, true],
        ];

        const financeCells: Cell[] = [
          [legacyAnonymous, "eur", "Legacy Anonymous", 900, true],
          [named, "usd", "Posted Named", 1400, false],
          [postedAnonymous, "usd", "Posted Anonymous", 1300, true],
          [first, "usd", labelOf(first), 1200, true],
          [second, "usd", labelOf(second), 1200, true],
        ];

        const restrictedExport = await exportReport(restricted, "donors");
        expect(cells(restrictedExport)).toEqual(restrictedCells);
        expect(
          restrictedExport.rows
            .filter((r) => r.group_id === null)
            .map((r) => r.status),
        ).toEqual([null, null, null]);

        for (const id of [legacyAnonymous, preferring, postedAnonymous]) {
          expect(JSON.stringify(restrictedExport)).not.toContain(id);
        }

        for (let take = 1; take <= restrictedCells.length; take += 1) {
          const walked: ExportRow[] = [];
          let after: string | null = null;

          const turn = pageGuard(
            `restricted export take ${take}`,
            restrictedExport.rows.length,
            take,
          );

          do {
            const page: ExportEnvelope = await exportReport(
              restricted,
              "donors",
              MARCH,
              {},
              after,
              take,
            );

            walked.push(...page.rows);
            after = page.next_key;
            turn(after);

            for (const id of [legacyAnonymous, preferring, postedAnonymous]) {
              expect(after ?? "").not.toContain(id);
            }
          } while (after);

          expect(walked, `take ${take}`).toEqual(restrictedExport.rows);
        }

        expect(
          cells(
            await exportReport(restricted, "donors", MARCH, {
              search: "Posted Named",
            }),
          ),
        ).toEqual(restrictedCells);

        await withCapability(
          "contributions.manage_settings",
          { grantTo: settings.assignment },
          async () => {
            const env = await exportReport(settings, "donors");
            expect(cells(env)).toEqual(settingsCells);
            expect(JSON.stringify(env)).not.toContain(postedAnonymous);
          },
        );

        for (const who of [finance, admin]) {
          const env = await exportReport(who, "donors");
          expect(cells(env)).toEqual(financeCells);

          const view = await report(who, "donors");
          expect(env.totals).toEqual(view.totals);
          expect(env.completeness).toEqual(view.completeness);
        }
      }));

    it("fails an export on an unresolved reference or an unresolved posted anonymity, where the view only reports them", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const restricted = await staff(db, A, "development");
        const giver = await donor(A, "Export Failure Giver");

        const lost = await legacy(A, giver, 2500);
        await correct(A, lost, { fundId: randomUUID() });

        const exported = await call(finance, "funds", MARCH, {
          purpose: "export",
        });

        expect([exported.code, exported.message]).toEqual([
          "55000",
          "report_reference_unresolved",
        ]);
        expect((await report(finance, "funds")).completeness.complete).toBe(
          false,
        );

        expect(
          (await exportReport(finance, "donors")).completeness.complete,
        ).toBe(true);

        const gift = await post(A, giver, "2026-03-04", [{ amount: 3000 }]);

        await role(db, null);
        await db.query(
          "ALTER TABLE public.posted_gifts ALTER COLUMN is_anonymous DROP NOT NULL",
        );
        await db.query(
          "ALTER TABLE public.posted_gifts DISABLE TRIGGER posted_gifts_no_mutate",
        );
        await db.query(
          "UPDATE public.posted_gifts SET is_anonymous = NULL WHERE id = $1",
          [gift.id],
        );
        await db.query(
          "ALTER TABLE public.posted_gifts ENABLE ALWAYS TRIGGER posted_gifts_no_mutate",
        );

        for (const who of [finance, restricted]) {
          const failed = await call(who, "donors", MARCH, {
            purpose: "export",
          });

          expect([failed.code, failed.message]).toEqual([
            "55000",
            "report_reference_unresolved",
          ]);
        }

        expect(figures(await report(restricted, "donors"))).toEqual([
          ["unassigned", "usd", 3000, 0, 3000, 1, 0],
          [giver, "usd", 2500, 0, 2500, 1, 1],
        ]);
      }));

    it("withholds a donor preferring public anonymity in the donors export for callers outside finance and keeps the identity for finance audiences", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const restricted = await staff(db, A, "development");
        const settings = await staff(db, A, "development");
        const finance = await staff(db, A, "finance");
        const admin = await tenantAdmin(A);
        const financeB = await staff(db, B, "finance");

        const publicPref = await donor(A, "Public Preference Donor", {
          defaultAnonymousToPublic: true,
        });

        const plain = await donor(A, "Plain Export Donor");
        const donorB = await donor(B, "Other Organization Donor");

        await legacy(A, publicPref, 1700);
        await legacy(A, plain, 1100);
        await legacy(B, donorB, 2200);

        const exportCells = (env: ExportEnvelope) =>
          env.rows.map((r) => [
            r.group_id,
            r.currency,
            r.label,
            r.status,
            r.amount_cents,
            r.identity_withheld,
          ]);

        const restrictedExport = await exportReport(restricted, "donors");
        expect(exportCells(restrictedExport)).toEqual([
          [null, "usd", null, null, 1700, true],
          [plain, "usd", "Plain Export Donor", "active", 1100, false],
        ]);
        expect(JSON.stringify(restrictedExport)).not.toContain(publicPref);
        expect(JSON.stringify(restrictedExport)).not.toContain(
          "Public Preference Donor",
        );
        expect(JSON.stringify(restrictedExport)).not.toContain(donorB);

        const visibleExpected = [
          [publicPref, "usd", "Public Preference Donor", "active", 1700, true],
          [plain, "usd", "Plain Export Donor", "active", 1100, false],
        ];

        await withCapability(
          "contributions.manage_settings",
          { grantTo: settings.assignment },
          async () => {
            const env = await exportReport(settings, "donors");
            expect(exportCells(env)).toEqual(visibleExpected);
            expect(JSON.stringify(env)).not.toContain(donorB);
          },
        );

        for (const who of [finance, admin]) {
          const env = await exportReport(who, "donors");
          expect(exportCells(env)).toEqual(visibleExpected);
          expect(JSON.stringify(env)).not.toContain(donorB);
        }

        const otherExport = await exportReport(financeB, "donors");
        expect(exportCells(otherExport)).toEqual([
          [donorB, "usd", "Other Organization Donor", "active", 2200, false],
        ]);
        expect(JSON.stringify(otherExport)).not.toContain(publicPref);
        expect(JSON.stringify(otherExport)).not.toContain(plain);
      }));

    it("withholds a non-anonymous posted gift of a donor with an anonymity preference in the donors export according to each caller audience", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const restricted = await staff(db, A, "development");
        const settings = await staff(db, A, "development");
        const finance = await staff(db, A, "finance");
        const admin = await tenantAdmin(A);
        const financeB = await staff(db, B, "finance");

        const publicPrefPosted = await donor(A, "Posted Public Preference", {
          defaultAnonymousToPublic: true,
        });

        const recipientPrefPosted = await donor(
          A,
          "Posted Recipient Preference",
          { defaultAnonymousToRecipient: true },
        );

        const plainPosted = await donor(A, "Posted Plain Donor");
        const donorB = await donor(B, "Other Org Posted Donor");

        await post(
          A,
          publicPrefPosted,
          "2026-03-04",
          [{ amount: 2100 }, { amount: 100, fee: true }],
          { anonymous: false },
        );
        await post(A, recipientPrefPosted, "2026-03-05", [{ amount: 1900 }], {
          anonymous: false,
        });
        await post(A, plainPosted, "2026-03-06", [{ amount: 1500 }], {
          anonymous: false,
        });
        await post(B, donorB, "2026-03-04", [{ amount: 3300 }], {
          anonymous: false,
        });

        const exportCells = (env: ExportEnvelope) =>
          env.rows.map((r) => [
            r.group_id,
            r.currency,
            r.label,
            r.status,
            r.amount_cents,
            r.identity_withheld,
          ]);

        const restrictedExport = await exportReport(restricted, "donors");
        expect(exportCells(restrictedExport)).toEqual([
          [null, "usd", null, null, 2200, true],
          [null, "usd", null, null, 1900, true],
          [plainPosted, "usd", "Posted Plain Donor", "active", 1500, false],
        ]);

        for (const hiddenText of [
          publicPrefPosted,
          recipientPrefPosted,
          "Posted Public Preference",
          "Posted Recipient Preference",
          donorB,
        ]) {
          expect(JSON.stringify(restrictedExport)).not.toContain(hiddenText);
        }

        const walked: ExportRow[] = [];
        let after: string | null = null;

        const turn = pageGuard(
          "restricted export take 1",
          restrictedExport.rows.length,
          1,
        );

        do {
          const page: ExportEnvelope = await exportReport(
            restricted,
            "donors",
            MARCH,
            {},
            after,
            1,
          );

          walked.push(...page.rows);
          after = page.next_key;
          turn(after);
          expect(after ?? "").not.toContain(publicPrefPosted);
          expect(after ?? "").not.toContain(recipientPrefPosted);
        } while (after);

        expect(walked).toEqual(restrictedExport.rows);

        const visibleExpected = [
          [
            publicPrefPosted,
            "usd",
            "Posted Public Preference",
            "active",
            2200,
            true,
          ],
          [
            recipientPrefPosted,
            "usd",
            "Posted Recipient Preference",
            "active",
            1900,
            true,
          ],
          [plainPosted, "usd", "Posted Plain Donor", "active", 1500, false],
        ];

        await withCapability(
          "contributions.manage_settings",
          { grantTo: settings.assignment },
          async () => {
            const env = await exportReport(settings, "donors");
            expect(exportCells(env)).toEqual(visibleExpected);
            expect(JSON.stringify(env)).not.toContain(donorB);
          },
        );

        for (const who of [finance, admin]) {
          const env = await exportReport(who, "donors");
          expect(exportCells(env)).toEqual(visibleExpected);
          expect(JSON.stringify(env)).not.toContain(donorB);
        }

        const otherExport = await exportReport(financeB, "donors");
        expect(exportCells(otherExport)).toEqual([
          [donorB, "usd", "Other Org Posted Donor", "active", 3300, false],
        ]);
        expect(JSON.stringify(otherExport)).not.toContain(publicPrefPosted);
        expect(JSON.stringify(otherExport)).not.toContain(recipientPrefPosted);
        expect(JSON.stringify(otherExport)).not.toContain(plainPosted);
      }));

    it("keeps a posted anonymous gift off its donor's row for a caller who may not see anonymous donors, so the export cannot be compared with the view to link them; finance sees one row with the identity withheld, and the other organization's answers do not move", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const restricted = await staff(db, A, "development");
        const finance = await staff(db, A, "finance");
        const restrictedB = await staff(db, B, "development");
        const financeB = await staff(db, B, "finance");
        const giverB = await donor(B, "Other Organization Giver");

        await post(B, giverB, "2026-03-04", [{ amount: 700 }]);
        await post(B, giverB, "2026-03-05", [{ amount: 300 }], {
          anonymous: true,
        });

        const answersOfB = async () => ({
          restrictedView: await report(restrictedB, "donors"),
          restrictedExport: await exportReport(restrictedB, "donors"),
          financeView: await report(financeB, "donors"),
          financeExport: await exportReport(financeB, "donors"),
          restrictedMembers: await members(
            restrictedB,
            "donors",
            "unassigned",
            "usd",
          ),
        });

        const beforeB = await answersOfB();
        const giver = await donor(A, "Split Giver");
        const named = await post(A, giver, "2026-03-02", [{ amount: 1000 }]);

        const hidden = await post(A, giver, "2026-03-03", [{ amount: 500 }], {
          anonymous: true,
        });

        const view = await report(restricted, "donors");
        const exported = await exportReport(restricted, "donors");

        expect(
          view.rows.map((r) => [r.group_id, r.currency, r.amount_cents]),
        ).toEqual([
          [giver, "usd", 1000],
          ["unassigned", "usd", 500],
        ]);
        expect(
          exported.rows.map((r) => [
            r.group_id,
            r.currency,
            r.label,
            r.amount_cents,
            r.identity_withheld,
          ]),
        ).toEqual([
          [giver, "usd", "Split Giver", 1000, false],
          ["unassigned", "usd", "Anonymous donor", 500, false],
        ]);

        const linkable = (rows: (Row | ExportRow)[]) =>
          rows.map((r) => [
            r.group_id,
            r.currency,
            r.amount_cents,
            r.designated_cents,
            r.fee_cover_cents,
            r.given_cents,
            r.gift_count,
            r.donor_count,
            r.last_gift_at,
          ]);

        expect(
          linkable(exported.rows),
          "the export answers each row with the view's figures, so comparing the two cannot tie the anonymous gift to its donor",
        ).toEqual(linkable(view.rows));
        expect(exported.totals).toEqual(view.totals);
        expect(exported.completeness).toEqual(view.completeness);

        for (const env of [view, exported]) {
          expect(JSON.stringify(env)).not.toContain(hidden.id);
        }

        await expect(
          members(restricted, "donors", giver, "usd"),
        ).resolves.toEqual([
          memberRow("posted", named.id, null, "2026-03-02", "usd", 1000),
        ]);
        await expect(
          members(restricted, "donors", "unassigned", "usd"),
        ).resolves.toEqual([
          memberRow("posted", hidden.id, null, "2026-03-03", "usd", 500),
        ]);

        const financeView = await report(finance, "donors");
        const financeExport = await exportReport(finance, "donors");

        expect(
          financeView.rows.map((r) => [r.group_id, r.currency, r.amount_cents]),
        ).toEqual([[giver, "usd", 1500]]);
        expect(
          financeExport.rows.map((r) => [
            r.group_id,
            r.currency,
            r.label,
            r.amount_cents,
            r.identity_withheld,
          ]),
        ).toEqual([[giver, "usd", "Split Giver", 1500, true]]);

        await expect(answersOfB()).resolves.toEqual(beforeB);
      }));

    it("exports funds and missionaries with search narrowing both slices and identity_withheld false on every row", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const restricted = await staff(db, A, "development");
        const financeB = await staff(db, B, "finance");

        const alphaFund = await fund(A, "Alpha Relief Fund", "organization");
        const betaFund = await fund(A, "Beta School Fund");
        const miriam = await namedWorker(A, "Miriam Cedar");
        const caleb = await namedWorker(A, "Caleb Harbor");

        const miriamFund = await fund(
          A,
          "Miriam Field Fund",
          "project",
          miriam,
        );

        const calebFund = await fund(A, "Caleb Field Fund", "project", caleb);
        const giver = await donor(A, "Slice Export Giver");

        await post(
          A,
          giver,
          "2026-03-04",
          [{ amount: 3000, fund: alphaFund }],
          {
            anonymous: true,
          },
        );
        await post(A, giver, "2026-03-05", [{ amount: 2500, fund: betaFund }]);
        await post(
          A,
          giver,
          "2026-03-06",
          [{ amount: 4000, fund: miriamFund }],
          { anonymous: true },
        );
        await post(A, giver, "2026-03-07", [{ amount: 2000, fund: calebFund }]);

        const fundB = await fund(B, "Alpha Relief Fund", "organization");
        const workerB = await namedWorker(B, "Miriam Cedar");
        const workerFundB = await fund(B, "Miriam B Fund", "project", workerB);
        const giverB = await donor(B, "Other Slice Donor");

        await post(B, giverB, "2026-03-04", [{ amount: 9000, fund: fundB }]);
        await post(B, giverB, "2026-03-05", [
          { amount: 8000, fund: workerFundB },
        ]);

        const sliceRows = (env: ExportEnvelope) =>
          env.rows.map((r) => [
            r.group_id,
            r.label,
            r.amount_cents,
            r.identity_withheld,
          ]);

        for (const who of [finance, restricted]) {
          const allFunds = await exportReport(who, "funds");
          expect(allFunds.purpose).toBe("export");
          expect(allFunds.completeness.complete).toBe(true);
          expect(sliceRows(allFunds)).toEqual([
            [miriamFund, "Miriam Field Fund", 4000, false],
            [alphaFund, "Alpha Relief Fund", 3000, false],
            [betaFund, "Beta School Fund", 2500, false],
            [calebFund, "Caleb Field Fund", 2000, false],
          ]);

          const searchedFunds = await exportReport(who, "funds", MARCH, {
            search: "alpha",
          });

          expect(sliceRows(searchedFunds)).toEqual([
            [alphaFund, "Alpha Relief Fund", 3000, false],
          ]);
          expect(must(searchedFunds.totals.slice[0]).amount_cents).toBe(3000);
          expect(must(searchedFunds.totals.organization[0]).given_cents).toBe(
            11_500,
          );

          const allWorkers = await exportReport(who, "missionaries");
          expect(allWorkers.purpose).toBe("export");
          expect(allWorkers.completeness.complete).toBe(true);
          expect(sliceRows(allWorkers)).toEqual([
            ["unassigned", "Unassigned missionary", 5500, false],
            [miriam, "Miriam Cedar", 4000, false],
            [caleb, "Caleb Harbor", 2000, false],
          ]);

          const searchedWorkers = await exportReport(
            who,
            "missionaries",
            MARCH,
            { search: "miriam" },
          );

          expect(sliceRows(searchedWorkers)).toEqual([
            [miriam, "Miriam Cedar", 4000, false],
          ]);
          expect(must(searchedWorkers.totals.slice[0]).amount_cents).toBe(4000);
          expect(must(searchedWorkers.totals.organization[0]).given_cents).toBe(
            11_500,
          );

          for (const env of [
            allFunds,
            searchedFunds,
            allWorkers,
            searchedWorkers,
          ]) {
            expect(
              env.rows.every((r) => Object.is(r.identity_withheld, false)),
            ).toBe(true);

            for (const bId of [fundB, workerB, workerFundB, giverB]) {
              expect(JSON.stringify(env)).not.toContain(bId);
            }
          }
        }

        const otherFunds = await exportReport(financeB, "funds", MARCH, {
          search: "alpha",
        });

        expect(sliceRows(otherFunds)).toEqual([
          [fundB, "Alpha Relief Fund", 9000, false],
        ]);

        const otherWorkers = await exportReport(
          financeB,
          "missionaries",
          MARCH,
          { search: "miriam" },
        );

        expect(sliceRows(otherWorkers)).toEqual([
          [workerB, "Miriam Cedar", 8000, false],
        ]);

        for (const aId of [alphaFund, betaFund, miriam, caleb, giver]) {
          expect(JSON.stringify(otherFunds)).not.toContain(aId);
          expect(JSON.stringify(otherWorkers)).not.toContain(aId);
        }
      }));

    it("fails an export with 55000 report_reference_unresolved on an unresolved worker or donor reference", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const restricted = await staff(db, A, "development");
        const financeB = await staff(db, B, "finance");

        const workerB = await namedWorker(B, "Resolved Worker B");

        const workerFundB = await fund(
          B,
          "Resolved Fund B",
          "project",
          workerB,
        );

        const giverB = await donor(B, "Resolved Donor B");
        await post(B, giverB, "2026-03-04", [
          { amount: 1000, fund: workerFundB },
        ]);

        const giverA = await donor(A, "Unresolved Reference Donor");
        const lostWorker = randomUUID();
        const lostWorkerGift = await legacy(A, giverA, 2200);
        await correct(A, lostWorkerGift, { missionaryId: lostWorker });

        for (const who of [finance, restricted]) {
          const failed = await call(who, "missionaries", MARCH, {
            purpose: "export",
          });

          expect([failed.code, failed.message]).toEqual([
            "55000",
            "report_reference_unresolved",
          ]);
        }

        const workerView = await report(finance, "missionaries");
        expect(workerView.rows).toMatchObject([
          { group_id: lostWorker, resolved: false },
        ]);
        expect(workerView.completeness).toEqual({
          complete: false,
          population_gift_count: 1,
          unresolved_reference_count: 1,
        });
        expect(
          (await exportReport(finance, "funds")).completeness.complete,
        ).toBe(true);

        const bWorkers = await exportReport(financeB, "missionaries");
        expect(bWorkers.completeness.complete).toBe(true);
        expect(bWorkers.rows.map((r) => r.group_id)).toEqual([workerB]);
        expect(JSON.stringify(bWorkers)).not.toContain(lostWorker);
        expect(JSON.stringify(bWorkers)).not.toContain(giverA);

        await role(db, null);
        await db.query(
          "ALTER TABLE public.donations DROP CONSTRAINT donations_donor_same_tenant_fk",
        );

        const lostDonor = randomUUID();
        await legacy(A, lostDonor, 2800);

        for (const who of [finance, restricted]) {
          const failed = await call(who, "donors", MARCH, {
            purpose: "export",
          });

          expect([failed.code, failed.message]).toEqual([
            "55000",
            "report_reference_unresolved",
          ]);
        }

        const donorView = await report(finance, "donors");
        expect(donorView.completeness).toEqual({
          complete: false,
          population_gift_count: 2,
          unresolved_reference_count: 1,
        });
        expect(
          donorView.rows.find((r) => r.group_id === lostDonor),
        ).toMatchObject({
          group_id: lostDonor,
          label: "Unnamed donor",
          resolved: false,
          amount_cents: 2800,
        });
        expect(
          (await exportReport(finance, "funds")).completeness.complete,
        ).toBe(true);

        const bDonors = await exportReport(financeB, "donors");
        expect(bDonors.completeness.complete).toBe(true);
        expect(bDonors.rows.map((r) => r.group_id)).toEqual([giverB]);
        expect(JSON.stringify(bDonors)).not.toContain(lostDonor);
        expect(JSON.stringify(bDonors)).not.toContain(giverA);
      }));

    it("keeps organization funds with their kind and class and leaves project, worker and system funds out", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const giver = await donor(A, "Fund Kind Giver");
        const general = await fund(A, "General fund", "organization");
        const purpose = await fund(A, "Purpose fund", "organization");
        const project = await fund(A, "Project fund");

        const workerFund = await fund(
          A,
          "Worker fund",
          "project",
          await worker(db, A, "standard"),
        );

        await role(db, null);
        await db.query(
          `UPDATE public.funds SET restriction_class = CASE id WHEN $1 THEN 'unrestricted' ELSE 'purpose_restricted' END
            WHERE id IN ($1, $2)`,
          [general, purpose],
        );

        await post(A, giver, "2026-03-02", [
          { amount: 5000, fund: general },
          { amount: 4000, fund: purpose },
          { amount: 3000, fund: project },
          { amount: 2000, fund: workerFund },
          { amount: 100, fee: true },
        ]);

        const system = await feeFund(db, A);
        await legacy(A, giver, 600, { fund: system });

        const env = await report(finance, "funds", MARCH, {
          fundKind: "organization",
        });

        expect(
          env.rows.map((r) => [
            r.group_id,
            r.fund_kind,
            readRow(r).restriction_class,
            r.amount_cents,
          ]),
        ).toEqual([
          [general, "organization", "unrestricted", 5000],
          [purpose, "organization", "purpose_restricted", 4000],
        ]);
        expect(env.totals.slice).toEqual([
          {
            currency: "usd",
            amount_cents: 9000,
            distinct_gift_count: 1,
            distinct_donor_count: 1,
          },
        ]);

        expect(
          (await report(finance, "funds")).rows.map((r) => [
            r.group_id,
            r.fund_kind,
          ]),
        ).toEqual([
          [general, "organization"],
          [purpose, "organization"],
          [project, null],
          [workerFund, null],
          [system, null],
        ]);
      }));

    it("walks pages that end in groups without a supported currency at every page size", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const giver = await donor(A, "Odd Page Giver");

        for (const cents of [700, 700, 900]) {
          const gift = await legacy(A, giver, cents, {
            fund: await fund(A, `Odd ${cents}`),
          });

          await correct(A, gift, { currency: "zzz" });
        }

        for (const cents of [700, 800]) {
          await post(A, giver, "2026-03-05", [
            { amount: cents, fund: await fund(A, `Usd ${cents}`) },
          ]);
        }

        const whole = await report(finance, "funds");
        expect(whole.rows.map((r) => [r.currency, r.amount_cents])).toEqual([
          ["usd", 800],
          ["usd", 700],
          [null, 900],
          [null, 700],
          [null, 700],
        ]);

        for (let take = 1; take <= whole.rows.length; take += 1) {
          await walkPages(finance, "funds", {}, take, whole);
        }
      }));

    it("returns the gifts behind an organization fund row, the same ones its gift count counts, across a split gift, a refund and a fund correction", () =>
      inTx(db, async () => {
        const { A } = await seedTwoTenants(db);
        const approver = await staff(db, A, "admin");
        const finance = await staff(db, A, "finance");
        const giver = await donor(A, "Member Giver");
        const first = await fund(A, "First organization fund", "organization");

        const second = await fund(
          A,
          "Second organization fund",
          "organization",
        );

        const project = await fund(A, "Member project fund");

        const split = await postThroughIntake(A, approver, [
          { amount: 6000, fund: first },
          { amount: 4000, fund: second },
          { amount: 300, fee: true },
        ]);

        const day = split.date;
        const period = [day, nextDay(day)] as const;

        const unlinked = await post(A, giver, day, [
          { amount: 2500, fund: first },
        ]);

        const refunded = await post(A, giver, day, [
          { amount: 5000, fund: first },
        ]);

        await entry(A, refunded.id, refunded.lines[0], -2000);

        const moved = await post(A, giver, day, [
          { amount: 7000, fund: first },
        ]);

        await changePosted(approver, moved.id, "fund_correction", {
          lineId: moved.lines[0],
          fundId: second,
        });

        const gone = await post(A, giver, day, [{ amount: 1000, fund: first }]);
        await entry(A, gone.id, gone.lines[0], -1000);
        await post(A, giver, day, [{ amount: 800, fund: project }]);

        const whole = await legacy(A, giver, 1500, { date: day, fund: first });
        const shared = await legacy(A, giver, 1000, { date: day, fund: first });
        await correct(A, shared, {
          designationLines: [
            { amountCents: 3, fundId: first },
            { amountCents: 1, fundId: second },
          ],
        });

        const euro = await legacy(A, giver, 900, {
          date: day,
          fund: first,
          currency: "eur",
        });

        const filters = { fundKind: "organization" };
        const env = await report(finance, "funds", period, filters);

        expect(
          env.rows.map((r) => [
            r.group_id,
            r.currency,
            r.amount_cents,
            r.gift_count,
          ]),
        ).toEqual([
          [first, "eur", 900, 1],
          [first, "usd", 13_750, 5],
          [second, "usd", 11_250, 3],
        ]);

        const expectedMember = (
          source: Member["source"],
          gift: string,
          donation: string | null,
          currency: string,
          cents: number,
        ): Member => ({
          source,
          gift_id: gift,
          donation_id: donation,
          canonical_date: day,
          currency,
          amount_cents: cents,
        });

        const expected = {
          [`${first}:usd`]: byMemberKey([
            expectedMember("posted", split.id, split.donation, "usd", 6000),
            expectedMember("posted", unlinked.id, null, "usd", 2500),
            expectedMember("posted", refunded.id, null, "usd", 3000),
            expectedMember("legacy", whole, whole, "usd", 1500),
            expectedMember("legacy", shared, shared, "usd", 750),
          ]),
          [`${first}:eur`]: [expectedMember("legacy", euro, euro, "eur", 900)],
          [`${second}:usd`]: byMemberKey([
            expectedMember("posted", split.id, split.donation, "usd", 4000),
            expectedMember("posted", moved.id, null, "usd", 7000),
            expectedMember("legacy", shared, shared, "usd", 250),
          ]),
        };

        expect(split.donation).toBeTruthy();

        for (const row of env.rows) {
          const want = must(expected[`${row.group_id}:${row.currency}`]);

          const got = await members(
            approver,
            "funds",
            row.group_id,
            row.currency,
            period,
            filters,
          );

          expect(got).toEqual(want);
          expect(got).toHaveLength(row.gift_count);
          expect(got.reduce((sum, m) => sum + m.amount_cents, 0)).toBe(
            row.amount_cents,
          );

          for (const take of [1, 2, want.length]) {
            const walked: Member[] = [];
            let after: [string | null, string | null] = [null, null];

            const turn = pageGuard(
              `fund members take ${take}`,
              want.length,
              take,
            );

            for (;;) {
              turn(after);

              const page = await members(
                approver,
                "funds",
                row.group_id,
                row.currency,
                period,
                filters,
                after,
                take,
              );

              expect(page.length).toBeLessThanOrEqual(take);

              if (page.length === 0) {
                break;
              }

              walked.push(...page);
              const last = must(page.at(-1));
              after = [last.source, last.gift_id];
            }

            expect(walked, `take ${take}`).toEqual(want);
          }
        }

        await expect(
          members(approver, "funds", project, "usd", period, filters),
        ).resolves.toEqual([]);
        await expect(
          members(approver, "funds", first, null, period, filters),
        ).resolves.toEqual([]);
      }));

    it("returns the gifts behind missionary and donor report rows, including donor-paid fees on donors and excluding them on missionaries", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const financeB = await staff(db, B, "finance");

        const workerA = await namedWorker(A, "Hannah Support");
        const wFund1 = await fund(A, "Hannah Primary", "project", workerA);
        const wFund2 = await fund(A, "Hannah Travel", "project", workerA);
        const giverA = await donor(A, "Worker Slice Donor");

        const withFee = await post(A, giverA, "2026-03-04", [
          { amount: 10_000, fund: wFund1 },
          { amount: 300, fee: true },
        ]);

        const splitWorker = await post(A, giverA, "2026-03-05", [
          { amount: 4000, fund: wFund1 },
          { amount: 2000, fund: wFund2 },
          { amount: 150, fee: true },
        ]);

        const feeOnly = await post(A, giverA, "2026-03-06", [
          { amount: 5000, fund: wFund1 },
          { amount: 200, fee: true },
        ]);

        await entry(A, feeOnly.id, feeOnly.lines[0], -5000);

        const legacyWorker = await legacy(A, giverA, 1500, {
          date: "2026-03-07",
          fund: wFund1,
        });

        await correct(A, legacyWorker, { missionaryId: workerA });

        const workerB = await namedWorker(B, "Other Org Worker");
        const wFundB = await fund(B, "Other Worker Fund", "project", workerB);
        const giverB = await donor(B, "Other Org Member Donor");

        const giftB = await post(B, giverB, "2026-03-04", [
          { amount: 9000, fund: wFundB },
          { amount: 250, fee: true },
        ]);

        const workerReport = await report(finance, "missionaries");
        expect(figures(workerReport)).toEqual([
          [workerA, "usd", 17_500, 0, 17_500, 3, 1],
        ]);

        const wantWorkerMembers = byMemberKey([
          memberRow("posted", withFee.id, null, "2026-03-04", "usd", 10_000),
          memberRow("posted", splitWorker.id, null, "2026-03-05", "usd", 6000),
          memberRow(
            "legacy",
            legacyWorker,
            legacyWorker,
            "2026-03-07",
            "usd",
            1500,
          ),
        ]);

        const gotWorkerMembers = await members(
          finance,
          "missionaries",
          workerA,
          "usd",
        );

        expect(gotWorkerMembers).toEqual(wantWorkerMembers);
        expect(gotWorkerMembers).toHaveLength(
          must(workerReport.rows[0]).gift_count,
        );
        expect(
          gotWorkerMembers.reduce((sum, m) => sum + m.amount_cents, 0),
        ).toBe(must(workerReport.rows[0]).amount_cents);

        const donorReport = await report(finance, "donors");
        expect(figures(donorReport)).toEqual([
          [giverA, "usd", 17_500, 650, 18_150, 4, 1],
        ]);

        const wantDonorMembers = byMemberKey([
          memberRow("posted", withFee.id, null, "2026-03-04", "usd", 10_300),
          memberRow("posted", splitWorker.id, null, "2026-03-05", "usd", 6150),
          memberRow("posted", feeOnly.id, null, "2026-03-06", "usd", 200),
          memberRow(
            "legacy",
            legacyWorker,
            legacyWorker,
            "2026-03-07",
            "usd",
            1500,
          ),
        ]);

        const gotDonorMembers = await members(finance, "donors", giverA, "usd");

        expect(gotDonorMembers).toEqual(wantDonorMembers);
        expect(gotDonorMembers).toHaveLength(
          must(donorReport.rows[0]).gift_count,
        );
        expect(
          gotDonorMembers.reduce((sum, m) => sum + m.amount_cents, 0),
        ).toBe(must(donorReport.rows[0]).amount_cents);

        for (const [slice, group, want] of [
          ["missionaries", workerA, wantWorkerMembers],
          ["donors", giverA, wantDonorMembers],
        ] as const) {
          for (const take of [1, 2, want.length]) {
            const walked: Member[] = [];
            let after: [string | null, string | null] = [null, null];

            const turn = pageGuard(
              `${slice} members take ${take}`,
              want.length,
              take,
            );

            for (;;) {
              turn(after);

              const page = await members(
                finance,
                slice,
                group,
                "usd",
                MARCH,
                {},
                after,
                take,
              );

              expect(page.length).toBeLessThanOrEqual(take);

              if (page.length === 0) {
                break;
              }

              walked.push(...page);
              const last = must(page.at(-1));
              after = [last.source, last.gift_id];
            }

            expect(walked, `${slice} take ${take}`).toEqual(want);
          }
        }

        await expect(
          members(financeB, "missionaries", workerA, "usd"),
        ).resolves.toEqual([]);
        await expect(
          members(financeB, "donors", giverA, "usd"),
        ).resolves.toEqual([]);
        await expect(
          members(finance, "missionaries", workerB, "usd"),
        ).resolves.toEqual([]);
        await expect(
          members(finance, "donors", giverB, "usd"),
        ).resolves.toEqual([]);
        await expect(
          members(financeB, "missionaries", workerB, "usd"),
        ).resolves.toEqual([
          memberRow("posted", giftB.id, null, "2026-03-04", "usd", 9000),
        ]);
        await expect(
          members(financeB, "donors", giverB, "usd"),
        ).resolves.toEqual([
          memberRow("posted", giftB.id, null, "2026-03-04", "usd", 9250),
        ]);
      }));

    it("returns an empty members result without error when a restricted caller passes a hidden donor id", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const restricted = await staff(db, A, "development");
        const settings = await staff(db, A, "development");
        const finance = await staff(db, A, "finance");
        const restrictedB = await staff(db, B, "development");
        const financeB = await staff(db, B, "finance");

        await role(db, null);
        await db.query(
          "ALTER TABLE public.donations DROP CONSTRAINT donations_identity_inputs_check",
        );

        const hiddenPosted = await donor(A, "Hidden Posted Member");
        const hiddenLegacy = await donor(A, "Hidden Legacy Member");

        const prefPublic = await donor(A, "Hidden Public Pref Member", {
          defaultAnonymousToPublic: true,
        });

        const prefRecipient = await donor(A, "Hidden Recipient Pref Member", {
          defaultAnonymousToRecipient: true,
        });

        const visible = await donor(A, "Visible Named Member");

        const postedAnon = await post(
          A,
          hiddenPosted,
          "2026-03-02",
          [{ amount: 1100 }, { amount: 50, fee: true }],
          { anonymous: true },
        );

        const legacyAnon = await legacy(A, hiddenLegacy, 1200, {
          date: "2026-03-03",
          anonymous: true,
        });

        const legacyPublic = await legacy(A, prefPublic, 1300, {
          date: "2026-03-04",
        });

        const legacyRecipient = await legacy(A, prefRecipient, 1400, {
          date: "2026-03-05",
        });

        const visiblePosted = await post(A, visible, "2026-03-06", [
          { amount: 1500 },
        ]);

        const donorB = await donor(B, "Other Org Hidden Donor");

        const giftBAnon = await post(
          B,
          donorB,
          "2026-03-02",
          [{ amount: 9900 }],
          {
            anonymous: true,
          },
        );

        for (const hiddenId of [
          hiddenPosted,
          hiddenLegacy,
          prefPublic,
          prefRecipient,
          randomUUID(),
        ]) {
          const result = await callMembers(
            restricted,
            "donors",
            hiddenId,
            "usd",
          );

          expect(result.ok, result.message).toBe(true);
          expect(result.rows, hiddenId).toEqual([]);
        }

        await expect(
          members(restricted, "donors", visible, "usd"),
        ).resolves.toEqual([
          memberRow(
            "posted",
            visiblePosted.id,
            null,
            "2026-03-06",
            "usd",
            1500,
          ),
        ]);

        await expect(
          members(restricted, "donors", "unassigned", "usd"),
        ).resolves.toEqual(
          byMemberKey([
            memberRow("posted", postedAnon.id, null, "2026-03-02", "usd", 1150),
            memberRow(
              "legacy",
              legacyAnon,
              legacyAnon,
              "2026-03-03",
              "usd",
              1200,
            ),
            memberRow(
              "legacy",
              legacyPublic,
              legacyPublic,
              "2026-03-04",
              "usd",
              1300,
            ),
            memberRow(
              "legacy",
              legacyRecipient,
              legacyRecipient,
              "2026-03-05",
              "usd",
              1400,
            ),
          ]),
        );

        await withCapability(
          "contributions.manage_settings",
          { grantTo: settings.assignment },
          async () => {
            const hiddenPostedResult = await callMembers(
              settings,
              "donors",
              hiddenPosted,
              "usd",
            );

            expect(hiddenPostedResult.ok, hiddenPostedResult.message).toBe(
              true,
            );
            expect(hiddenPostedResult.rows).toEqual([]);
            await expect(
              members(settings, "donors", hiddenLegacy, "usd"),
            ).resolves.toEqual([
              memberRow(
                "legacy",
                legacyAnon,
                legacyAnon,
                "2026-03-03",
                "usd",
                1200,
              ),
            ]);
            await expect(
              members(settings, "donors", "unassigned", "usd"),
            ).resolves.toEqual([
              memberRow(
                "posted",
                postedAnon.id,
                null,
                "2026-03-02",
                "usd",
                1150,
              ),
            ]);
          },
        );

        await expect(
          members(finance, "donors", hiddenPosted, "usd"),
        ).resolves.toEqual([
          memberRow("posted", postedAnon.id, null, "2026-03-02", "usd", 1150),
        ]);
        await expect(
          members(finance, "donors", hiddenLegacy, "usd"),
        ).resolves.toEqual([
          memberRow(
            "legacy",
            legacyAnon,
            legacyAnon,
            "2026-03-03",
            "usd",
            1200,
          ),
        ]);
        await expect(
          members(finance, "donors", prefPublic, "usd"),
        ).resolves.toEqual([
          memberRow(
            "legacy",
            legacyPublic,
            legacyPublic,
            "2026-03-04",
            "usd",
            1300,
          ),
        ]);
        await expect(
          members(finance, "donors", prefRecipient, "usd"),
        ).resolves.toEqual([
          memberRow(
            "legacy",
            legacyRecipient,
            legacyRecipient,
            "2026-03-05",
            "usd",
            1400,
          ),
        ]);

        for (const aDonor of [
          hiddenPosted,
          hiddenLegacy,
          prefPublic,
          prefRecipient,
          visible,
        ]) {
          await expect(
            members(financeB, "donors", aDonor, "usd"),
          ).resolves.toEqual([]);
        }

        await expect(
          members(restrictedB, "donors", "unassigned", "usd"),
        ).resolves.toEqual([
          memberRow("posted", giftBAnon.id, null, "2026-03-02", "usd", 9900),
        ]);
      }));

    it("returns the gifts behind a positive report row with a null currency", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const financeB = await staff(db, B, "finance");

        const orgFundA = await fund(A, "Null Currency Fund A", "organization");
        const giverA = await donor(A, "Null Currency Donor A");

        const odd1 = await legacy(A, giverA, 3000, {
          date: "2026-03-04",
          fund: orgFundA,
        });

        await correct(A, odd1, { currency: "zzz" });

        const odd2 = await legacy(A, giverA, 1500, {
          date: "2026-03-05",
          fund: orgFundA,
        });

        await correct(A, odd2, { currency: "qqq" });

        const usdGift = await legacy(A, giverA, 2000, {
          date: "2026-03-06",
          fund: orgFundA,
          currency: "usd",
        });

        const orgFundB = await fund(B, "Null Currency Fund B", "organization");
        const giverB = await donor(B, "Null Currency Donor B");

        const oddB = await legacy(B, giverB, 7000, {
          date: "2026-03-04",
          fund: orgFundB,
        });

        await correct(B, oddB, { currency: "zzz" });

        const fundReport = await report(finance, "funds");
        expect(
          fundReport.rows.map((r) => [
            r.group_id,
            r.currency,
            r.amount_cents,
            r.gift_count,
          ]),
        ).toEqual([
          [orgFundA, "usd", 2000, 1],
          [orgFundA, null, 4500, 2],
        ]);

        const wantNull = byMemberKey([
          memberRow("legacy", odd1, odd1, "2026-03-04", null, 3000),
          memberRow("legacy", odd2, odd2, "2026-03-05", null, 1500),
        ]);

        const fundNull = await members(finance, "funds", orgFundA, null, MARCH);
        expect(fundNull).toEqual(wantNull);
        expect(fundNull.reduce((sum, m) => sum + m.amount_cents, 0)).toBe(4500);

        const donorNull = await members(finance, "donors", giverA, null, MARCH);
        expect(donorNull).toEqual(wantNull);

        await expect(
          members(finance, "funds", orgFundA, "usd", MARCH),
        ).resolves.toEqual([
          memberRow("legacy", usdGift, usdGift, "2026-03-06", "usd", 2000),
        ]);

        const firstNullPage = await members(
          finance,
          "funds",
          orgFundA,
          null,
          MARCH,
          {},
          [null, null],
          1,
        );

        expect(firstNullPage).toEqual([wantNull[0]]);

        const secondNullPage = await members(
          finance,
          "funds",
          orgFundA,
          null,
          MARCH,
          {},
          [must(firstNullPage[0]).source, must(firstNullPage[0]).gift_id],
          1,
        );

        expect(secondNullPage).toEqual([wantNull[1]]);

        await expect(
          members(financeB, "funds", orgFundA, null, MARCH),
        ).resolves.toEqual([]);
        await expect(
          members(financeB, "donors", giverA, null, MARCH),
        ).resolves.toEqual([]);
        await expect(
          members(finance, "funds", orgFundB, null, MARCH),
        ).resolves.toEqual([]);
        await expect(
          members(financeB, "funds", orgFundB, null, MARCH),
        ).resolves.toEqual([
          memberRow("legacy", oddB, oddB, "2026-03-04", null, 7000),
        ]);
      }));

    it("follows partial and full refunds driven through the product refund command in report rows and members", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const approver = await staff(db, A, "admin");
        const finance = await staff(db, A, "finance");
        const approverB = await staff(db, B, "admin");
        const financeB = await staff(db, B, "finance");

        const first = await fund(A, "Refund Command Fund One", "organization");
        const second = await fund(A, "Refund Command Fund Two", "organization");
        const fundB = await fund(B, "Refund Command Fund B", "organization");

        const split = await postThroughIntake(A, approver, [
          { amount: 6000, fund: first },
          { amount: 4000, fund: second },
          { amount: 300, fee: true },
        ]);

        const fullGift = await postThroughIntake(A, approver, [
          { amount: 3000, fund: first },
        ]);

        const giftB = await postThroughIntake(B, approverB, [
          { amount: 4500, fund: fundB },
        ]);

        expect(fullGift.date).toBe(split.date);
        expect(fullGift.donor).not.toBe(split.donor);

        const day = split.date;
        const period = [day, nextDay(day)] as const;
        const filters = { fundKind: "organization" };

        await expect(
          members(approver, "funds", first, "usd", period, filters),
        ).resolves.toEqual(
          byMemberKey([
            memberRow("posted", split.id, split.donation, day, "usd", 6000),
            memberRow(
              "posted",
              fullGift.id,
              fullGift.donation,
              day,
              "usd",
              3000,
            ),
          ]),
        );
        await expect(
          members(approver, "donors", split.donor, "usd", period),
        ).resolves.toEqual([
          memberRow("posted", split.id, split.donation, day, "usd", 10_300),
        ]);

        await refundThroughProduct(A, approver, split, 2000, {
          [String(split.lines[0])]: 2000,
        });

        const afterPartial = await report(finance, "funds", period, filters);
        expect(
          afterPartial.rows.map((r) => [
            r.group_id,
            r.amount_cents,
            r.gift_count,
          ]),
        ).toEqual([
          [first, 7000, 2],
          [second, 4000, 1],
        ]);
        await expect(
          members(approver, "funds", first, "usd", period, filters),
        ).resolves.toEqual(
          byMemberKey([
            memberRow("posted", split.id, split.donation, day, "usd", 4000),
            memberRow(
              "posted",
              fullGift.id,
              fullGift.donation,
              day,
              "usd",
              3000,
            ),
          ]),
        );
        await expect(
          members(approver, "funds", second, "usd", period, filters),
        ).resolves.toEqual([
          memberRow("posted", split.id, split.donation, day, "usd", 4000),
        ]);
        await expect(
          members(approver, "donors", split.donor, "usd", period),
        ).resolves.toEqual([
          memberRow("posted", split.id, split.donation, day, "usd", 8300),
        ]);

        await refundThroughProduct(A, approver, fullGift, 3000);

        const afterFull = await report(finance, "funds", period, filters);

        const remaining: [string, number, number][] = [
          [first, 4000, 1],
          [second, 4000, 1],
        ];

        expect(
          afterFull.rows.map((r) => [r.group_id, r.amount_cents, r.gift_count]),
        ).toEqual(remaining.sort((x, y) => (x[0] < y[0] ? -1 : 1)));
        await expect(
          members(approver, "funds", first, "usd", period, filters),
        ).resolves.toEqual([
          memberRow("posted", split.id, split.donation, day, "usd", 4000),
        ]);
        await expect(
          members(approver, "donors", fullGift.donor, "usd", period),
        ).resolves.toEqual([]);

        await expect(
          members(financeB, "funds", first, "usd", period, filters),
        ).resolves.toEqual([]);
        await expect(
          members(financeB, "donors", split.donor, "usd", period),
        ).resolves.toEqual([]);
        await expect(
          members(
            financeB,
            "funds",
            fundB,
            "usd",
            [giftB.date, nextDay(giftB.date)],
            filters,
          ),
        ).resolves.toEqual([
          memberRow(
            "posted",
            giftB.id,
            giftB.donation,
            giftB.date,
            "usd",
            4500,
          ),
        ]);
      }));

    it("refuses both report functions to callers outside staff report access before any input check, and the members to staff who do not manage gifts", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const financeB = await staff(db, B, "finance");
        await post(A, await donor(A, "Refused Giver"), "2026-03-02", [
          { amount: 2000 },
        ]);

        const badReport = (who: Staff) =>
          call(who, "bogus", MARCH, { unknown: true }, "{}", 0);

        const badMembers = (who: Staff) =>
          callMembers(
            who,
            "bogus",
            null,
            null,
            MARCH,
            { unknown: true },
            ["x", null],
            0,
          );

        await role(db, "anon");

        for (const sql of [
          "SELECT public.staff_giving_report('bogus', NULL, NULL, '{}'::jsonb, NULL, 0)",
          "SELECT * FROM public.staff_giving_report_members('bogus', NULL, NULL, NULL, NULL, '{}'::jsonb, NULL, NULL, 0)",
        ]) {
          expect((await attempt(db, sql)).code, sql).toBe("42501");
        }

        await role(db, null);

        const revoked = await staff(db, A, "development");
        const revokedActive = await staff(db, A, "development");

        const callers: [string, Staff][] = [
          ["donor", await member(A, "donor")],
          ["missionary", await member(A, "missionary")],
          ["revoked staff", revoked],
          ["revoked_at with active flag", revokedActive],
        ];

        await role(db, null);
        await db.query(
          "UPDATE authz.memberships SET is_active = false WHERE id = $1",
          [revoked.assignment],
        );
        await db.query(
          "ALTER TABLE authz.memberships DROP CONSTRAINT authz_memberships_live_chk",
        );
        await db.query(
          "ALTER TABLE authz.memberships DISABLE TRIGGER authz_memberships_lifecycle",
        );
        await db.query(
          "UPDATE authz.memberships SET revoked_at = now(), is_active = true WHERE id = $1",
          [revokedActive.assignment],
        );
        await db.query(
          "ALTER TABLE authz.memberships ENABLE TRIGGER authz_memberships_lifecycle",
        );

        const stampedState = must(
          (
            await db.query<{ is_active: boolean; has_revoked_at: boolean }>(
              "SELECT is_active, revoked_at IS NOT NULL AS has_revoked_at FROM authz.memberships WHERE id = $1",
              [revokedActive.assignment],
            )
          ).rows[0],
        );

        expect(stampedState).toEqual({
          is_active: true,
          has_revoked_at: true,
        });

        for (const [label, who] of callers) {
          expect((await badReport(who)).code, `report ${label}`).toBe("42501");
          expect((await badMembers(who)).code, `members ${label}`).toBe(
            "42501",
          );
        }

        expect(
          (await call(revokedActive, "funds", MARCH)).code,
          "valid report with revoked_at and is_active true",
        ).toBe("42501");
        expect(
          (await callMembers(revokedActive, "funds", A.fund, "usd")).code,
          "valid members with revoked_at and is_active true",
        ).toBe("42501");

        for (const capability of ["admin.reports.view", "admin.crm.manage"]) {
          await withCapability(capability, "refused", async () => {
            expect((await badReport(finance)).code, capability).toBe("42501");
            expect((await badMembers(finance)).code, capability).toBe("42501");
          });
        }

        await withCapability("admin.gifts.manage", "refused", async () => {
          expect(
            (await badMembers(finance)).code,
            "missing admin.gifts.manage with bad arguments",
          ).toBe("42501");
          expect(
            (await callMembers(finance, "funds", A.fund, "usd")).code,
          ).toBe("42501");
          expect((await call(finance, "funds", MARCH)).ok).toBe(true);
        });

        expect((await report(financeB, "funds")).rows).toEqual([]);
        await expect(
          members(financeB, "funds", A.fund, "usd"),
        ).resolves.toEqual([]);

        const gift = randomUUID();

        type MemberQuery =
          Parameters<typeof callMembers> extends [Staff, ...infer Args]
            ? Args
            : never;

        const invalidQueries: [string, MemberQuery][] = [
          ["unknown slice", ["people", A.fund, "usd"]],
          ["sync failures", ["sync-failures", A.fund, "usd"]],
          ["no group", ["funds", null, "usd"]],
          ["empty group", ["funds", "", "usd"]],
          [
            "export purpose",
            ["funds", A.fund, "usd", MARCH, { purpose: "export" }],
          ],
          [
            "unknown filter",
            ["funds", A.fund, "usd", MARCH, { dateFrom: "x" }],
          ],
          [
            "reversed period",
            ["funds", A.fund, "usd", ["2026-03-02", "2026-03-01"]],
          ],
          [
            "cursor without gift",
            ["funds", A.fund, "usd", MARCH, {}, ["posted", null]],
          ],
          [
            "cursor without source",
            ["funds", A.fund, "usd", MARCH, {}, [null, gift]],
          ],
          [
            "cursor of no source",
            ["funds", A.fund, "usd", MARCH, {}, ["imported", gift]],
          ],
          ["take 0", ["funds", A.fund, "usd", MARCH, {}, [null, null], 0]],
          [
            "take 1001",
            ["funds", A.fund, "usd", MARCH, {}, [null, null], 1001],
          ],
        ];

        for (const [label, args] of invalidQueries) {
          const refused = await callMembers(finance, ...args);

          expect(refused.code, label).toBe("22023");
        }

        await expect(
          members(finance, "funds", A.fund, "usd", MARCH, {}, [
            "posted",
            "ffffffff-ffff-ffff-ffff-ffffffffffff",
          ]),
        ).resolves.toEqual([]);
      }));

    it("gives a caller of one organization nothing of another's from either function, by group, currency or cursor", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const financeA = await staff(db, A, "finance");
        const financeB = await staff(db, B, "finance");
        const giverA = await donor(A, "Isolated A");
        const giverB = await donor(B, "Isolated B");

        const giftA = await post(A, giverA, "2026-03-02", [{ amount: 2000 }]);
        await post(A, await donor(A, "Isolated A2"), "2026-03-02", [
          { amount: 1000 },
        ]);
        const giftB = await post(B, giverB, "2026-03-02", [{ amount: 9000 }]);
        const euroB = await legacy(B, giverB, 4000, { currency: "eur" });
        const projectB = await fund(B, "Elsewhere fund");
        await post(B, giverB, "2026-03-03", [{ amount: 3000, fund: projectB }]);

        const bIds = [giverB, giftB.id, euroB, projectB, B.fund];

        const ownB = await members(financeB, "funds", B.fund, "eur");
        expect(ownB.map((m) => m.gift_id)).toEqual([euroB]);

        for (const [group, currency] of [
          [B.fund, "usd"],
          [B.fund, "eur"],
          [projectB, "usd"],
          [A.fund, "eur"],
          [giverB, "usd"],
        ] as const) {
          for (const slice of ["funds", "donors"]) {
            await expect(
              members(financeA, slice, group, currency),
              `${slice} ${group} ${currency}`,
            ).resolves.toEqual([]);
          }
        }

        const afterB = await members(
          financeA,
          "funds",
          A.fund,
          "usd",
          MARCH,
          {},
          ["posted", giftB.id],
        );

        expect(afterB.every((m) => !bIds.includes(m.gift_id))).toBe(true);
        expect(
          (await members(financeA, "funds", A.fund, "usd")).map(
            (m) => m.gift_id,
          ),
        ).toContain(giftA.id);

        const pageB = await exportReport(
          financeB,
          "donors",
          MARCH,
          {},
          null,
          1,
        );

        expect(pageB.next_key).not.toBeNull();
        expect(
          (
            await call(
              financeA,
              "donors",
              MARCH,
              { purpose: "export" },
              pageB.next_key,
              1,
            )
          ).code,
        ).toBe("22023");

        const exported = await exportReport(financeA, "donors");
        const viewed = await report(financeA, "funds");

        for (const id of bIds) {
          expect(JSON.stringify(exported)).not.toContain(id);
          expect(JSON.stringify(viewed)).not.toContain(id);
        }
      }));

    it("keeps custom plans keyed by organization and date through repeated prepared calls on two slices, accepting bitmap index plans and refusing sequential scans, as unrelated gifts grow", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const giver = await donor(A, "Planned Giver");
        const other = await donor(A, "Busy Other Giver");
        const otherB = await donor(B, "Busy Giver Elsewhere");

        const gift = await post(A, giver, "2026-03-10", [
          { amount: 4000 },
          { amount: 120, fee: true },
        ]);

        await entry(A, gift.id, gift.lines[0], -500);
        await legacy(A, giver, 900, { date: "2026-03-10" });

        let tenantPostedGifts = 1;

        async function seedOthers(count: number) {
          await role(db, null);

          for (const [side, donorId] of [
            [A, other],
            [B, otherB],
          ] as const) {
            await db.query(
              `WITH heads AS (
                 INSERT INTO public.posted_gifts(tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
                   amount,currency,gift_date,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
                 SELECT $1,gen_random_uuid()::text,'manual',$2,$3,700,'usd',CASE WHEN n % 2 = 0 THEN DATE '2026-01-01' + (n % 60) ELSE DATE '2026-03-12' + (n % 60) END,
                   'issuer_tax_id_missing','issuer_tax_id_missing','human'
                   FROM generate_series(1,$5::int) AS n RETURNING id
               ), lines AS (
                 INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount)
                 SELECT $1,id,$3,'usd',1,$4,700 FROM heads RETURNING id,posted_gift_id
               )
               INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
                 currency,entry_kind,amount_delta_cents,source_key)
               SELECT $1,posted_gift_id,id,$3,'usd','refund_reversal',-5,gen_random_uuid()::text FROM lines`,
              [side.tenant, donorId, side.entity, side.fund, count],
            );
            await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
            await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);
            await db.query(
              `INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status, gift_date, intake_format)
               SELECT $1, $2, 700, 'usd', 'completed', CASE WHEN n % 2 = 0 THEN DATE '2026-01-01' + (n % 60) ELSE DATE '2026-03-12' + (n % 60) END, 'legacy_header'
                 FROM generate_series(1, $3::int) AS n`,
              [side.tenant, donorId, count],
            );
          }

          await db.query(
            "ANALYZE public.posted_gifts, public.posted_gift_lines, public.posted_gift_entries, public.donations, public.contribution_adjustments, public.posted_gift_successors, public.funds",
          );
          tenantPostedGifts += count;
        }

        async function preparedCalls(
          name: string,
          slice = "donors",
          plannerSql = "",
          callCount = 8,
        ) {
          const plans: PlanNode[][] = [];

          await role(db, null);

          if (plannerSql) {
            await db.query("SAVEPOINT planner_override");
          }

          await db.query(`LOAD 'auto_explain';
            SET LOCAL auto_explain.log_level = '${planLevel}';
            SET LOCAL auto_explain.log_analyze=on; SET LOCAL auto_explain.log_timing=off;
            SET LOCAL auto_explain.log_nested_statements=on; SET LOCAL auto_explain.log_format='json';
            SET LOCAL auto_explain.log_buffers=on;
            SET LOCAL client_min_messages='log'; SET LOCAL auto_explain.log_min_duration=0`);

          if (plannerSql) {
            await db.query(plannerSql);
          }

          const sessionId = await fixtureSessionId(
            db,
            "authenticated",
            finance.user,
            finance.tenant,
          );

          await db.query(
            `SELECT set_config('request.jwt.claims', $1, true),
                    set_config('request.jwt.claim.sub', '', true),
                    set_config('request.headers', $2, true)`,
            [
              JSON.stringify({
                session_id: sessionId,
                sub: finance.user,
                role: "authenticated",
              }),
              JSON.stringify({
                "x-asym-tenant": finance.tenant,
                "x-asym-assignment": finance.assignment,
              }),
            ],
          );

          try {
            for (let n = 0; n < callCount; n += 1) {
              const period: (string | null)[] =
                n % 2 === 0 ? ["2026-03-10", "2026-03-11"] : [null, null];

              const { rows, statements } = await preparedReportCall(
                db,
                {
                  name,
                  text: "SELECT public.staff_giving_report($3, $1::date, $2::date) AS e",
                  values: [...period, slice],
                },
                period[0] === null ? tenantPostedGifts : 1,
              );

              const result = reportEnvelope.parse(readRow(rows[0]).e);
              expect(result.rows.length).toBeGreaterThan(0);
              plans.push(statements);
            }
          } finally {
            await role(db, null);
            await db.query("DEALLOCATE ALL");
            await db.query("SET LOCAL auto_explain.log_min_duration=-1");

            if (plannerSql) {
              await db.query("ROLLBACK TO SAVEPOINT planner_override");
            }
          }

          return plans;
        }

        const allTime = (calls: PlanNode[][]) => {
          const statements = must(calls[1]);

          return {
            statements: statements.length,
            sharedHits: Math.max(
              ...statements.map((plan) => plan["Shared Hit Blocks"] ?? 0),
            ),
          };
        };

        await seedOthers(400);
        const small = await preparedCalls("giving_report_small");

        const smallFunds = await preparedCalls("giving_report_funds", "funds");

        for (const [index, statements] of [
          ...small.entries(),
          ...smallFunds.entries(),
        ]) {
          expect(
            planProblems(statements, index % 2 === 0, `call ${index + 1}`),
            `call ${index + 1} keyed plans`,
          ).toEqual([]);
        }

        const indexedRelations = [
          "donations",
          "posted_gifts",
          "posted_gift_lines",
          "posted_gift_entries",
        ] as const;

        const [bitmapStatements] = await preparedCalls(
          "giving_report_bitmap",
          "donors",
          "SET LOCAL enable_indexscan = off; SET LOCAL enable_indexonlyscan = off; SET LOCAL enable_seqscan = off;",
          1,
        );

        const bitmapNodes = must(bitmapStatements).flatMap(flattenPlan);

        for (const relation of indexedRelations) {
          expect(
            bitmapNodes.some(
              (s) =>
                s["Relation Name"] === relation &&
                s["Node Type"] === "Bitmap Heap Scan",
            ),
            `forced bitmap call must scan ${relation} with Bitmap Heap Scan`,
          ).toBe(true);
        }

        expect(
          planProblems(must(bitmapStatements), true, "forced bitmap call"),
          "forced bitmap plan must pass the keyed plan checker",
        ).toEqual([]);

        const [seqStatements] = await preparedCalls(
          "giving_report_seq",
          "donors",
          "SET LOCAL enable_indexscan = off; SET LOCAL enable_indexonlyscan = off; SET LOCAL enable_bitmapscan = off;",
          1,
        );

        const seqProblems = planProblems(
          must(seqStatements),
          true,
          "forced sequential call",
        );

        for (const relation of indexedRelations) {
          expect(
            seqProblems.some(
              (problem) =>
                problem.includes(relation) && problem.includes("Seq Scan"),
            ),
            `forced sequential call must report Seq Scan on ${relation}: ${seqProblems.join("; ")}`,
          ).toBe(true);
        }

        expect(
          examinedProblems(must(seqStatements), "forced sequential call").map(
            (problem) => problem.split(" ")[3],
          ),
          "reading other organizations' and other days' rows must break the row bound",
        ).toEqual(expect.arrayContaining([...indexedRelations]));

        await seedOthers(3600);
        const large = await preparedCalls("giving_report_large");

        for (const [index, statements] of large.entries()) {
          expect(
            planProblems(
              statements,
              index % 2 === 0,
              `large call ${index + 1}`,
            ),
            `large call ${index + 1} keyed plans`,
          ).toEqual([]);
        }

        for (const index of [0, 2, 4, 6]) {
          const [few, many] = [must(small[index]), must(large[index])];

          for (const [phase, statements] of [
            ["about 800", few],
            ["about 8,000", many],
          ] as const) {
            expect(
              examinedProblems(statements, `one-day call ${index + 1}`),
              `at ${phase} gifts ${ONE_DAY_READS}`,
            ).toEqual([]);
          }

          console.info(
            `one-day call ${index + 1}: rows examined ${JSON.stringify(examinedTotals(few))} -> ${JSON.stringify(examinedTotals(many))}`,
          );
        }

        const [smallAllTime, largeAllTime] = [allTime(small), allTime(large)];
        console.info(
          `all-time call, measured not asserted: ${smallAllTime.statements} statements and ${smallAllTime.sharedHits} shared buffer hits at about 800 gifts; ${largeAllTime.statements} statements and ${largeAllTime.sharedHits} shared buffer hits at about 8,000 gifts`,
        );
      }));

    it("keeps custom plans keyed by organization and date through repeated prepared staff_giving_report_members calls as unrelated gifts grow", () =>
      inTx(db, async () => {
        const { A, B } = await seedTwoTenants(db);
        const finance = await staff(db, A, "finance");
        const financeB = await staff(db, B, "finance");
        const giver = await donor(A, "Planned Member Giver");
        const other = await donor(A, "Busy Member Other");
        const otherB = await donor(B, "Busy Member Elsewhere");

        const gift = await post(A, giver, "2026-03-10", [
          { amount: 4000 },
          { amount: 120, fee: true },
        ]);

        await entry(A, gift.id, gift.lines[0], -500);
        await legacy(A, giver, 900, { date: "2026-03-10" });

        let tenantPostedGifts = 1;

        async function seedOthers(count: number) {
          await role(db, null);

          for (const [side, donorId] of [
            [A, other],
            [B, otherB],
          ] as const) {
            await db.query(
              `WITH heads AS (
                 INSERT INTO public.posted_gifts(tenant_id,source_occurrence_key,posting_kind,donor_id,legal_entity_id,
                   amount,currency,gift_date,receipt_eligibility,receipt_ineligibility_reason,posted_by_mode)
                 SELECT $1,gen_random_uuid()::text,'manual',$2,$3,700,'usd',CASE WHEN n % 2 = 0 THEN DATE '2026-01-01' + (n % 60) ELSE DATE '2026-03-12' + (n % 60) END,
                   'issuer_tax_id_missing','issuer_tax_id_missing','human'
                   FROM generate_series(1,$5::int) AS n RETURNING id
               ), lines AS (
                 INSERT INTO public.posted_gift_lines(tenant_id,posted_gift_id,legal_entity_id,currency,line_number,fund_id,amount)
                 SELECT $1,id,$3,'usd',1,$4,700 FROM heads RETURNING id,posted_gift_id
               )
               INSERT INTO public.posted_gift_entries(tenant_id,posted_gift_id,posted_gift_line_id,legal_entity_id,
                 currency,entry_kind,amount_delta_cents,source_key)
               SELECT $1,posted_gift_id,id,$3,'usd','refund_reversal',-5,gen_random_uuid()::text FROM lines`,
              [side.tenant, donorId, side.entity, side.fund, count],
            );
            await db.query(`SET CONSTRAINTS ${BALANCE} IMMEDIATE`);
            await db.query(`SET CONSTRAINTS ${BALANCE} DEFERRED`);
            await db.query(
              `INSERT INTO public.donations (tenant_id, donor_id, amount, currency, status, gift_date, intake_format)
               SELECT $1, $2, 700, 'usd', 'completed', CASE WHEN n % 2 = 0 THEN DATE '2026-01-01' + (n % 60) ELSE DATE '2026-03-12' + (n % 60) END, 'legacy_header'
                 FROM generate_series(1, $3::int) AS n`,
              [side.tenant, donorId, count],
            );
          }

          await db.query(
            "ANALYZE public.posted_gifts, public.posted_gift_lines, public.posted_gift_entries, public.donations, public.contribution_adjustments, public.posted_gift_successors, public.funds",
          );
          tenantPostedGifts += count;
        }

        async function preparedMemberCalls(
          name: string,
          slice: "donors" | "funds",
          groupId: string,
        ) {
          const plans: PlanNode[][] = [];

          await role(db, null);
          await db.query(`LOAD 'auto_explain';
            SET LOCAL auto_explain.log_level = '${planLevel}';
            SET LOCAL auto_explain.log_analyze=on; SET LOCAL auto_explain.log_timing=off;
            SET LOCAL auto_explain.log_nested_statements=on; SET LOCAL auto_explain.log_format='json';
            SET LOCAL auto_explain.log_buffers=on;
            SET LOCAL client_min_messages='log'; SET LOCAL auto_explain.log_min_duration=0`);

          const sessionId = await fixtureSessionId(
            db,
            "authenticated",
            finance.user,
            finance.tenant,
          );

          await db.query(
            `SELECT set_config('request.jwt.claims', $1, true),
                    set_config('request.jwt.claim.sub', '', true),
                    set_config('request.headers', $2, true)`,
            [
              JSON.stringify({
                session_id: sessionId,
                sub: finance.user,
                role: "authenticated",
              }),
              JSON.stringify({
                "x-asym-tenant": finance.tenant,
                "x-asym-assignment": finance.assignment,
              }),
            ],
          );

          try {
            for (let n = 0; n < 8; n += 1) {
              const period: (string | null)[] =
                n % 2 === 0 ? ["2026-03-10", "2026-03-11"] : [null, null];

              const { rows, statements } = await preparedReportCall(
                db,
                {
                  name,
                  text: `SELECT m.source, m.gift_id, m.amount_cents::integer AS amount_cents
                         FROM public.staff_giving_report_members($3, $4, 'usd', $1::date, $2::date) AS m`,
                  values: [...period, slice, groupId],
                },
                period[0] === null ? tenantPostedGifts : 1,
              );

              expect(rows.length, `${slice} call ${n + 1}`).toBeGreaterThan(0);
              plans.push(statements);
            }
          } finally {
            await role(db, null);
            await db.query("DEALLOCATE ALL");
            await db.query("SET LOCAL auto_explain.log_min_duration=-1");
          }

          return plans;
        }

        await seedOthers(200);

        const smallDonors = await preparedMemberCalls(
          "giving_report_members_donors_small",
          "donors",
          giver,
        );

        const smallFunds = await preparedMemberCalls(
          "giving_report_members_funds_small",
          "funds",
          A.fund,
        );

        for (const [index, statements] of [
          ...smallDonors.entries(),
          ...smallFunds.entries(),
        ]) {
          expect(
            planProblems(
              statements,
              index % 2 === 0,
              `members call ${index + 1}`,
            ),
            `members call ${index + 1} keyed plans`,
          ).toEqual([]);
        }

        await seedOthers(1800);

        const largeDonors = await preparedMemberCalls(
          "giving_report_members_donors_large",
          "donors",
          giver,
        );

        for (const [index, statements] of largeDonors.entries()) {
          expect(
            planProblems(
              statements,
              index % 2 === 0,
              `large members call ${index + 1}`,
            ),
            `large members call ${index + 1} keyed plans`,
          ).toEqual([]);
        }

        for (const index of [0, 2, 4, 6]) {
          for (const [phase, calls] of [
            ["about 400", smallDonors],
            ["about 4,000", largeDonors],
          ] as const) {
            expect(
              examinedProblems(
                must(calls[index]),
                `members one-day call ${index + 1}`,
              ),
              `at ${phase} gifts ${ONE_DAY_READS}`,
            ).toEqual([]);
          }
        }

        await expect(
          members(financeB, "donors", giver, "usd", [
            "2026-03-10",
            "2026-03-11",
          ]),
        ).resolves.toEqual([]);
        await expect(
          members(financeB, "funds", A.fund, "usd", [
            "2026-03-10",
            "2026-03-11",
          ]),
        ).resolves.toEqual([]);
      }));

    it("leaves the readers it builds on unchanged from before the report to after it, and each Down restores the catalog a fresh replay of its base gives", () =>
      inTx(db, async () => {
        await role(db, null);

        const catalog = async () =>
          (
            await db.query(
              `SELECT p.oid::regprocedure::text AS signature, pg_catalog.md5(pg_catalog.pg_get_functiondef(p.oid)) AS body,
                      p.provolatile, p.proparallel, p.prosecdef, p.proconfig::text AS config,
                      pg_catalog.pg_get_userbyid(p.proowner) AS owner, p.proacl::text AS acl
                 FROM pg_catalog.pg_proc AS p
                 JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
                WHERE n.nspname IN ('public', 'private', 'authz', 'tenant_guard')
                ORDER BY 1`,
            )
          ).rows.map((f) => JSON.stringify(f));

        const readers = async () => ({
          functions: await Promise.all(INSPECTED.map(fnState)),
          view: (
            await db.query<{
              definition: string;
              owner: string;
              acl: string | null;
            }>(
              `SELECT pg_catalog.pg_get_viewdef(c.oid) AS definition,
                      pg_catalog.pg_get_userbyid(c.relowner) AS owner, c.relacl::text AS acl
                 FROM pg_catalog.pg_class AS c
                WHERE c.oid = 'private.posted_gift_current_lines'::regclass`,
            )
          ).rows[0],
        });

        const afterUp = await readers();
        expect(afterUp.functions.every(Boolean)).toBe(true);
        expect(must(afterUp.view).definition).toBeTruthy();

        const live = await catalog();
        await db.query(must(downBody(MIGRATION)));
        const restored = await catalog();

        expect(live.filter((f) => !restored.includes(f))).toEqual(
          live.filter((f) =>
            /^"?\{"signature":"(staff_giving_report|staff_giving_report_members|private\.giving_report_request)\(/.test(
              f,
            ),
          ),
        );
        expect(live.length - restored.length).toBe(2);

        await db.query(must(downBody(BASE_MIGRATION)));
        const beforeUp = await readers();
        expect(beforeUp).toEqual(afterUp);
        await expect(catalog()).resolves.toHaveLength(restored.length - 3);

        await db.query(upBody(BASE_MIGRATION));
        await expect(catalog()).resolves.toEqual(restored);
      }));
  },
);
