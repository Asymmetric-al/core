/**
 * Single source of truth for the title, description, and density of admin
 * table routes. Both the route's `loading.tsx` (via `TablePageFallback`) and
 * its client `PageShell` read from here, so the loading skeleton and the
 * loaded page never drift on heading text or spacing.
 */
interface TablePageMeta {
  title: string;
  description: string;
  density: "default" | "compact";
}

export const CRM_PAGE_META: TablePageMeta = {
  title: "All records",
  description: "Search records by name, email or phone.",
  density: "compact",
};

export const CRM_TASKS_PAGE_META: TablePageMeta = {
  title: "Tasks",
  description:
    "Review open CRM work assigned to you or across your organization.",
  density: "compact",
};

export const CRM_NOTES_PAGE_META: TablePageMeta = {
  title: "CRM notes",
  description:
    "Notes staff keep about the people and organizations they work with.",
  density: "compact",
};

export const CRM_RELATIONSHIPS_PAGE_META: TablePageMeta = {
  title: "CRM relationships",
  description: "Find connections and review giving commitments.",
  density: "compact",
};

export const CRM_DUPLICATES_PAGE_META: TablePageMeta = {
  title: "Possible duplicates",
  description: "Review possible duplicate records side by side.",
  density: "compact",
};

export const CONTRIBUTIONS_PAGE_META: TablePageMeta = {
  title: "Contributions",
  description:
    "Find a gift, check its payment and receipt, and refund, correct or resend it.",
  density: "compact",
};

export const REPORTS_PAGE_META: TablePageMeta = {
  title: "Reports",
  description: "Net giving, after refunds and corrections.",
  density: "compact",
};

export const SUPPORT_INBOX_PAGE_META = {
  title: "Support Hub",
  description: "Manage email conversations in shared inboxes.",
};

export const SUPPORT_TICKETS_PAGE_META: TablePageMeta = {
  title: "Support tickets",
  description:
    "Requests for donor care, mobilization and missionary support. Find email in the Inbox.",
  density: "compact",
};
