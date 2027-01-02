"use client";

import { useConfig } from "@payloadcms/ui";
import { useRef, useState } from "react";

import { createRequestKey, postFolderCommand } from "./folder-api";
import type { FolderCommandFailure, FolderCommandPayload } from "./folder-api";
import type { LibraryFolders } from "./use-library-folders";

export function useFolderCommand(refreshFolders: LibraryFolders["refresh"]) {
  const {
    config: { routes },
  } = useConfig();

  const unanswered = useRef<FolderCommandPayload | null>(null);
  const [failure, setFailure] = useState<FolderCommandFailure | null>(null);
  const [isRefreshed, setIsRefreshed] = useState(false);

  const [busy, setBusy] = useState<"idle" | "refreshing" | "sending">("idle");

  function startOver() {
    unanswered.current = null;
    setFailure(null);
    setIsRefreshed(false);
  }

  async function send(command: (requestKey: string) => FolderCommandPayload) {
    const payload = unanswered.current ?? command(createRequestKey());

    unanswered.current = payload;
    setBusy("sending");
    setFailure(null);
    setIsRefreshed(false);

    const answer = await postFolderCommand({ apiRoute: routes.api, payload });

    setBusy("idle");

    if (answer.ok || !answer.retryable) {
      unanswered.current = null;
    }

    if (!answer.ok) {
      setFailure(answer);
    }

    return answer;
  }

  async function refresh() {
    setBusy("refreshing");

    const problem = await refreshFolders();

    startOver();
    setBusy("idle");
    setIsRefreshed(problem === null);
    setFailure(problem ? { ...problem, stale: !problem.permissionLost } : null);
  }

  return {
    failure,
    isRefreshed,
    isRefreshing: busy === "refreshing",
    isSending: busy === "sending",
    send,
    refresh,
    startOver,
  };
}

export type FolderCommand = ReturnType<typeof useFolderCommand>;
