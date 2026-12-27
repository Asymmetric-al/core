"use client";

import {
  guideEntryAnswerSchema,
  guideInvitationSchema,
  offeredGuideAnswerSchema,
} from "@asym/api/starting-guide/answer";
import { ownApiFetch } from "@asym/database/own-api";
import { useMutation, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";

import type {
  GuideEntryAnswer,
  GuideInvitation,
  OfferedGuideAnswer,
} from "@asym/api/starting-guide/answer";
import type { z } from "zod";

const ENTRY_KEY = ["missionary", "starting-guide", "entry"] as const;

const GUIDE_KEY = ["missionary", "starting-guide", "guide"] as const;

const INVITATION_KEY = ["missionary", "starting-guide", "invitation"] as const;

const INVITATION_ROUTE = "/api/missionary/starting-guide/invitation";

export async function readAnswer<Schema extends z.ZodType>(
  route: string,
  schema: Schema,
  signal?: AbortSignal,
): Promise<z.output<Schema>> {
  const response = await ownApiFetch(route, { method: "GET", signal });

  if (!response.ok) {
    throw new Error(`Resources answered ${response.status}`);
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

export function useGuideInvitation({ enabled }: { enabled: boolean }) {
  return useQuery({
    queryKey: INVITATION_KEY,
    queryFn: async ({ signal }) =>
      await readAnswer(INVITATION_ROUTE, guideInvitationSchema, signal),
    enabled,
    retry: false,
    staleTime: 0,
  });
}

async function putInvitation(choice: GuideInvitation) {
  const response = await ownApiFetch(INVITATION_ROUTE, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(choice),
  });

  if (!response.ok) {
    throw new Error(`The Home setting answered ${response.status}`);
  }

  return guideInvitationSchema.parse(await response.json());
}

async function storeInvitation(choice: GuideInvitation) {
  try {
    return await putInvitation(choice);
  } catch (error) {
    const stored = await readAnswer(INVITATION_ROUTE, guideInvitationSchema);

    if (stored.hidden !== choice.hidden) {
      throw error;
    }

    return stored;
  }
}

export function useSetGuideInvitation() {
  return useMutation({
    mutationFn: storeInvitation,
    networkMode: "always",
    onSuccess: async (answer, _choice, _result, { client }) => {
      await client.cancelQueries({ queryKey: INVITATION_KEY });
      client.setQueryData<GuideInvitation>(INVITATION_KEY, answer);
    },
    onError: () => {
      toast.error(
        "We couldn’t confirm that your choice for Home was saved. Please try again.",
      );
    },
  });
}
