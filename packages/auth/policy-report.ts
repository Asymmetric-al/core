export { POLICY_REPORT_PATH } from "./policy-pages.mjs";

export const POLICY_REPORT_MEDIA_TYPES = [
  "application/csp-report",
  "application/reports+json",
] as const;

export type PolicyReportMediaType = (typeof POLICY_REPORT_MEDIA_TYPES)[number];

export function isPolicyReportMediaType(
  type: string | undefined,
): type is PolicyReportMediaType {
  return (POLICY_REPORT_MEDIA_TYPES as readonly string[]).includes(type ?? "");
}
