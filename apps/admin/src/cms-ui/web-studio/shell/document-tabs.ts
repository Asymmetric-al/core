/** Import-map path of the Studio document tab (`studio-document-tab.tsx`). */
export const STUDIO_DOCUMENT_TAB_COMPONENT =
  "/src/cms-ui/web-studio/shell/studio-document-tab.tsx#StudioDocumentTab";

const studioTab = { tab: { Component: STUDIO_DOCUMENT_TAB_COMPONENT } };

const pageHistory =
  "/src/cms-ui/web-studio/pages/document/PageHistory.tsx#PageHistory";

export function studioDocumentEditViews(
  defaultComponent: string,
  history = false,
) {
  const views = {
    default: { Component: defaultComponent, ...studioTab },
    versions: history ? { ...studioTab, Component: pageHistory } : studioTab,
    api: studioTab,
  };

  return history ? { ...views, version: { Component: pageHistory } } : views;
}
