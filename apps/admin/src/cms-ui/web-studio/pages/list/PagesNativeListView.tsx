"use client";

import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import { ButtonGroup } from "@asym/ui/components/shadcn/button-group";
import { useListDrawerContext, useListQuery } from "@payloadcms/ui";
import { useMemo, useState } from "react";

import { isJsonBodyRecord } from "../../../../../lib/value-guards";
import { documentReferenceId } from "../../collections/shared/document-workspace/use-document-release-head";
import {
  PageAddressContext,
  PageParentTitlesContext,
} from "../../collections/shared/list-workspace/page-addresses";
import { useStudioSites } from "../../sites/studio-sites";
import { useSitePageDirectory } from "../shared/use-site-pages";
import { PageStructureWorkspace } from "./PageStructureView";
import { NativeCollectionListView } from "../../collections/shared/list-workspace/NativeCollectionListView";
import type { NativeCollectionListViewProps } from "../../collections/shared/list-workspace/NativeCollectionListView";
import { Link } from "../../routing";
import { buildNewPageHref } from "../folders/folder-view";
import { PagesFolderContext } from "../folders/pages-folder-context";
import { usePagesFolderWorkspace } from "../folders/PagesFolderWorkspace";

type PagesNativeListViewProps = Omit<
  NativeCollectionListViewProps,
  "collectionSlug"
>;

function PagesStudioListView(props: PagesNativeListViewProps) {
  const isTrash = props.viewType === "trash";

  const { folders, listSlots } = usePagesFolderWorkspace({
    hasCreatePermission: props.hasCreatePermission,
    isTrash,
    groupedData: props.groupedData,
  });

  const newPage = {
    folderView: folders.address.view,
    siteId: folders.library.siteId,
  };

  return (
    <PagesFolderContext value={folders}>
      <NativeCollectionListView
        {...props}
        collectionSlug="pages"
        createHrefOverride={
          isTrash ? undefined : buildNewPageHref({ ...newPage, article: false })
        }
        listSlots={listSlots}
        studioActions={
          props.hasCreatePermission ? (
            <Link
              href={buildNewPageHref({ ...newPage, article: true })}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              New article
            </Link>
          ) : null
        }
      />
    </PagesFolderContext>
  );
}

export function PagesNativeListView(props: PagesNativeListViewProps) {
  const { isInDrawer } = useListDrawerContext();
  const [view, setView] = useState<"list" | "structure">("list");
  const { data } = useListQuery();
  const sites = useStudioSites();
  const isTrash = props.viewType === "trash";

  const siteIds = useMemo(() => {
    const docs: readonly unknown[] = data?.docs ?? [];

    const grouped = (props.groupedData ?? []).flatMap(
      (group): readonly unknown[] => group.data?.docs ?? [],
    );

    const ids: string[] = [];

    for (const site of sites.data ?? []) {
      ids.push(site.id);
    }

    for (const doc of [...docs, ...grouped]) {
      if (isJsonBodyRecord(doc)) {
        const siteId = documentReferenceId.parse(doc.site);

        if (siteId) {
          ids.push(siteId);
        }
      }
    }

    return ids;
  }, [data?.docs, props.groupedData, sites.data]);

  const pageDirectory = useSitePageDirectory(
    !isTrash && view === "list" ? siteIds : [],
  );

  const viewSwitcher = isTrash ? null : (
    <ButtonGroup aria-label="Pages view">
      <Button
        type="button"
        size="sm"
        variant={view === "list" ? "secondary" : "outline"}
        aria-pressed={view === "list"}
        onClick={() => setView("list")}
      >
        List
      </Button>
      <Button
        type="button"
        size="sm"
        variant={view === "structure" ? "secondary" : "outline"}
        aria-pressed={view === "structure"}
        onClick={() => setView("structure")}
      >
        Structure
      </Button>
    </ButtonGroup>
  );

  const list = {
    ...props,
    BeforeList: (
      <>
        {viewSwitcher}
        {props.BeforeList}
      </>
    ),
    customContent:
      view === "structure" ? <PageStructureWorkspace /> : undefined,
  };

  return (
    <PageAddressContext value={pageDirectory.data?.addresses ?? null}>
      <PageParentTitlesContext value={pageDirectory.data?.titles ?? null}>
        {isInDrawer ? (
          <NativeCollectionListView {...list} collectionSlug="pages" />
        ) : (
          <PagesStudioListView {...list} />
        )}
      </PageParentTitlesContext>
    </PageAddressContext>
  );
}
