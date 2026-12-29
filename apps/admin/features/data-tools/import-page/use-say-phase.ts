import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { progressOf } from "@asym/api/admin/imports-migration/import-progress";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { useCallback, useRef } from "react";

import { checkWords } from "./check-status";
import { isEnded } from "./ended-banner";

const phaseOf = ({ status, check }: ImportAnswer) =>
  JSON.stringify([
    status.code,
    check?.state,
    check?.state === "running" && check.working,
  ]);

function wordsOf(view: ImportAnswer): string | undefined {
  const { status, check, confirmed, notice } = view;
  const ended = isEnded(status.code);

  if (status.code === "checking_file" && check !== null) {
    return check.state === "stopped"
      ? checkWords(check)
      : `${status.label}. ${checkWords(check)}`;
  }

  if (!confirmed && !ended) {
    return undefined;
  }

  const { done, rows, words } = progressOf(view);
  const count = words === undefined ? null : `${words}.`;
  const said = ended && done < rows ? notice : count;

  return said === null ? `${status.label}.` : `${status.label}. ${said}`;
}

export function useSayPhase() {
  const announce = useStatusAnnouncer();
  const known = useRef<string>(null);

  return useCallback(
    (view: ImportAnswer) => {
      const phase = phaseOf(view);
      const isFirst = known.current === null;

      if (known.current === phase) {
        return;
      }

      known.current = phase;
      const words = isFirst && !view.confirmed ? undefined : wordsOf(view);

      if (words !== undefined) {
        announce("");
        announce(words);
      }
    },
    [announce],
  );
}
