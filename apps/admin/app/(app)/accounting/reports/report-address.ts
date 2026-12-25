import { z } from "zod";

export const REPORT_NAMES = [
  "trial-balance",
  "financial-position",
  "activities",
] as const;

export type ReportName = (typeof REPORT_NAMES)[number];

export interface ReportAddress {
  entity: string | null;
  report: ReportName;
  from: string | null;
  through: string | null;
  fund: string | null;
}

const addressSchema = z.object({
  entity: z.guid().nullable().catch(null),
  report: z.enum(REPORT_NAMES).catch("trial-balance"),
  from: z.iso.date().nullable().catch(null),
  through: z.iso.date().nullable().catch(null),
  fund: z.guid().nullable().catch(null),
});

const PARTS = ["entity", "report", "from", "through", "fund"] as const;

const takesFund = (report: ReportName) => report !== "trial-balance";

const takesFirstMonth = (report: ReportName) => report === "activities";

export function readAddress(params: URLSearchParams): ReportAddress {
  const address = addressSchema.parse(
    Object.fromEntries(PARTS.map((part) => [part, params.get(part)])),
  );

  return {
    ...address,
    from: takesFirstMonth(address.report) ? address.from : null,
    fund: takesFund(address.report) ? address.fund : null,
  };
}

export function reportHref({
  entity = null,
  report = "trial-balance",
  from = null,
  through = null,
  fund = null,
}: Partial<ReportAddress>) {
  const given = {
    entity,
    report,
    from: takesFirstMonth(report) ? from : null,
    through,
    fund: takesFund(report) ? fund : null,
  };

  const query = new URLSearchParams();

  for (const part of PARTS) {
    const value = given[part];

    if (value !== null) {
      query.set(part, value);
    }
  }

  return `/accounting/reports?${query}`;
}
