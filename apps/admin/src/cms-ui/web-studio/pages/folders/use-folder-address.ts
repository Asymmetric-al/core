"use client";

import { useCallback } from "react";

import { FOLDER_UUID_PATTERN } from "../../../../cms/folders/name-rules";
import { usePathname, useRouter, useSearchParams } from "../../routing";
import { openFolderOf, parseFolderParam } from "./folder-view";

type AddressChange = Partial<
  Record<"folder" | "searchScope" | "site", string | null>
>;

const websiteIdOf = (site: string | null) =>
  site !== null && FOLDER_UUID_PATTERN.test(site) ? site : null;

const scopeOf = (params: Pick<URLSearchParams, "get">) =>
  JSON.stringify([
    params.get("site"),
    params.get("folder"),
    params.get("searchScope"),
  ]);

function applyChange(params: URLSearchParams, change: AddressChange) {
  for (const [name, value] of Object.entries(change)) {
    if (value === null) {
      params.delete(name);
    } else {
      params.set(name, value);
    }
  }

  params.delete("page");
}

export function useFolderAddress() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const site = searchParams.get("site");
  const requestedSiteId = websiteIdOf(site);
  const namesNoWebsite = site !== null && requestedSiteId === null;
  const view = parseFolderParam(searchParams.get("folder"));
  const openFolderId = openFolderOf(view);
  const searchesEverywhere = searchParams.get("searchScope") === "all";
  const scope = scopeOf(searchParams);

  const go = useCallback(
    (change: AddressChange, mode: "push" | "replace" = "push") => {
      const next = new URLSearchParams(searchParams.toString());
      applyChange(next, change);

      const query = next.toString();
      const href = query ? `${pathname}?${query}` : pathname;

      if (mode === "replace") {
        router.replace(href);
      } else {
        router.push(href);
      }

      return scopeOf(next);
    },
    [pathname, router, searchParams],
  );

  return {
    view,
    openFolderId,
    requestedSiteId,
    namesNoWebsite,
    searchesEverywhere,
    scope,
    go,
  };
}

export type FolderAddress = ReturnType<typeof useFolderAddress>;
