import type { PartyScope } from "@asym/database/types";
import { CRM_PAGE_META } from "@/components/table-page-meta";

export const HOUSEHOLD_SEARCH = "Search households by name.";

export const CRM_LISTS = {
  all: { title: CRM_PAGE_META.title, href: "/crm" },
  people: { title: "People", href: "/crm/people" },
  churches: { title: "Churches", href: "/crm/churches" },
  organizations: { title: "Organizations", href: "/crm/organizations" },
  households: { title: "Households", href: "/crm/households" },
} satisfies Record<PartyScope, { title: string; href: string }>;
