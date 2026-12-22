export type CrmRelationshipDomain =
  | "people"
  | "unknown"
  | "churches"
  | "organizations"
  | "households"
  | "pledges"
  | "activity";

export type CrmRelationshipSortField =
  | "updatedAt"
  | "createdAt"
  | "displayName"
  | "domain"
  | "status"
  | "lastActivityAt"
  | "commitmentAmountCents";

export type CrmRelationshipSortDirection = "asc" | "desc";

export type CrmRelationshipRecordKind =
  | "person"
  | "unknown"
  | "missionary"
  | "church"
  | "organization"
  | "household"
  | "commitment"
  | "activity";

export type CrmRelationshipAuthorityScope =
  | "crm_relationship"
  | "finance_summary"
  | "member_care"
  | "care_excluded";

export type CrmRelationshipRow = {
  id: string;
  recordKind: CrmRelationshipRecordKind;
  recordId: string;
  /**
   * The CRM donor record this row opens: the donor itself for people,
   * churches, organizations and households, the pledging donor for a pledge,
   * and null for missionaries and activity (no donor record).
   */
  donorId: string | null;
  domain: CrmRelationshipDomain;
  displayName: string;
  secondaryLabel: string | null;
  relationshipKind: string;
  status: string | null;
  location: string | null;
  sourceSystem: "Asym CRM" | "Asym finance summary" | "Asym member care";
  authorityScope: CrmRelationshipAuthorityScope;
  authorityLabel: string;
  memberCount: number | null;
  commitmentAmountCents: number | null;
  commitmentCurrency: string | null;
  commitmentFrequency: string | null;
  lastActivityAt: string | null;
  primaryContactName: string | null;
  tenantId: string | null;
  createdAt: string;
  updatedAt: string;
  dedupeKey: string | null;
};

export type AdminCrmRelationshipsSort = {
  field: CrmRelationshipSortField;
  direction: CrmRelationshipSortDirection;
};

export type AdminCrmRelationshipsListResponse = {
  mode: "local";
  configured: boolean;
  missing: string[];
  rows: CrmRelationshipRow[];
  nextCursor: string | null;
  hasMore: boolean;
  totalCount: number;
  limit: number;
  sort: AdminCrmRelationshipsSort;
  filters: {
    search: string | null;
    domains: CrmRelationshipDomain[];
  };
  report: CrmRelationshipReport;
  rollback: { existingCrmPath: "/crm" };
};

export type CrmRelationshipReport = {
  generatedAt?: string;
  sourceSystems: {
    auth: string;
    crm: string;
    finance: string;
    care: string;
  };
  totalRows: number;
  domainCounts: Record<Exclude<CrmRelationshipDomain, "unknown">, number> & {
    unknown?: number;
  };
  activeCommitments: CrmRelationshipActiveCommitments;
  householdCount: number;
  recentActivityCount: number;
  duplicateCompanyCandidates: number;
  duplicatePersonCandidates: number;
  excludedCareActivityCount: number;
};

/**
 * Active pledges only. Money is a monthly equivalent per currency so weekly,
 * quarterly and yearly pledges add up honestly and currencies never mix.
 */
export type CrmRelationshipActiveCommitments = {
  /** Active pledges, including any with an unknown frequency. */
  pledgeCount: number;
  monthlyByCurrency: {
    /** ISO 4217 code, upper case. */
    currency: string;
    monthlyCents: number;
    pledgeCount: number;
  }[];
  /** Active pledges left out of the monthly figure (one-off or unknown). */
  unknownFrequencyCount: number;
};
