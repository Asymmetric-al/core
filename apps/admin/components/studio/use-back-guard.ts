import { useEffect } from "react";

import { isNumber, isPlainObject } from "../../lib/value-guards";
import { answerBack, listenForBack } from "./back-listener";

function hasCoreShellIndex(
  state: unknown,
): state is { coreShellIndex: number } {
  return (
    isPlainObject(state) &&
    "coreShellIndex" in state &&
    isNumber(state.coreShellIndex)
  );
}

export function useBackGuard(
  hasUnsavedChanges: () => boolean,
  ask: (leave: () => void) => void,
): void {
  useEffect(() => {
    const originalPush = history.pushState.bind(history);
    const originalReplace = history.replaceState.bind(history);
    const initialHistoryState: unknown = history.state;

    let currentIndex = hasCoreShellIndex(initialHistoryState)
      ? initialHistoryState.coreShellIndex
      : 0;

    let active = true;
    let restoring = false;
    let approved = false;
    let afterRestore: (() => void) | null = null;
    let entriesCrossed: number | null = null;
    const entries = "navigation" in window ? window.navigation : null;

    const countEntriesCrossed = (event: NavigationCurrentEntryChangeEvent) => {
      entriesCrossed =
        event.navigationType === "traverse" && entries?.currentEntry
          ? entries.currentEntry.index - event.from.index
          : null;
    };

    originalReplace(
      isPlainObject(initialHistoryState)
        ? { ...initialHistoryState, coreShellIndex: currentIndex }
        : { coreShellIndex: currentIndex },
      "",
    );

    const pushState: History["pushState"] = (data, unused, url) => {
      if (!active) {
        originalPush(data, unused, url);

        return;
      }

      const rawData: unknown = data;
      const nextIndex = ++currentIndex;

      originalPush(
        isPlainObject(rawData)
          ? { ...rawData, coreShellIndex: nextIndex }
          : { coreShellIndex: nextIndex },
        unused,
        url,
      );
    };

    const replaceState: History["replaceState"] = (data, unused, url) => {
      if (!active) {
        originalReplace(data, unused, url);

        return;
      }

      const rawData: unknown = data;

      originalReplace(
        isPlainObject(rawData)
          ? { ...rawData, coreShellIndex: currentIndex }
          : { coreShellIndex: currentIndex },
        unused,
        url,
      );
    };

    history.pushState = pushState;
    history.replaceState = replaceState;

    const onPopState = (event: PopStateEvent) => {
      const eventState: unknown = event.state;

      const nextIndex = hasCoreShellIndex(eventState)
        ? eventState.coreShellIndex
        : null;

      if (restoring) {
        restoring = false;
        event.stopImmediatePropagation();
        afterRestore?.();
        afterRestore = null;

        return;
      }

      if (nextIndex === null) {
        return;
      }

      const delta = nextIndex - currentIndex;

      if (approved || !hasUnsavedChanges() || delta === 0) {
        approved = false;
        currentIndex = nextIndex;

        return;
      }

      const steps = entriesCrossed ?? delta;

      event.stopImmediatePropagation();
      restoring = true;
      afterRestore = () =>
        ask(() => {
          approved = true;
          history.go(steps);
        });
      history.go(-steps);
    };

    entries?.addEventListener("currententrychange", countEntriesCrossed);
    listenForBack();
    const stopAnswering = answerBack(onPopState);

    return () => {
      active = false;
      entries?.removeEventListener("currententrychange", countEntriesCrossed);

      if (history.pushState === pushState) {
        history.pushState = originalPush;
      }

      if (history.replaceState === replaceState) {
        history.replaceState = originalReplace;
      }

      stopAnswering();
    };
  }, [ask, hasUnsavedChanges]);
}
