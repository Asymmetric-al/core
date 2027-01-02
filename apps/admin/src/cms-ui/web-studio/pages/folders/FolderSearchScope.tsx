"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { ButtonGroup } from "@asym/ui/components/shadcn/button-group";
import { useListQuery } from "@payloadcms/ui";

import { isString } from "../../../../../lib/value-guards";
import { ALL_FOLDERS_VIEW, UNFILED_VIEW } from "./folder-view";
import { usePagesFolders } from "./pages-folder-context";

export function FolderSearchScope() {
  const { address, searchEverywhere } = usePagesFolders();
  const { query } = useListQuery();
  const { searchesEverywhere, view } = address;
  const isSearching = isString(query.search) && query.search.trim() !== "";

  if (view === ALL_FOLDERS_VIEW || !isSearching) {
    return null;
  }

  const scopes = [
    { label: view === UNFILED_VIEW ? "Unfiled" : "This folder", all: false },
    { label: "All content", all: true },
  ];

  return (
    <ButtonGroup aria-label="Search scope">
      {scopes.map(({ label, all }) => (
        <Button
          key={label}
          type="button"
          size="sm"
          variant={all === searchesEverywhere ? "secondary" : "outline"}
          aria-pressed={all === searchesEverywhere}
          onClick={() => searchEverywhere(all)}
        >
          {label}
        </Button>
      ))}
    </ButtonGroup>
  );
}
