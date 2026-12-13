import type { AdminCrmFilters, CrmSortDirection, CrmSortField } from "./query";
import type { AdminCrmListResponse as AdminCrmListResponseBase } from "@asym/database/types";

export type { CrmGridRow } from "@asym/database/types";

export interface AdminCrmListResponse extends Omit<
  AdminCrmListResponseBase,
  "sort" | "filters"
> {
  sort: {
    field: CrmSortField;
    direction: CrmSortDirection;
  };
  filters: AdminCrmFilters;
}
