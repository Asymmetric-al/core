import { describe, expect, it } from "vitest";

import { serializeAdminCrmReportCsv as serialize } from "../../../../packages/api/src/admin/crm/reports/export-projection";
import { reportGroupRevision } from "../../../../packages/api/src/admin/crm/reports/report-revision";
import { policies } from "./projection/fixtures";

import type {
  AdminCrmReportCompleteness,
  CrmReportRow,
  CrmReportRowAmount,
} from "@asym/database/types";

type ExportRow = CrmReportRow & { amounts: CrmReportRowAmount[] };

const completeReport: AdminCrmReportCompleteness = {
  complete: true,
  donationLimit: 50_000,
  includedGiftCount: 3,
};

// "Zo\u00eb M\u00fcller\u2014B\u00e4ckerei" \u2014 a non-ASCII donor/org
// name (umlauts + em dash), written with escapes so the source stays ASCII
// while the runtime value exercises encoding.
const nonAsciiName = "Zo\u00EB M\u00FCller\u2014B\u00E4ckerei";
const nbspHyperlinkPayload = '\u00A0=HYPERLINK("http://evil.example","x")';

const rows: ExportRow[] = [
  {
    amountCents: 12_500,
    amounts: [
      {
        currency: "USD",
        amountCents: 12_500,
        giftCount: 1,
        donorCount: 1,
        lastGiftAt: "2026-05-10T00:00:00.000Z",
      },
    ],
    donorCount: 1,
    giftCount: 1,
    id: "donor-1",
    // Donor-controlled name carrying a spreadsheet formula payload after a
    // leading no-break space.
    label: nbspHyperlinkPayload,
    lastGiftAt: "2026-05-10T00:00:00.000Z",
    metadata: {},
    status: "active",
  },
  {
    amountCents: 5000,
    amounts: [
      {
        currency: "USD",
        amountCents: 5000,
        giftCount: 2,
        donorCount: 1,
        lastGiftAt: "2026-05-09T00:00:00.000Z",
      },
    ],
    donorCount: 1,
    giftCount: 2,
    id: "donor-2",
    label: nonAsciiName,
    lastGiftAt: null,
    metadata: { source: "donors" },
    status: null,
  },
];

const assignment = {
  assignmentId: "assignment-a",
  tenantId: "tenant-a",
  userId: "user-a",
  revision: "revision",
  membershipRole: "staff",
  staffRole: "development",
  isTenantAdmin: false,
} as const;

const keys = [
  "label",
  "net_amount_cents",
  "report_complete",
  "report_gift_limit",
  "currency",
  "metadata",
  "id",
];

function serializeAdminCrmReportCsv(
  report: { completeness: AdminCrmReportCompleteness; rows: ExportRow[] },
  tenantId: string = assignment.tenantId,
  fields = keys,
  search: string | null = null,
) {
  const slice = "donors";

  return serialize(
    {
      slice,
      search,
      rows: report.rows.map((row) => ({
        anonymous: false,
        revision: reportGroupRevision({
          tenantId,
          slice,
          groupId: `${slice}:${row.id}`,
          row,
          completeness: report.completeness,
          anonymous: false,
        }),
        tenant_id: tenantId,
        groupId: `${slice}:${row.id}`,
        row,
        completeness: report.completeness,
      })),
    },
    assignment,
    policies(
      "mission_control",
      "crm_report_groups",
      fields.map((fieldKey) => ({ fieldKey })),
    ),
  ).csv;
}

describe("serializeAdminCrmReportCsv — export hardening", () => {
  const csv = serializeAdminCrmReportCsv({
    completeness: completeReport,
    rows,
  });

  it.each(["quinones", "QUIÑONES"])(
    "keeps the donors that a search for %s finds with and without their accents (FR-76)",
    (search) => {
      const [donor] = rows;

      if (!donor) {
        throw new Error("No donor row to rename.");
      }

      const searched = serializeAdminCrmReportCsv(
        {
          completeness: completeReport,
          rows: [
            { ...donor, id: "a", label: "Ana Quiñones" },
            { ...donor, id: "b", label: "Jose Quinones" },
            { ...donor, id: "c", label: "Ana Quintero" },
          ],
        },
        assignment.tenantId,
        keys,
        search,
      );

      expect(searched).toContain("Ana Quiñones");
      expect(searched).toContain("Jose Quinones");
      expect(searched).not.toContain("Ana Quintero");
    },
  );

  it("prepends a UTF-8 BOM so Excel renders non-ASCII names", () => {
    expect(csv.codePointAt(0)).toBe(0xfe_ff);
  });

  it("emits CRLF record separators (one header + one row per data row)", () => {
    const body = csv.slice(1); // drop the BOM
    const lines = body.split("\r\n");
    expect(lines).toHaveLength(3);
    expect(body).toContain("\r\n");
    // No bare LF is used as a record separator.
    expect(lines.every((line) => !line.includes("\n"))).toBe(true);
  });

  it("quotes the header row through the shared serializer", () => {
    expect(csv.slice(1)).toMatch(/^"label","net_amount_cents"/);
  });

  it("neutralizes spreadsheet formula injection after a leading no-break space in the label column", () => {
    expect(csv).toContain(`"'\u00A0=HYPERLINK(""http://evil.example"",""x"")"`);
  });

  it("preserves non-ASCII donor/org names verbatim", () => {
    expect(csv).toContain(nonAsciiName);
    expect(csv).toContain(`"${nonAsciiName}"`);
  });

  it("never serializes raw IDs, nested metadata, or fields missing from the resolved policy", () => {
    for (const hidden of [
      "donor-1",
      "metadata",
      "source",
      "gift_count",
      "status",
    ]) {
      expect(csv).not.toContain(hidden);
    }

    const report = { completeness: completeReport, rows };
    // Fix check G3: a group of another tenant fails the export, not the row.
    expect(() => serializeAdminCrmReportCsv(report, "tenant-b")).toThrow(
      "A report group failed its binding",
    );
    expect(() => serializeAdminCrmReportCsv(report, "tenant-a", [])).toThrow(
      /policy/i,
    );
  });
});

describe("serializeAdminCrmReportCsv — coverage", () => {
  const CRLF = String.fromCodePoint(13, 10);

  const records = (csv: string) =>
    csv
      .slice(1)
      .split(CRLF)
      .map((line) => line.split(","));

  it("marks every row of a capped report as incomplete, with the read limit", () => {
    const capped = {
      completeness: {
        complete: false,
        donationLimit: 50_000,
        includedGiftCount: 50_000,
      },
      rows,
    };

    const [header, ...data] = records(serializeAdminCrmReportCsv(capped));

    expect(header?.slice(-3)).toEqual([
      '"report_complete"',
      '"report_gift_limit"',
      '"currency"',
    ]);
    expect(data).toHaveLength(2);

    for (const row of data) {
      expect(row.slice(-3)).toEqual(['"false"', '"50000"', '"USD"']);
    }
  });

  it("marks a complete report as complete", () => {
    const [, ...data] = records(
      serializeAdminCrmReportCsv({ completeness: completeReport, rows }),
    );

    expect(data).toHaveLength(2);

    for (const row of data) {
      expect(row.at(-3)).toBe('"true"');
    }
  });
});

describe("serializeAdminCrmReportCsv: money in more than one currency", () => {
  const CRLF = String.fromCodePoint(13, 10);

  const group: ExportRow = {
    id: "donor-3",
    label: "Hope Church",
    amountCents: null,
    amounts: [
      {
        currency: "EUR",
        amountCents: 700,
        giftCount: 1,
        donorCount: 1,
        lastGiftAt: "2026-05-02T00:00:00.000Z",
      },
      {
        currency: "USD",
        amountCents: 1100,
        giftCount: 2,
        donorCount: 1,
        lastGiftAt: "2026-05-08T00:00:00.000Z",
      },
      {
        currency: null,
        amountCents: 900,
        giftCount: 1,
        donorCount: 1,
        lastGiftAt: "2026-05-04T00:00:00.000Z",
      },
    ],
    donorCount: 1,
    giftCount: 4,
    lastGiftAt: "2026-05-08T00:00:00.000Z",
    metadata: {},
    status: "active",
  };

  const linesOf = (fields: string[]) =>
    serializeAdminCrmReportCsv(
      { completeness: completeReport, rows: [group] },
      assignment.tenantId,
      fields,
    )
      .slice(1)
      .split(CRLF);

  it("writes one line for each currency, with that currency's own figures, and no sum", () => {
    expect(
      linesOf([
        "label",
        "net_amount_cents",
        "gift_count",
        "donor_count",
        "last_gift_at",
        "currency",
      ]),
    ).toEqual([
      '"label","net_amount_cents","gift_count","donor_count","last_gift_at","currency"',
      '"Hope Church","700","1","1","2026-05-02T00:00:00.000Z","EUR"',
      '"Hope Church","1100","2","1","2026-05-08T00:00:00.000Z","USD"',
      '"Hope Church","900","1","1","2026-05-04T00:00:00.000Z",""',
    ]);
  });

  it("leaves the amount out when the policy keeps the currency out of the file", () => {
    expect(linesOf(["label", "net_amount_cents", "gift_count"])[0]).toBe(
      '"label","gift_count"',
    );
  });
});
