import { useEffect } from "react";

import { isNumber, isPlainObject } from "../../lib/value-guards";
import { answerBack, listenForBack } from "./back-listener";

const TRAVERSAL_LIMIT_MS = 5000;
const HISTORY_REST_MS = 50;

function shellIndexOf(place: History | PopStateEvent): number | null {
  const state: unknown = place.state;

  return isPlainObject(state) &&
    "coreShellIndex" in state &&
    isNumber(state.coreShellIndex)
    ? state.coreShellIndex
    : null;
}

export function useBackGuard(
  hasUnsavedChanges: () => boolean,
  ask: (leave: () => void) => void,
  onAgreedArrival?: () => void,
): void {
  useEffect(() => {
    const originalPush = history.pushState.bind(history);
    const originalReplace = history.replaceState.bind(history);
    const initialHistoryState: unknown = history.state;
    let currentIndex = shellIndexOf(history) ?? 0;
    let active = true;
    let refusedDestination: number | null = null;
    let historyRests: ReturnType<typeof setTimeout> | undefined;
    let question: symbol | null = null;
    let agreedDestination: number | null = null;
    let agreementEnds: ReturnType<typeof setTimeout> | undefined;

    const isOnTheWay = (index: number, destination: number) =>
      Math.min(currentIndex, destination) <= index &&
      index <= Math.max(currentIndex, destination);

    const forgetAnswer = () => {
      question = null;
      agreedDestination = null;
      clearTimeout(agreementEnds);
    };

    const stopReturning = () => {
      refusedDestination = null;
      clearTimeout(historyRests);
    };

    const askToLeave = (destination: number) => {
      const asked = Symbol("leave question");
      question = asked;
      ask(() => {
        if (question !== asked) {
          return;
        }

        forgetAnswer();
        agreedDestination = destination;
        agreementEnds = setTimeout(forgetAnswer, TRAVERSAL_LIMIT_MS);
        history.go(destination - currentIndex);
      });
    };

    const refuse = (
      event: PopStateEvent,
      landed: number | null,
      destination: number,
    ) => {
      event.stopImmediatePropagation();
      refusedDestination = destination;
      clearTimeout(historyRests);
      historyRests = setTimeout(() => {
        if (landed !== null && landed !== currentIndex) {
          history.go(currentIndex - landed);

          return;
        }

        stopReturning();
        askToLeave(destination);
      }, HISTORY_REST_MS);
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
      currentIndex = (shellIndexOf(history) ?? currentIndex) + 1;
      stopReturning();
      forgetAnswer();

      originalPush(
        isPlainObject(rawData)
          ? { ...rawData, coreShellIndex: currentIndex }
          : { coreShellIndex: currentIndex },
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
      const { pathname } = location;

      originalReplace(
        isPlainObject(rawData)
          ? { ...rawData, coreShellIndex: currentIndex }
          : { coreShellIndex: currentIndex },
        unused,
        url,
      );

      if (location.pathname !== pathname) {
        forgetAnswer();
      }
    };

    history.pushState = pushState;
    history.replaceState = replaceState;

    const onPopState = (event: PopStateEvent) => {
      const landed = shellIndexOf(event);

      if (refusedDestination !== null) {
        const isFurther =
          landed !== null && !isOnTheWay(landed, refusedDestination);

        refuse(event, landed, isFurther ? landed : refusedDestination);

        return;
      }

      if (
        landed !== null &&
        agreedDestination !== null &&
        landed !== agreedDestination &&
        isOnTheWay(landed, agreedDestination)
      ) {
        event.stopImmediatePropagation();
        history.go(agreedDestination - landed);

        return;
      }

      if (landed === currentIndex) {
        return;
      }

      const isAgreed = landed !== null && landed === agreedDestination;
      forgetAnswer();

      if (landed === null) {
        return;
      }

      if (isAgreed || !hasUnsavedChanges()) {
        currentIndex = landed;

        if (isAgreed) {
          onAgreedArrival?.();
        }

        return;
      }

      refuse(event, landed, landed);
    };

    listenForBack();
    const stopAnswering = answerBack(onPopState);

    return () => {
      active = false;
      stopReturning();
      forgetAnswer();

      if (history.pushState === pushState) {
        history.pushState = originalPush;
      }

      if (history.replaceState === replaceState) {
        history.replaceState = originalReplace;
      }

      stopAnswering();
    };
  }, [ask, hasUnsavedChanges, onAgreedArrival]);
}
