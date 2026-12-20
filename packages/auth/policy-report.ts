export { POLICY_REPORT_PATH } from "./policy-pages.mjs";

export const POLICY_REPORT_MEDIA_TYPES = [
  "application/csp-report",
  "application/reports+json",
] as const;

export type PolicyReportMediaType = (typeof POLICY_REPORT_MEDIA_TYPES)[number];

export function isPolicyReportMediaType(
  type: string | undefined,
): type is PolicyReportMediaType {
  const mediaTypes: readonly string[] = POLICY_REPORT_MEDIA_TYPES;

  return mediaTypes.includes(type ?? "");
}
