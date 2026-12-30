import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { progressOf } from "@asym/api/admin/imports-migration/import-progress";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { useEffectEvent, useLayoutEffect, useRef } from "react";

import { checkWords } from "./check-status";
import { isEnded } from "./ended-banner";

const phaseOf = ({ status, check, hidden }: ImportAnswer) =>
  JSON.stringify([
    hidden,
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

export function useSayPhase(view: ImportAnswer | undefined) {
  const announce = useStatusAnnouncer();
  const known = useRef<{ phase: string; first: boolean }>(null);
  const phase = view === undefined ? undefined : phaseOf(view);

  const say = useEffectEvent((first: boolean, signal: AbortSignal) => {
    if (view === undefined || (first && !view.confirmed)) {
      return;
    }

    const words = wordsOf(view);

    if (words !== undefined) {
      announce("");
      announce(words, signal);
    }
  });

  useLayoutEffect(() => {
    const controller = new AbortController();

    if (phase === undefined) {
      known.current = null;
    } else {
      const first =
        known.current === null ||
        (known.current.first && known.current.phase === phase);

      known.current = { phase, first };
      say(first, controller.signal);
    }

    return () => controller.abort();
  }, [phase]);
}
