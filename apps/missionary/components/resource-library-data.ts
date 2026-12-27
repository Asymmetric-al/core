"use client";

import {
  offeredResourceAnswerSchema,
  offeredResourcesAnswerSchema,
  resourcesEntryAnswerSchema,
} from "@asym/api/resource-library/answer";
import { keepPreviousData, useQuery } from "@tanstack/react-query";

import { readAnswer } from "./starting-guide-data";

import type { ResourcesEntryAnswer } from "@asym/api/resource-library/answer";

export interface LibraryPlace {
  readonly q: string;
  readonly category: string;
  readonly after: string;
}

const ROUTE = "/api/missionary/resources";

const LIBRARY_KEY = ["missionary", "resource-library"] as const;

const ENTRY_KEY = [...LIBRARY_KEY, "entry"] as const;

const ALWAYS_READ_AGAIN = { retry: false, staleTime: 0, gcTime: 0 } as const;

export const placeIn = (
  address: Pick<URLSearchParams, "get">,
): LibraryPlace => ({
  q: address.get("q")?.trim() ?? "",
  category: address.get("category")?.trim() ?? "",
  after: address.get("after") ?? "",
});

export function addressOf(path: string, place: Partial<LibraryPlace>) {
  const query = new URLSearchParams();

  for (const part of ["q", "category", "after"] as const) {
    if (place[part]) {
      query.set(part, place[part]);
    }
  }

  return query.size > 0 ? `${path}?${query}` : path;
}

export function useLibraryEntry({ enabled }: { enabled: boolean }) {
  return useQuery({
    queryKey: ENTRY_KEY,
    queryFn: async ({ signal }) =>
      await readAnswer(`${ROUTE}/entry`, resourcesEntryAnswerSchema, signal),
    enabled,
    retry: false,
    staleTime: 0,
  });
}

export function useOfferedResources(place: LibraryPlace) {
  return useQuery({
    queryKey: [...LIBRARY_KEY, "found", place],
    queryFn: async ({ signal, client }) => {
      const answer = await readAnswer(
        addressOf(ROUTE, place),
        offeredResourcesAnswerSchema,
        signal,
      );

      signal.throwIfAborted();
      client.setQueryData<ResourcesEntryAnswer>(ENTRY_KEY, {
        state: answer.offered ? "offered" : "not_offered",
      });

      return answer;
    },
    placeholderData: keepPreviousData,
    ...ALWAYS_READ_AGAIN,
  });
}

export function useOfferedResource(resourceId: string) {
  return useQuery({
    queryKey: [...LIBRARY_KEY, "one", resourceId],
    queryFn: async ({ signal }) =>
      await readAnswer(
        `${ROUTE}/${encodeURIComponent(resourceId)}`,
        offeredResourceAnswerSchema,
        signal,
      ),
    ...ALWAYS_READ_AGAIN,
  });
}

interface Opened {
  readonly resourceId: string;
  readonly leftAt: number;
}

interface Last {
  opened: Opened | null;
}

const last: Last = { opened: null };

export function rememberOpened(resourceId: string) {
  last.opened = { resourceId, leftAt: Date.now() };
}

export function takeOpened(readAt: number) {
  const { opened } = last;

  if (!opened || readAt < opened.leftAt) {
    return null;
  }

  last.opened = null;

  return opened.resourceId;
}
