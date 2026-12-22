import { describe, expect, it } from "vitest";
import { z } from "zod";

import { buildSupportReportExportUrl } from "../../../../../../apps/admin/features/support-hub/components/reports/ReportExportMenu";
import {
  serializeSupportReportExport,
  supportReportRecordType,
} from "../../../../../../packages/api/src/admin/support-hub/report-export-projection";
import type { ServerSupportReportSeries } from "../../../../../../packages/api/src/admin/support-hub/report-series";
import { policies } from "../../../../packages/api/projection/fixtures";

const ASSIGNMENT = {
  assignmentId: "00000000-0000-4000-8000-000000000001",
  tenantId: "00000000-0000-4000-8000-0000000000a1",
  userId: "00000000-0000-4000-8000-0000000000b1",
  membershipRole: "staff" as const,
  staffRole: "member_care" as const,
  isTenantAdmin: false,
  revision: "1",
};

const POLICIES = policies("mission_control", supportReportRecordType, [
  { fieldKey: "key", visible: true, exportable: true },
  { fieldKey: "label", visible: true, exportable: true },
  { fieldKey: "value", visible: true, exportable: true },
  { fieldKey: "secondary", visible: true, exportable: true },
]);

const SAMPLE: ServerSupportReportSeries = {
  slice: "volume",
  generatedAt: "2026-04-15T12:00:00.000Z",
  unit: "count",
  total: 3,
  buckets: [
    {
      key: "day-one",
      label: "Day one",
      value: 1,
      secondary: null,
      revision: "r1",
    },
    {
      key: "day-two",
      label: "Day, two",
      value: 2,
      secondary: null,
      revision: "r2",
    },
    {
      key: "quoted",
      label: 'Weird "label"',
      value: 0,
      secondary: null,
      revision: "r3",
    },
  ],
};

describe("serializeSupportReportExport", () => {
  it("emits a CSV with a header row + one row per bucket", () => {
    const csv = serializeSupportReportExport(
      SAMPLE,
      ASSIGNMENT,
      POLICIES,
      "csv",
      null,
    ).body.replace(/^\uFEFF/, "");

    const lines = csv.split("\r\n");
    expect(lines[0]).toBe('"key","label","value","secondary"');
    expect(lines).toHaveLength(4);
  });

  it("escapes commas and quotes inside bucket labels", () => {
    const csv = serializeSupportReportExport(
      SAMPLE,
      ASSIGNMENT,
      POLICIES,
      "csv",
      null,
    ).body;

    expect(csv).toContain('"Day, two"');
    expect(csv).toContain('"Weird ""label"""');
  });

  it("neutralizes spreadsheet formula injection in bucket labels", () => {
    const csv = serializeSupportReportExport(
      {
        ...SAMPLE,
        buckets: [
          {
            key: "danger",
            label: '=HYPERLINK("http://evil.example","x")',
            value: 1,
            secondary: null,
            revision: "r1",
          },
        ],
      },
      ASSIGNMENT,
      POLICIES,
      "csv",
      null,
    ).body.replace(/^\uFEFF/, "");

    const lines = csv.split("\r\n");
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain(`"'=HYPERLINK(`);
  });

  it("round-trips the series through JSON", () => {
    const exported = serializeSupportReportExport(
      SAMPLE,
      ASSIGNMENT,
      POLICIES,
      "json",
      null,
    );

    const parsed = z
      .object({ slice: z.string(), buckets: z.array(z.unknown()) })
      .parse(JSON.parse(exported.body));

    expect(parsed.slice).toBe("volume");
    expect(parsed.buckets).toHaveLength(3);
  });
});

describe("buildSupportReportExportUrl", () => {
  it("targets the governed server export endpoint with query parameters including viewer timezone", () => {
    const url = buildSupportReportExportUrl(
      {
        slice: "volume",
        generatedAt: "2026-04-15T12:00:00.000Z",
        unit: "count",
        total: 3,
        buckets: [],
      },
      "csv",
      "America/New_York",
    );

    expect(url).toBe(
      "/api/admin/support/reports/export?slice=volume&format=csv&tz=America%2FNew_York",
    );
  });
});
