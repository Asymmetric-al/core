import type { DonorTermsAnswer } from "@asym/api/admin/accounting/terms-answer";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";

import { ACCOUNTING_QUERY_KEY } from "./accounting-api";
import { TERMS_QUERY_KEY, decideDonorTerms } from "./donor-terms-api";
import type { DecideTerms } from "./donor-terms-api";
import { fateOf } from "./donor-terms-words";

import { isUnknownOutcome } from "@/features/mission-control/route-answer";

export function useDecideTerms(onSaved: () => void) {
  const queryClient = useQueryClient();
  const attempt = useRef({ id: "", content: "" });

  const reload = () =>
    queryClient.invalidateQueries({ queryKey: ACCOUNTING_QUERY_KEY });

  const isStored = (command: DecideTerms) => {
    const latest = queryClient.getQueryData<DonorTermsAnswer>(TERMS_QUERY_KEY);

    return (
      latest?.state === "found" && fateOf(command, latest.terms) === "stored"
    );
  };

  return useMutation({
    mutationFn: async (command: DecideTerms) => {
      const content = JSON.stringify(command);

      if (attempt.current.content !== content) {
        attempt.current = { id: crypto.randomUUID(), content };
      }

      try {
        await decideDonorTerms(command, attempt.current.id);
      } catch (error) {
        const lost = isUnknownOutcome(error);

        if (!lost) {
          attempt.current = { id: "", content: "" };
        }

        await reload();

        if (lost && isStored(command)) {
          return;
        }

        throw error;
      }

      await reload();
    },
    onSuccess: onSaved,
  });
}
