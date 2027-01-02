import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { z } from "zod";

export const DASHBOARD_DOCUMENTS_PAGE_SIZE = budgetLimit("studio.activityRows");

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

export const dashboardDocumentSchema: z.ZodType<DashboardDocument> = z.object({
  id: z.union([z.string(), z.number()]),
  collectionSlug: z.string(),
  title: z.string(),
  href: z.string(),
  typeLabel: z.string().optional(),
  dateLabel: z.string().optional(),
  dateTime: z.string().optional(),
  isChanged: z.boolean().optional(),
  isDraft: z.boolean().optional(),
  statusLabel: z.string().optional(),
});

export const dashboardDocumentsPageSchema: z.ZodType<DashboardDocumentsPage> =
  z.object({
    items: z.array(dashboardDocumentSchema),
    page: z.number(),
    totalDocs: z.number(),
  });

export type DashboardDocumentPages = Record<
  DocumentsTab,
  DashboardDocumentsPage | undefined
>;
