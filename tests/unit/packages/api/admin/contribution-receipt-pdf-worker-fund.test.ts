import { describe, expect, it } from "vitest";

import { renderContributionReceiptSnapshotPdf } from "../../../../../packages/api/src/admin/contribution-operations/receipt-pdf";

import type { AdminSupabaseClient } from "@asym/database/supabase/admin";
import type { DocRaptorClient } from "@asym/docraptor-client";

const TENANT = "00000000-0000-4000-8000-0000000000a1";
const SNAPSHOT = "00000000-0000-4000-8000-0000000000b1";
const FUND_WORKER = "00000000-0000-4000-8000-0000000000c1";
const FUND_HIDDEN = "00000000-0000-4000-8000-0000000000c2";
const FUND_ORPHANED = "00000000-0000-4000-8000-0000000000c3";
const FUND_ORG = "00000000-0000-4000-8000-0000000000c4";
const FUND_GONE = "00000000-0000-4000-8000-0000000000c5";
const WORKER_CEDAR = "00000000-0000-4000-8000-0000000000d1";
const WORKER_HIDDEN = "00000000-0000-4000-8000-0000000000d2";
const WORKER_MISSING = "00000000-0000-4000-8000-0000000000d3";
const WORKER_RILEY = "00000000-0000-4000-8000-0000000000d4";
const FUND_QUIET = "00000000-0000-4000-8000-0000000000c6";
const WORKER_QUIET = "00000000-0000-4000-8000-0000000000d5";
const PARTY_CEDAR = "00000000-0000-4000-8000-0000000000f1";
const PARTY_HIDDEN = "00000000-0000-4000-8000-0000000000f2";
const PARTY_RILEY = "00000000-0000-4000-8000-0000000000f4";
const PARTY_QUIET = "00000000-0000-4000-8000-0000000000f5";
const ALIAS = "Field partner";

type Row = Record<string, unknown>;

function stub(tables: Record<string, Row[]>) {
  const reads: Array<{ table: string; filters: Record<string, unknown> }> = [];
  const client = {
    from(table: string) {
      const filters: Record<string, unknown> = {};
      reads.push({ table, filters });
      let rows = [...(tables[table] ?? [])];
      const builder = {
        select: () => builder,
        eq: (column: string, value: unknown) => {
          filters[column] = value;
          rows = rows.filter((row) => row[column] === value);
          return builder;
        },
        in: (column: string, values: unknown[]) => {
          filters[`${column}:in`] = values;
          rows = rows.filter((row) => values.includes(row[column]));
          return builder;
        },
        maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
        then: <T>(onfulfilled: (value: { data: Row[]; error: null }) => T) =>
          Promise.resolve({ data: rows, error: null }).then(onfulfilled),
      };
      return builder;
    },
  };
  return { client: client as unknown as AdminSupabaseClient, reads };
}

function line(
  key: string,
  fundId: string | null,
  fundName: string,
  missionaryId: string | null,
) {
  return {
    id: `line-${key}`,
    amountCents: 100,
    fundId,
    fundName,
    missionaryId,
    missionaryName: null,
    memo: `Memo ${key}`,
  };
}

const CONTENT = {
  version: 1,
  donationId: "00000000-0000-4000-8000-0000000000e1",
  donorName: "Giver Household",
  giftDate: "2026-11-01",
  currencyCode: "USD",
  effective: {
    amountCents: 600,
    fundId: null,
    missionaryId: null,
    paymentStatus: "completed",
  },
  designationLines: [
    line("worker", FUND_WORKER, "Rowan Staffname Support", null),
    line("hidden", FUND_HIDDEN, "Hidden Person Fund", null),
    line("orphaned", FUND_ORPHANED, "Missing Person Fund", null),
    line("org", FUND_ORG, "Clean Water", WORKER_RILEY),
    line("gone", FUND_GONE, "Stored Fund Name", null),
    line("free", null, "General", null),
  ],
  affectedFields: ["designation"],
  adjustmentId: null,
  generatedAt: "2026-11-02T00:00:00.000Z",
};

const TABLES: Record<string, Row[]> = {
  contribution_receipt_snapshots: [
    {
      id: SNAPSHOT,
      tenant_id: TENANT,
      donation_id: CONTENT.donationId,
      kind: "pdf",
      content: CONTENT,
    },
  ],
  funds: [
    { id: FUND_WORKER, tenant_id: TENANT, missionary_id: WORKER_CEDAR },
    { id: FUND_HIDDEN, tenant_id: TENANT, missionary_id: WORKER_HIDDEN },
    { id: FUND_ORPHANED, tenant_id: TENANT, missionary_id: WORKER_MISSING },
    { id: FUND_ORG, tenant_id: TENANT, missionary_id: null },
    {
      id: FUND_GONE,
      tenant_id: "00000000-0000-4000-8000-0000000000a2",
      missionary_id: WORKER_CEDAR,
    },
    { id: FUND_QUIET, tenant_id: TENANT, missionary_id: WORKER_QUIET },
  ],
  missionaries: [
    {
      id: WORKER_CEDAR,
      tenant_id: TENANT,
      party_id: PARTY_CEDAR,
      worker_public_name: "Cedar",
    },
    {
      id: WORKER_HIDDEN,
      tenant_id: TENANT,
      party_id: PARTY_HIDDEN,
      worker_public_name: "  ",
    },
    {
      id: WORKER_RILEY,
      tenant_id: TENANT,
      party_id: PARTY_RILEY,
      worker_public_name: "Riley",
    },
    {
      id: WORKER_QUIET,
      tenant_id: TENANT,
      party_id: PARTY_QUIET,
      worker_public_name: ALIAS,
    },
  ],
  parties: [
    {
      id: PARTY_CEDAR,
      tenant_id: TENANT,
      security_level: "standard",
      do_not_publish: false,
    },
    {
      id: PARTY_HIDDEN,
      tenant_id: TENANT,
      security_level: "restricted",
      do_not_publish: false,
    },
    {
      id: PARTY_RILEY,
      tenant_id: TENANT,
      security_level: "standard",
      do_not_publish: false,
    },
    {
      id: PARTY_QUIET,
      tenant_id: TENANT,
      security_level: "restricted",
      do_not_publish: true,
    },
  ],
};

async function renderRows(tables: Record<string, Row[]>) {
  const html: string[] = [];
  const docraptorClient = {
    async renderSync(input: { html: string }) {
      html.push(input.html);
      return {
        kind: "sync",
        pdf: new Uint8Array([0x25, 0x50, 0x44, 0x46]),
        contentType: "application/pdf",
        request: {},
      };
    },
  } as unknown as DocRaptorClient;
  const { client, reads } = stub(tables);
  await renderContributionReceiptSnapshotPdf({
    supabaseAdmin: client,
    tenantId: TENANT,
    snapshotId: SNAPSHOT,
    docraptorClient,
  });
  expect(html).toHaveLength(1);
  const rows = [
    ...html[0]!.matchAll(
      /<tr><td>(.*?)<\/td><td>(.*?)<\/td><td>(.*?)<\/td><td class="amount">(.*?)<\/td><\/tr>/g,
    ),
  ].map((match) => match.slice(1, 3));
  return { rows, html: html[0]!, reads };
}

describe("AL-2681 P4a ruling 17g: the snapshot PDF's worker-fund cell", () => {
  it("prints a worker fund as its worker's public name or Project, never the stored fund name, old snapshots included", async () => {
    const { rows, html } = await renderRows(TABLES);
    expect(rows).toEqual([
      ["Cedar", "—"],
      ["Project", "—"],
      ["Project", "—"],
      ["Clean Water", "Riley"],
      ["Stored Fund Name", "—"],
      ["General", "—"],
    ]);
    expect(html).not.toContain("Rowan Staffname Support");
    expect(html).not.toContain("Hidden Person Fund");
    expect(html).not.toContain("Missing Person Fund");
  });

  it("prints a restricted, do-not-publish worker with an alias as Project in both the Fund and the Missionary cell, and a worker line whose worker is not found as Project; a publishable worker reads as before", async () => {
    const { rows, html } = await renderRows({
      ...TABLES,
      contribution_receipt_snapshots: [
        {
          ...TABLES.contribution_receipt_snapshots![0]!,
          content: {
            ...CONTENT,
            designationLines: [
              line("quiet-fund", FUND_QUIET, "Quiet Person Fund", null),
              line("quiet-worker", null, "General", WORKER_QUIET),
              line("missing-worker", null, "General", WORKER_MISSING),
              line("open-worker", FUND_ORG, "Clean Water", WORKER_RILEY),
            ],
          },
        },
      ],
    });
    expect(rows).toEqual([
      ["Project", "—"],
      ["General", "Project"],
      ["General", "Project"],
      ["Clean Water", "Riley"],
    ]);
    expect(html).not.toContain(ALIAS);
    expect(html).not.toContain("Quiet Person Fund");
  });

  it("looks funds up in the snapshot's organization only, by id and owner", async () => {
    const { reads } = await renderRows(TABLES);
    const fundReads = reads.filter((read) => read.table === "funds");
    expect(fundReads).toHaveLength(1);
    expect(fundReads[0]!.filters.tenant_id).toBe(TENANT);
    expect(
      [...((fundReads[0]!.filters["id:in"] as string[]) ?? [])].sort(),
    ).toEqual(
      [FUND_GONE, FUND_HIDDEN, FUND_ORG, FUND_ORPHANED, FUND_WORKER].sort(),
    );
    for (const read of reads.filter(
      (entry) => entry.table === "missionaries",
    )) {
      expect(read.filters.tenant_id).toBe(TENANT);
    }
    const partyReads = reads.filter((read) => read.table === "parties");
    expect(partyReads.length).toBeGreaterThan(0);
    for (const read of partyReads) {
      expect(read.filters.tenant_id).toBe(TENANT);
    }
  });

  it("reads no fund when no line names one", async () => {
    const { reads } = await renderRows({
      ...TABLES,
      contribution_receipt_snapshots: [
        {
          ...TABLES.contribution_receipt_snapshots![0]!,
          content: {
            ...CONTENT,
            designationLines: [line("free", null, "General", WORKER_RILEY)],
          },
        },
      ],
    });
    expect(reads.map((read) => read.table)).not.toContain("funds");
  });
});
