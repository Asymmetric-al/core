"use client";

import {
  guideEntryAnswerSchema,
  offeredGuideAnswerSchema,
} from "@asym/api/starting-guide/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { useQuery } from "@tanstack/react-query";

import type {
  GuideEntryAnswer,
  OfferedGuideAnswer,
} from "@asym/api/starting-guide/answer";
import type { z } from "zod";

const ENTRY_KEY = ["missionary", "starting-guide", "entry"] as const;

const GUIDE_KEY = ["missionary", "starting-guide", "guide"] as const;

async function readAnswer<Schema extends z.ZodType>(
  route: string,
  schema: Schema,
  signal: AbortSignal,
): Promise<z.output<Schema>> {
  const response = await ownApiFetch(route, { method: "GET", signal });

  if (!response.ok) {
    throw new Error(`The guide answered ${response.status}`);
  }

  return schema.parse(await response.json());
}

export function useStartingGuideEntry({ enabled }: { enabled: boolean }) {
  return useQuery({
    queryKey: ENTRY_KEY,
    queryFn: async ({ signal, client }) => {
      const answer = await readAnswer(
        "/api/missionary/starting-guide/entry",
        guideEntryAnswerSchema,
        signal,
      );

      if (answer.state === "not_offered" && client.getQueryState(GUIDE_KEY)) {
        await client.cancelQueries({ queryKey: GUIDE_KEY });
        client.setQueryData<OfferedGuideAnswer>(GUIDE_KEY, answer);
      }

      return answer;
    },
    enabled,
    retry: false,
    staleTime: 0,
  });
}

export function useResourcesOffered({ enabled }: { enabled: boolean }) {
  const entry = useStartingGuideEntry({ enabled });

  return entry.data ? entry.data.state === "offered" : entry.isError;
}

export function useStartingGuide() {
  return useQuery({
    queryKey: GUIDE_KEY,
    queryFn: async ({ signal, client }) => {
      const answer = await readAnswer(
        "/api/missionary/starting-guide",
        offeredGuideAnswerSchema,
        signal,
      );

      signal.throwIfAborted();

      if (answer.state === "not_offered") {
        await client.cancelQueries({ queryKey: ENTRY_KEY });
      }

      client.setQueryData<GuideEntryAnswer>(
        ENTRY_KEY,
        answer.state === "offered"
          ? { state: "offered", title: answer.guide.title }
          : answer,
      );

      return answer;
    },
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
}
