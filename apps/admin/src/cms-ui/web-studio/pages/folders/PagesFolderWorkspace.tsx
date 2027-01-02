"use client";

import { useListQuery } from "@payloadcms/ui";
import { useEffect, useRef, useState } from "react";

import { runDetached } from "../../../../../lib/detached";
import { isJsonBodyRecord, isString } from "../../../../../lib/value-guards";
import type { NativeCollectionListSlots } from "../../collections/shared/list-workspace/NativeCollectionGrid";
import { useRouter } from "../../routing";
import { useStudioSites } from "../../sites/studio-sites";
import { ALL_FOLDERS_VIEW } from "./folder-view";
import { FolderDialogs } from "./FolderDialogs";
import type { FolderChange } from "./FolderDialogs";
import { FolderEmptyState } from "./FolderEmptyState";
import { FolderColumn, FolderListHeader } from "./FolderPanes";
import { FolderSearchScope } from "./FolderSearchScope";
import { MovePagesButton } from "./MovePagesButton";
import { PageFolderLine, PageRowMenu, folderColumn } from "./PageFolderCells";
import type { FolderTask, PagesFolders } from "./pages-folder-context";
import { useFolderAddress } from "./use-folder-address";
import { useFolderColumn } from "./use-folder-column";
import { useFolderExpansion } from "./use-folder-expansion";
import { useLibraryFolders, useMarkFoldersOld } from "./use-library-folders";
import { useResultLine } from "./use-result-line";

import type { ListViewGroup } from "payload";

const GONE = {
  folder: "That folder is no longer available. Showing all content.",
  website: "That website isn’t available. Showing all content.",
};

const NO_SLOTS: NativeCollectionListSlots = {};

const FOLDER_SLOTS: NativeCollectionListSlots = {
  extraColumns: [folderColumn],
  cardLine: (doc) => <PageFolderLine doc={doc} />,
};

const MOVE_SLOTS: NativeCollectionListSlots = {
  rowActions: (doc) => <PageRowMenu doc={doc} />,
  extraBulkActions: <MovePagesButton />,
};

function useListedPages(groupedData: readonly ListViewGroup[] | undefined) {
  const { data } = useListQuery();

  const listed: readonly unknown[] = data?.docs ?? [];

  const grouped = (groupedData ?? []).flatMap(
    (group): readonly unknown[] => group.data?.docs ?? [],
  );

  return [...listed, ...grouped].flatMap((doc) =>
    isJsonBodyRecord(doc) && isString(doc.id) ? [{ id: doc.id, doc }] : [],
  );
}

export function usePagesFolderWorkspace({
  hasCreatePermission,
  isTrash,
  groupedData,
}: {
  hasCreatePermission: boolean;
  isTrash: boolean;
  groupedData?: readonly ListViewGroup[];
}) {
  const address = useFolderAddress();
  const { go, openFolderId, requestedSiteId, scope } = address;
  const router = useRouter();
  const listedPages = useListedPages(groupedData);
  const listedPageIds = listedPages.map(({ id }) => id);
  const [task, setTask] = useState<FolderTask | null>(null);

  const library = useLibraryFolders({
    requestedSiteId,
    view: address.view,
    pageIds:
      task?.kind === "place"
        ? [...listedPageIds, ...task.pages]
        : listedPageIds,
    enabled: !isTrash,
  });

  const markFoldersOld = useMarkFoldersOld();
  const result = useResultLine(scope);
  const { say } = result;
  const expansion = useFolderExpansion(library.tree, openFolderId);
  const usesFolders = library.tree.roots.length > 0;
  const hasFolders = usesFolders || openFolderId !== null;

  const column = useFolderColumn(
    library.isLoading || library.failure ? null : usesFolders,
  );

  const sites = useStudioSites().data ?? [];
  const [isSheetOpen, setIsSheetOpen] = useState(false);
  const sheetButton = useRef<HTMLButtonElement>(null);
  const invoker = useRef<HTMLElement | null>(null);
  const [removedId, setRemovedId] = useState<string | null>(null);

  if (removedId !== null && removedId !== openFolderId) {
    setRemovedId(null);
  }

  let gone: keyof typeof GONE | null = null;

  if (address.namesNoWebsite || library.siteIsGone) {
    gone = "website";
  } else if (
    library.isFresh &&
    openFolderId !== null &&
    openFolderId !== removedId &&
    !library.tree.byId.has(openFolderId)
  ) {
    gone = "folder";
  }

  useEffect(() => {
    if (gone !== null && !isTrash) {
      const whole = { folder: null, searchScope: null };

      say(
        GONE[gone],
        go(gone === "website" ? { ...whole, site: null } : whole, "replace"),
      );
    }
  }, [go, gone, isTrash, say]);

  const showChange = ({ text, focus, nextScope }: FolderChange) => {
    if (focus === "result") {
      invoker.current = result.ref.current;
    }

    say(text, nextScope);
    router.refresh();
    runDetached(markFoldersOld());
  };

  const folders: PagesFolders = {
    address,
    library,
    column,
    expansion,
    result,
    sites,
    canEdit: hasCreatePermission && library.failure?.permissionLost !== true,
    canCreatePages: hasCreatePermission,
    canMovePages: hasFolders && library.failure === null,
    sheet: {
      isOpen: isSheetOpen,
      setIsOpen: setIsSheetOpen,
      buttonRef: sheetButton,
      finalFocus: () => (task === null ? sheetButton.current : false),
    },
    begin: (next, from) => {
      invoker.current = isSheetOpen ? sheetButton.current : from;
      setIsSheetOpen(false);
      setTask(next);
    },
    openView: (view) => {
      const folder = view === ALL_FOLDERS_VIEW ? null : view;
      const place = { folder, searchScope: null };

      go(sites.length > 1 ? { ...place, site: library.siteId } : place);
    },
    openSite: (site) => {
      go({ site, folder: null, searchScope: null });
    },
    searchEverywhere: (all) => {
      go({ searchScope: all ? "all" : null });
    },
  };

  const search = useListQuery().query.search;

  const showsPlaces =
    hasFolders &&
    (address.view === ALL_FOLDERS_VIEW ||
      (address.searchesEverywhere && isString(search) && search.trim() !== ""));

  const moveSlots = hasFolders ? MOVE_SLOTS : NO_SLOTS;
  const folderSlots = showsPlaces ? FOLDER_SLOTS : NO_SLOTS;

  const leaveRemovedFolder = (folderId: string, aboveId: string | null) => {
    if (folderId !== openFolderId) {
      return scope;
    }

    setRemovedId(folderId);

    return go({ folder: aboveId, searchScope: null }, "replace");
  };

  const listSlots: NativeCollectionListSlots = isTrash
    ? NO_SLOTS
    : {
        leadingPane: column.open ? <FolderColumn /> : null,
        aboveGrid: (
          <>
            <FolderListHeader />
            <FolderDialogs
              listedPages={listedPages}
              showsAllFolders={showsPlaces}
              task={task}
              returnFocus={() =>
                invoker.current?.isConnected
                  ? invoker.current
                  : result.ref.current
              }
              onClose={() => setTask(null)}
              onChanged={showChange}
              onRemoved={leaveRemovedFolder}
            />
          </>
        ),
        extraToolbar: <FolderSearchScope />,
        EmptyState: FolderEmptyState,
        ...moveSlots,
        ...folderSlots,
      };

  return { folders, listSlots };
}
