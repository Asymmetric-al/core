import type { Client } from "pg";
import { z } from "zod";

import { jsonObjectSchema } from "../../../../packages/database/types/json";
import { staffReportDocument } from "../../packages/api/admin/staff-report-document";
import type { ReportTables } from "../../packages/api/admin/staff-report-document";
import { asCaller, role } from "./wp8a-rest1-harness";
import type { Side, Staff } from "./wp8a-rest1-harness";

const storedRowSchema = z.object({ row: jsonObjectSchema });

const partySchema = z.looseObject({
  display_name: z.string().nullable(),
  public_alias: z.string().nullable(),
  security_level: z.enum(["standard", "sensitive", "restricted", "high_risk"]),
});

function workerName(value: unknown) {
  const party = partySchema.parse(value);

  return party.security_level === "standard" ||
    party.security_level === "sensitive"
    ? party.display_name?.trim() || "Name not set"
    : party.public_alias?.trim() || "Name withheld";
}

export async function organizationRows(db: Client, side: Side) {
  await role(db, null);

  async function rows(source: string) {
    const found = await db.query(
      `SELECT to_jsonb(r) AS row FROM ${source} AS r WHERE r.tenant_id = $1`,
      [side.tenant],
    );

    return storedRowSchema
      .array()
      .parse(found.rows)
      .map(({ row }) => row);
  }

  const parties = new Map(
    (await rows("public.parties")).map((party) => [party.id, party]),
  );

  return {
    contribution_adjustments: await rows("public.contribution_adjustments"),
    donations: await rows("public.donations"),
    donors: await rows("public.donors"),
    funds: await rows("public.funds"),
    missionaries: (await rows("public.missionaries")).map((worker) => ({
      ...worker,
      profile: { display_name: workerName(parties.get(worker.party_id ?? "")) },
    })),
    posted_gift_effective_lines: await rows(
      "private.posted_gift_current_lines",
    ),
    posted_gifts: await rows("public.posted_gifts"),
  } satisfies ReportTables;
}

export type ReportRequest = {
  slice: "donors" | "funds" | "missionaries";
  purpose?: "export" | "members" | "view";
  search?: string;
  fundKind?: "organization";
  fundId?: string;
  from?: string;
  toExclusive?: string;
  limit?: number;
};

export function reportBody(request: ReportRequest) {
  return {
    p_slice: request.slice,
    p_from: request.from ?? null,
    p_to_exclusive: request.toExclusive ?? null,
    p_filters: {
      purpose: request.purpose ?? "view",
      search: request.search ?? null,
      fundKind: request.fundKind ?? null,
      fundId: request.fundId ?? null,
    },
    p_gift_limit: request.limit ?? 50_000,
  };
}

export function askReport(
  db: Client,
  who: Parameters<typeof asCaller>[1],
  request: ReportRequest,
  headers?: Record<string, string>,
) {
  const body = reportBody(request);

  return asCaller(
    db,
    who,
    "SELECT public.staff_giving_report_snapshot($1, $2, $3, $4::jsonb, $5) AS document",
    [
      body.p_slice,
      body.p_from,
      body.p_to_exclusive,
      JSON.stringify(body.p_filters),
      body.p_gift_limit,
    ],
    headers,
  );
}

const documentSchema = z.strictObject({
  slice: z.string(),
  purpose: z.string(),
  completeness: z.strictObject({
    gift_limit: z.number(),
    included_gift_count: z.number(),
    within_limit: z.boolean(),
    unresolved_reference_count: z.number(),
  }),
  totals: z.strictObject({
    gift_count: z.number(),
    donor_count: z.number(),
    row_count: z.number(),
    amounts: z.array(
      z.strictObject({
        currency: z.string().nullable(),
        amount_cents: z.number(),
      }),
    ),
  }),
  rows: z.array(
    z.strictObject({
      id: z.string(),
      label: z.string(),
      status: z.string().nullable(),
      amounts: z.array(
        z.strictObject({
          currency: z.string().nullable(),
          amount_cents: z.number(),
          gift_count: z.number(),
          donor_count: z.number(),
          last_gift_date: z.string(),
        }),
      ),
      gift_count: z.number(),
      donor_count: z.number(),
      last_gift_date: z.string(),
      anonymous: z.boolean(),
      fund_kind: z.string().nullable(),
      restriction_class: z.string().nullable(),
    }),
  ),
  members: z
    .strictObject({
      donation_ids: z.array(z.string()),
      gifts_without_donation: z.number(),
    })
    .nullable(),
});

export type ReportDocument = z.infer<typeof documentSchema>;

export async function readReport(
  db: Client,
  who: Staff,
  request: ReportRequest,
): Promise<ReportDocument> {
  const answer = await askReport(db, who, request);

  if (!answer.ok) {
    throw new Error(`The report was refused: ${answer.code} ${answer.message}`);
  }

  return documentSchema.parse(answer.rows[0]?.document);
}

export function expectedReport(
  rows: ReportTables,
  request: ReportRequest,
  viewer: { seesGivers: boolean },
) {
  return staffReportDocument(rows, reportBody(request), viewer);
}
