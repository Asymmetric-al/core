import { sharedServerFunctions } from "@payloadcms/ui/utilities/serverFunctionRegistry";

import {
  DASHBOARD_DOCUMENTS_PAGE_SIZE,
  dashboardDocumentsPageSchema,
} from "./dashboard-documents";
import { loadWebStudioDashboardData } from "./load-dashboard-data";
import { WebStudioDashboard } from "./web-studio-dashboard";

import type {
  DashboardDocumentsPage,
  DocumentsTab,
} from "./dashboard-documents";
import type { AdminViewServerProps } from "payload";

async function loadInitialDocuments(
  type: DocumentsTab,
  {
    initPageResult,
    importMap,
  }: Pick<AdminViewServerProps, "initPageResult" | "importMap">,
): Promise<DashboardDocumentsPage | undefined> {
  const { cookies, locale, permissions, req } = initPageResult;

  try {
    const raw: unknown = await sharedServerFunctions[
      "get-activity-widget-docs"
    ]?.({
      cookies,
      importMap,
      locale,
      permissions,
      req,
      user: req.user,
      limit: DASHBOARD_DOCUMENTS_PAGE_SIZE,
      page: 1,
      type,
    });

    const parsed = dashboardDocumentsPageSchema.safeParse(raw);

    return parsed.success ? parsed.data : undefined;
  } catch (error) {
    req.payload.logger.error(
      { err: error },
      `Web Studio dashboard: the initial ${type} read failed`,
    );

    return undefined;
  }
}

/**
 * Payload `admin.components.views.dashboard`: the Web Studio home at
 * `/web-studio`. Server-rendered so counts and recent documents arrive with
 * the page, read through the Local API as the signed-in user.
 */
export async function WebStudioDashboardView({
  initPageResult,
  importMap,
}: AdminViewServerProps) {
  const [data, pinned, recents] = await Promise.all([
    loadWebStudioDashboardData({
      payload: initPageResult.req.payload,
      req: initPageResult.req,
      permissions: initPageResult.permissions,
    }),
    loadInitialDocuments("pinned", { initPageResult, importMap }),
    loadInitialDocuments("recents", { initPageResult, importMap }),
  ]);

  return <WebStudioDashboard data={data} initialPages={{ pinned, recents }} />;
}
