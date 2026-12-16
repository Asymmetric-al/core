// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LabelsReport } from "../../../../../../../apps/admin/features/support-hub/components/reports/surfaces/LabelsReport";

type FilterProps = Parameters<
  typeof import("../../../../../../../apps/admin/features/support-hub/components/reports/ReportFilters").ReportFilters
>[0];

const filterProps = vi.hoisted(() =>
  vi.fn<(props: FilterProps) => null>(() => null),
);

vi.mock(
  "../../../../../../../apps/admin/features/support-hub/hooks/use-support-reports",
  () => ({ useSupportReport: () => ({ data: undefined }) }),
);

vi.mock(
  "../../../../../../../apps/admin/features/support-hub/lib/report-state",
  () => ({ useSupportReportRouteState: () => ({ request: () => ({}) }) }),
);

vi.mock(
  "../../../../../../../apps/admin/features/support-hub/components/reports/ReportFilters",
  () => ({
    ReportFilters: filterProps,
  }),
);

vi.mock(
  "../../../../../../../apps/admin/features/support-hub/components/reports/ReportExportMenu",
  () => ({ ReportExportMenu: () => null }),
);

vi.mock(
  "../../../../../../../apps/admin/features/support-hub/components/reports/ReportBarChart",
  () => ({ ReportBarChart: () => null }),
);

vi.mock(
  "../../../../../../../apps/admin/features/support-hub/components/reports/ReportTable",
  () => ({ ReportTable: () => null }),
);

afterEach(cleanup);

describe("Labels report", () => {
  it("offers only the filters the label mix applies: scope, no Group by, no Business hours", () => {
    render(<LabelsReport />);
    expect(filterProps.mock.lastCall?.[0]).toMatchObject({
      hideGroupBy: true,
      hideBusinessHours: true,
    });
    expect(filterProps.mock.lastCall?.[0]?.hideScope).toBeFalsy();
  });
});
