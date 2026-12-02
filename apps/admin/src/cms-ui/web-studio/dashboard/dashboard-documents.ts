export const DASHBOARD_DOCUMENTS_PAGE_SIZE = 5;

export type DocumentsTab = "pinned" | "recents";

export type DashboardDocument = {
  id: string | number;
  collectionSlug: string;
  title: string;
  href: string;
  typeLabel?: string;
  dateLabel?: string;
  dateTime?: string;
  isChanged?: boolean;
  isDraft?: boolean;
  statusLabel?: string;
};

export type DashboardDocumentsPage = {
  items: DashboardDocument[];
  page: number;
  totalDocs: number;
};

export type DashboardDocumentPages = Record<
  DocumentsTab,
  DashboardDocumentsPage | undefined
>;
