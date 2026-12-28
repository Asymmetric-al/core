"use client";

import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";
import { documentStorageKey } from "../document-storage";
import { ownApiFetch } from "../own-api";
import { isCrmSearchTerm, crmSearchResponse } from "../types/crm-search";
import { useDebouncedValue } from "./use-debounced-value";

const recentKey = () => documentStorageKey("asym.crm.recent");
const recentId = z.guid().toLowerCase();
const recentIds = z.array(recentId).max(20);

function readRecent() {
  const key = recentKey();

  try {
    return key
      ? recentIds.parse(JSON.parse(window.localStorage.getItem(key) ?? "[]"))
      : [];
  } catch {
    return [];
  }
}

export function rememberCrmRecord(id: string) {
  const key = recentKey();

  const parsed = recentId.safeParse(id);

  if (!key || !parsed.success) {
    return false;
  }

  const ids = [
    parsed.data,
    ...readRecent().filter((other) => other !== parsed.data),
  ].slice(0, 20);

  try {
    window.localStorage.setItem(key, JSON.stringify(ids));

    return true;
  } catch {
    return false;
  }
}

export function useAdminCrmSearch(query: string) {
  const [recent] = useState(readRecent);
  const debounced = useDebouncedValue(query, 200);

  const valid = isCrmSearchTerm(query);
  const params = new URLSearchParams();

  if (valid && query === debounced) {
    params.set("q", query);
  }

  if ((!query || params.has("q")) && recent.length > 0) {
    params.set("recent", recent.join(","));
  }

  const search = params.toString();

  const result = useQuery({
    queryKey: ["admin", "crm", "search", recentKey(), search],
    enabled: Boolean(search),
    queryFn: async ({ signal }) => {
      const response = await ownApiFetch(`/api/admin/crm/search?${search}`, {
        signal,
        cache: "no-store",
      });

      if (!response.ok) {
        throw new Error("Unable to search CRM records.");
      }

      return crmSearchResponse.parse(await response.json());
    },
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });

  return {
    recent,
    groups:
      search && result.isSuccess && !result.isFetching
        ? result.data.groups
        : [],
    loading: result.isFetching || (valid && query !== debounced),
    failed: result.isError,
  };
}
