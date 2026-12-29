"use client";

import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import { useListQuery } from "@payloadcms/ui";
import { useMemo, useState } from "react";

import { isJsonBodyRecord } from "../../../../../lib/value-guards";
import { documentReferenceId } from "../../collections/shared/document-workspace/use-document-release-head";
import { NativeCollectionListView } from "../../collections/shared/list-workspace/NativeCollectionListView";
import {
  PageAddressContext,
  PageParentTitlesContext,
} from "../../collections/shared/list-workspace/page-addresses";
import { Link } from "../../routing";
import { useStudioSites } from "../../sites/studio-sites";
import { useSitePageDirectory } from "../shared/use-site-pages";
import { PageStructureWorkspace } from "./PageStructureView";

import type { NativeCollectionListViewProps } from "../../collections/shared/list-workspace/NativeCollectionListView";

type PagesNativeListViewProps = Omit<
  NativeCollectionListViewProps,
  "collectionSlug"
>;

export function PagesNativeListView(props: PagesNativeListViewProps) {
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
    <div
      role="group"
      aria-label="Pages view"
      className="inline-flex w-fit items-center gap-1 rounded-lg border bg-card p-1"
    >
      <Button
        type="button"
        size="sm"
        variant={view === "list" ? "secondary" : "ghost"}
        aria-pressed={view === "list"}
        onClick={() => setView("list")}
      >
        List
      </Button>
      <Button
        type="button"
        size="sm"
        variant={view === "structure" ? "secondary" : "ghost"}
        aria-pressed={view === "structure"}
        onClick={() => setView("structure")}
      >
        Structure
      </Button>
    </div>
  );

  return (
    <PageAddressContext value={pageDirectory.data?.addresses ?? null}>
      <PageParentTitlesContext value={pageDirectory.data?.titles ?? null}>
        <NativeCollectionListView
          {...props}
          collectionSlug="pages"
          BeforeList={
            <>
              {viewSwitcher}
              {props.BeforeList}
            </>
          }
          customContent={
            view === "structure" ? <PageStructureWorkspace /> : undefined
          }
          studioActions={
            props.hasCreatePermission ? (
              <Link
                href="/web-studio/pages/new-from-template?template=article"
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                New article
              </Link>
            ) : null
          }
        />
      </PageParentTitlesContext>
    </PageAddressContext>
  );
}
