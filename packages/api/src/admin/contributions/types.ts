import type { ContributionGridRow } from "./model";
import type {
  AdminContributionsFilters,
  ContributionSortDirection,
  ContributionSortField,
} from "./query";

export type {
  AdminContributionsFilters,
  ContributionSortDirection,
  ContributionSortField,
} from "./query";

export type {
  ContributionGridPaymentMethod,
  ContributionGridRow,
  ContributionGridSource,
  ContributionGridStatus,
} from "./model";

export interface AdminContributionsListResponse {
  rows: ContributionGridRow[];
  nextCursor: string | null;
  hasMore: boolean;
  searchTruncated: boolean;
  limit: number;
  sort: {
    field: ContributionSortField;
    direction: ContributionSortDirection;
  };
  filters: AdminContributionsFilters;
}

export interface AdminContributionsSummary {
  totalReceived: number;
  successfulCount: number;
  pendingAmount: number;
  pendingCount: number;
  averageGift: number;
  recurringCount: number;
}
