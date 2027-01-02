import { FOLDER_UUID_PATTERN } from "../../../../cms/folders/name-rules";

export const ALL_FOLDERS_VIEW = "all";
export const UNFILED_VIEW = "unfiled";

export type SelectedFolderView = string;

export function parseFolderParam(raw: string | null): SelectedFolderView {
  if (raw === UNFILED_VIEW) {
    return UNFILED_VIEW;
  }

  return raw && FOLDER_UUID_PATTERN.test(raw) ? raw : ALL_FOLDERS_VIEW;
}

export function openFolderOf(view: SelectedFolderView): string | null {
  return view === ALL_FOLDERS_VIEW || view === UNFILED_VIEW ? null : view;
}

export function buildNewPageHref({
  article,
  folderView,
  siteId,
}: {
  article: boolean;
  folderView: SelectedFolderView;
  siteId: string | null;
}): string {
  const params = new URLSearchParams();
  const folderId = openFolderOf(folderView);

  if (article) {
    params.set("template", "article");
  }

  if (folderId !== null) {
    params.set("folder", folderId);

    if (siteId) {
      params.set("site", siteId);
    }
  }

  const query = params.toString();

  return query
    ? `/web-studio/pages/new-from-template?${query}`
    : "/web-studio/pages/new-from-template";
}
