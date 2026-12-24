import type { FundMappingAnswer } from "@asym/api/admin/accounting/mapping-answer";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";

import { ACCOUNTING_QUERY_KEY } from "./accounting-api";
import { MAPPING_QUERY_KEY, activateFundMapping } from "./fund-mapping-api";
import type { UseMapping } from "./fund-mapping-api";
import { fateOf } from "./fund-mapping-words";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

export function useActivateMapping({
  onUsed,
  onNotUsed,
}: {
  onUsed: () => void;
  onNotUsed: () => void;
}) {
  const queryClient = useQueryClient();
  const attempt = useRef({ id: "", content: "" });

  return useMutation({
    mutationFn: (command: UseMapping) => {
      const content = JSON.stringify(command);

      if (attempt.current.content !== content) {
        attempt.current = { id: crypto.randomUUID(), content };
      }

      return activateFundMapping(command, attempt.current.id);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });
      onUsed();
    },
    onError: async (error, command) => {
      const lost = isUnknownOutcome(error);

      if (!lost) {
        attempt.current = { id: "", content: "" };
      }

      await queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });

      const latest =
        queryClient.getQueryData<FundMappingAnswer>(MAPPING_QUERY_KEY);

      const fate =
        latest?.state === "found" ? fateOf(command, latest.mapping) : "unknown";

      if (lost && fate === "stored") {
        onUsed();
      } else if (!lost || fate !== "unknown") {
        onNotUsed();
      }
    },
  });
}
