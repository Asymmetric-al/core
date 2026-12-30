import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { progressOf } from "@asym/api/admin/imports-migration/import-progress";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { useEffectEvent, useLayoutEffect, useRef } from "react";

import { checkWords } from "./check-status";
import { isEnded } from "./ended-banner";

const unfinishedEnd = (view: ImportAnswer) => {
  const { done, rows } = progressOf(view);

  return isEnded(view.status.code) && done < rows ? [view.notice] : [];
};

const phaseOf = (view: ImportAnswer) =>
  JSON.stringify([
    view.status.code,
    view.check?.state,
    view.check?.state === "running" && view.check.working,
    ...unfinishedEnd(view),
  ]);

function wordsOf(view: ImportAnswer): string | undefined {
  const { status, check, confirmed } = view;
  const ended = isEnded(status.code);

  if (status.code === "checking_file" && check !== null) {
    return check.state === "stopped"
      ? checkWords(check)
      : `${status.label}. ${checkWords(check)}`;
  }

  if (!confirmed && !ended) {
    return undefined;
  }

  const { words } = progressOf(view);
  const count = words === undefined ? null : `${words}.`;
  const [said = count] = unfinishedEnd(view);

  return said === null ? `${status.label}.` : `${status.label}. ${said}`;
}

export function useSayPhase(view: ImportAnswer | undefined) {
  const announce = useStatusAnnouncer();
  const isFirst = useRef(true);
  const said = useRef<string>(null);
  const phase = view === undefined ? undefined : phaseOf(view);

  const say = useEffectEvent((next: string, signal: AbortSignal) => {
    const words =
      view === undefined || (isFirst.current && !view.confirmed)
        ? undefined
        : wordsOf(view);

    isFirst.current = false;

    if (words === undefined) {
      said.current = next;

      return;
    }

    announce("");
    announce(words, signal, () => {
      said.current = next;
    });
  });

  useLayoutEffect(() => {
    if (phase === undefined || phase === said.current) {
      return;
    }

    const controller = new AbortController();
    say(phase, controller.signal);

    return () => controller.abort();
  }, [phase]);
}
