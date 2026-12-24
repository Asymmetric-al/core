import { CONNECT_RESULT_PARAM } from "@asym/api/admin/accounting/connection-answer";
import type { ConnectResult } from "@asym/api/admin/accounting/connection-answer";
import { loadDocument } from "@asym/database/document-reload";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import { runDetached } from "../_lib/route-guards";
import { ACCOUNTING_QUERY_KEY } from "./accounting-api";
import { focusSoon } from "./books-form";
import {
  beginConnection,
  confirmConnection,
  readConnectResult,
} from "./connection-api";
import type { ConfirmConnection } from "./connection-api";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

export function useConnectResult(): [ConnectResult | null, () => void] {
  const [result, setResult] = useState(() =>
    readConnectResult(globalThis.location.search),
  );

  useEffect(() => {
    if (readConnectResult(window.location.search)) {
      const url = new URL(window.location.href);
      url.searchParams.delete(CONNECT_RESULT_PARAM);
      window.history.replaceState(window.history.state, "", url);
    }
  }, []);

  return [result, () => setResult(null)];
}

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
) {
  const queryClient = useQueryClient();
  const attempt = useRef({ id: "", attemptId: "" });

  return useMutation({
    mutationFn: (command: ConfirmConnection) => {
      if (attempt.current.attemptId !== command.attemptId) {
        attempt.current = {
          id: crypto.randomUUID(),
          attemptId: command.attemptId,
        };
      }

      return confirmConnection(command, attempt.current.id);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });
      heading.current?.focus();
    },
    onError: async (error) => {
      if (!isUnknownOutcome(error)) {
        attempt.current = { id: "", attemptId: "" };
      }

      await queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });
      heading.current?.focus();
    },
  });
}
