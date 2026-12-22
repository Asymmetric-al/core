import type { AdminCrmReportCompleteness } from "./crm-reports";

export type OrganizationFundVisibility =
  | "listed"
  | "direct_link_only"
  | "hidden";

export type OrganizationFundRestrictionClass =
  | "unrestricted"
  | "purpose_restricted";

export const ORGANIZATION_FUND_SHORTCUT_LIMIT = 6;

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

export interface OrganizationFundRecord {
  id: string;
  tenant_id: string;
  legal_entity_id: string | null;
  name: string;
  currency: string | null;
  fund_kind: "organization";
  public_visibility: OrganizationFundVisibility;
  restriction_class: OrganizationFundRestrictionClass;
  public_note: string | null;
  is_active: boolean;
  shortcut_rank: number | null;
  created_at: string;
  updated_at: string;
}
