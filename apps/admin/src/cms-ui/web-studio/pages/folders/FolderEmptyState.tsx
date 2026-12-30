"use client";

import { Button, buttonVariants } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import { CheckCircle2, Folder, Plus, SearchX } from "lucide-react";

import type { NativeCollectionEmptyProps } from "../../collections/shared/list-workspace/NativeCollectionGrid";
import { Link } from "../../routing";
import {
  ALL_FOLDERS_VIEW,
  UNFILED_VIEW,
  buildNewPageHref,
} from "./folder-view";
import { usePagesFolders } from "./pages-folder-context";

import type { ComponentType, ReactNode } from "react";

function EmptyMessage({
  Icon,
  title,
  description,
  children,
}: {
  Icon: ComponentType<{ "aria-hidden": "true" }>;
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Icon aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>
          <span className="wrap-anywhere">{title}</span>
        </EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent className="flex flex-wrap justify-center gap-2">
        {children}
      </EmptyContent>
    </Empty>
  );
}

function SearchEmptyState({ onClear }: { onClear: () => void }) {
  const { address, library, searchEverywhere } = usePagesFolders();
  const { openFolderId, searchesEverywhere, view } = address;
  const inPart = view !== ALL_FOLDERS_VIEW && !searchesEverywhere;
  const folder = openFolderId ? library.tree.byId.get(openFolderId) : undefined;

  const part =
    view === UNFILED_VIEW ? "Unfiled" : (folder?.name ?? "this folder");

  return (
    <EmptyMessage
      Icon={SearchX}
      title={`No matches in ${inPart ? part : "All content"}`}
      description="Try another search term or clear the search."
    >
      <Button variant="outline" size="sm" onClick={onClear}>
        Clear search
      </Button>
      {inPart ? (
        <Button
          variant="outline"
          size="sm"
          onClick={() => searchEverywhere(true)}
        >
          Search all content
        </Button>
      ) : null}
    </EmptyMessage>
  );
}

function ShowAllContent() {
  const { openView } = usePagesFolders();

  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => openView(ALL_FOLDERS_VIEW)}
    >
      All content
    </Button>
  );
}

export function FolderEmptyState({
  hasFilters,
  search,
  onClear,
  children,
}: NativeCollectionEmptyProps) {
  const { address, canCreatePages, library } = usePagesFolders();

  if (hasFilters) {
    return children;
  }

  if (search.trim() !== "") {
    return <SearchEmptyState onClear={onClear} />;
  }

  if (address.view === UNFILED_VIEW) {
    return (
      <EmptyMessage
        Icon={CheckCircle2}
        title="Everything is organized"
        description="Every page and article is currently in a folder."
      >
        <ShowAllContent />
      </EmptyMessage>
    );
  }

  if (address.view === ALL_FOLDERS_VIEW) {
    return children;
  }

  const newPage = { folderView: address.view, siteId: library.siteId };

  return (
    <EmptyMessage
      Icon={Folder}
      title="This folder is empty"
      description="Create a page or article here, or move existing items into this folder."
    >
      {canCreatePages ? (
        <>
          <Link
            href={buildNewPageHref({ ...newPage, article: false })}
            className={buttonVariants({ size: "sm" })}
          >
            <Plus aria-hidden="true" />
            New page
          </Link>
          <Link
            href={buildNewPageHref({ ...newPage, article: true })}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            New article
          </Link>
        </>
      ) : null}
      <ShowAllContent />
    </EmptyMessage>
  );
}
