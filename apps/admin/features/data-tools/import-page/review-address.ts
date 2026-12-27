import { groupSchema } from "@asym/api/admin/imports-migration/import-answers";
import {
  PROBLEM_WORDS,
  REASON_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { createSerializer, parseAsStringLiteral, useQueryStates } from "nuqs";
import { useCallback } from "react";

import type { RowGroup } from "./import-api";

import { runDetached } from "@/lib/detached";

const PARTS = {
  group: parseAsStringLiteral(groupSchema.options),
  reason: parseAsStringLiteral(Object.keys(REASON_WORDS)),
  problem: parseAsStringLiteral(Object.keys(PROBLEM_WORDS)),
};

const addressOf = createSerializer(PARTS);

export const groupAddress = (group: RowGroup) => addressOf({ group });

export function useReviewAddress() {
  const [{ group, reason, problem }, write] = useQueryStates(PARTS, {
    history: "push",
  });

  const clear = useCallback(() => {
    runDetached(write(null, { history: "replace" }));
  }, [write]);

  const showEveryReason = useCallback(() => {
    runDetached(write({ reason: null }, { history: "replace" }));
  }, [write]);

  const open = useCallback(
    (
      wanted: RowGroup,
      filter: { readonly reason?: string; readonly problem?: string } = {},
    ) => {
      runDetached(
        write({
          group: wanted,
          reason: filter.reason ?? null,
          problem: filter.problem ?? null,
        }),
      );
    },
    [write],
  );

  return {
    group,
    reason: group === "needs_decision" ? reason : null,
    problem: group === "needs_fixing" ? problem : null,
    open,
    clear,
    showEveryReason,
  };
}

export type ReviewAddress = ReturnType<typeof useReviewAddress>;
