import type { AdminCrmReportCompleteness } from "./crm-reports";

export type OrganizationFundVisibility =
  | "listed"
  | "direct_link_only"
  | "hidden";

export type OrganizationFundRestrictionClass =
  | "unrestricted"
  | "purpose_restricted";

export const ORGANIZATION_FUND_SHORTCUT_LIMIT = 6;

export const FUND_CODE_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,63}$/;

export const FUND_CODE_RULE =
  "Use 1 to 64 lowercase letters, numbers, dots, underscores, colons or hyphens. Start with a letter or number.";

export interface OrganizationFundSummary {
  id: string;
  name: string;
  restrictionClass: OrganizationFundRestrictionClass;
  publicVisibility: OrganizationFundVisibility;
  shortcutRank: number | null;
  netGivingCents: number | null;
  currencies: string[];
  giftCount: number;
  donorCount: number;
  awaitingReview: {
    giftCount: number;
    amountCents: number | null;
    currencies: string[];
  } | null;
}

export interface OrganizationFundsSummaryResponse {
  filters: { dateFrom: string | null; dateTo: string | null };
  completeness: AdminCrmReportCompleteness;
  funds: OrganizationFundSummary[];
  requestId?: string;
}

export interface OrganizationFundGiftsResponse {
  fund: {
    id: string;
    name: string;
    restrictionClass: OrganizationFundRestrictionClass;
    isActive: boolean;
  } | null;
  donationIds: string[];
  giftCount: number;
  netGivingCents: number | null;
  currencies: string[];
  completeness: AdminCrmReportCompleteness;
  requestId?: string;
}
