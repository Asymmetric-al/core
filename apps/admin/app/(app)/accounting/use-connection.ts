import {
  CONNECT_PROVIDER_PARAM,
  CONNECT_RESULT_PARAM,
} from "@asym/api/admin/accounting/connection-answer";
import { loadDocument } from "@asym/database/document-reload";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import { ACCOUNTING_QUERY_KEY } from "./accounting-api";
import { focusSoon } from "./books-form";
import {
  BOOK_CHANGES_QUERY_KEY,
  beginConnection,
  confirmConnection,
  loadBookChanges,
  readConnectReturn,
} from "./connection-api";
import type { ConfirmConnection, ConnectReturn } from "./connection-api";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

export function useConnectResult(): [ConnectReturn | null, () => void] {
  const [result, setResult] = useState(() =>
    readConnectReturn(globalThis.location.search),
  );

  useEffect(() => {
    if (readConnectReturn(window.location.search)) {
      const url = new URL(window.location.href);
      url.searchParams.delete(CONNECT_RESULT_PARAM);
      url.searchParams.delete(CONNECT_PROVIDER_PARAM);
      window.history.replaceState(window.history.state, "", url);
    }
  }, []);

  return [result, () => setResult(null)];
}

export const useBookChanges = (booksExist: boolean) =>
  useQuery({
    queryKey: BOOK_CHANGES_QUERY_KEY,
    queryFn: ({ signal }) => loadBookChanges(signal),
    enabled: booksExist,
    retry: false,
  });

export function useBeginConnection(
  heading: RefObject<HTMLHeadingElement | null>,
) {
  const queryClient = useQueryClient();

  const begin = useMutation({
    mutationFn: beginConnection,
    onSuccess: ({ authorizationUrl }) => loadDocument(authorizationUrl),
    onError: async () => {
      await queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });
      focusSoon(heading, { onlyIfLost: true });
    },
  });

  const { reset } = begin;

  useEffect(() => {
    const comeBack = ({ persisted }: PageTransitionEvent) => {
      if (persisted) {
        runDetached(
          queryClient
            .invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY })
            .then(reset),
        );
      }
    };

    window.addEventListener("pageshow", comeBack);

    return () => window.removeEventListener("pageshow", comeBack);
  }, [queryClient, reset]);

  return begin;
}

export function useConfirmConnection(
  heading: RefObject<HTMLHeadingElement | null>,
  moveHeading: RefObject<HTMLHeadingElement | null>,
) {
  const queryClient = useQueryClient();
  const attempt = useRef({ id: "", asked: "" });

  const focusResult = ({ move }: ConfirmConnection) =>
    ((move ? moveHeading.current : null) ?? heading.current)?.focus();

  return useMutation({
    mutationFn: (command: ConfirmConnection) => {
      const asked = JSON.stringify([
        command.attemptId,
        command.company.candidateId,
        command.move,
      ]);

      if (attempt.current.asked !== asked) {
        attempt.current = { id: crypto.randomUUID(), asked };
      }

      return confirmConnection(command, attempt.current.id);
    },
    onSuccess: async (_confirmed, command) => {
      await queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });
      focusResult(command);
    },
    onError: async (error, command) => {
      if (!isUnknownOutcome(error)) {
        attempt.current = { id: "", asked: "" };
      }

      await queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });
      focusResult(command);
    },
  });
}
