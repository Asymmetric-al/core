"use client";

import {
  updateReaderChangeSchema,
  updateReadersSchema,
} from "@asym/api/admin/workers/envelopes";
import type {
  UpdateReader,
  UpdateReaderChange,
} from "@asym/api/admin/workers/envelopes";
import { ownApiFetch } from "@asym/database/own-api";
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";

import { readRoute, writeRoute } from "../route-answer";
import { workerQueryKey } from "./workers-api";

export type { UpdateReader } from "@asym/api/admin/workers/envelopes";

export const UPDATES_CAPABILITY = "updates.review";

const NOT_READ = "The people who can read them could not be loaded.";
const NOT_SAVED = "This couldn’t be saved. Please try again.";
const FIRST_PAGE: string | null = null;

const pathOf = (assignmentId: string) =>
  `/api/admin/workers/${encodeURIComponent(assignmentId)}/update-readers`;

function readersQueryKey(assignmentId: string) {
  return [...workerQueryKey(assignmentId), "update-readers"] as const;
}

export function useUpdateReaders(assignmentId: string, search: string) {
  return useInfiniteQuery({
    queryKey: [...readersQueryKey(assignmentId), search] as const,
    initialPageParam: FIRST_PAGE,
    queryFn: ({ pageParam, signal }) => {
      const asked = new URLSearchParams();

      if (search) {
        asked.set("search", search);
      }

      if (pageParam !== null) {
        asked.set("after", pageParam);
      }

      return readRoute(
        () =>
          ownApiFetch(`${pathOf(assignmentId)}?${asked}`, {
            credentials: "same-origin",
            headers: { accept: "application/json" },
            signal,
          }),
        updateReadersSchema,
        { refused: NOT_READ, unread: NOT_READ },
        () => null,
      );
    },
    getNextPageParam: (page) => page.next ?? undefined,
    placeholderData: keepPreviousData,
    staleTime: 0,
    retry: false,
  });
}

export function useSetUpdateReader(assignmentId: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (change: UpdateReaderChange) =>
      writeRoute(
        () =>
          ownApiFetch(pathOf(assignmentId), {
            method: "POST",
            credentials: "same-origin",
            headers: {
              accept: "application/json",
              "content-type": "application/json",
            },
            body: JSON.stringify(change),
          }),
        updateReaderChangeSchema,
        { refused: NOT_SAVED },
        () => null,
      ),
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: readersQueryKey(assignmentId),
      }),
  });
}

export const nameOf = (reader: UpdateReader) =>
  reader.name.trim() || "Person without a name";
