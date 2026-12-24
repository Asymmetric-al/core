import { useEffect } from "react";

import { isNumber, isPlainObject } from "../../lib/value-guards";
import { answerBack, listenForBack } from "./back-listener";

const TRAVERSAL_LIMIT_MS = 5000;
const HISTORY_REST_MS = 50;

type ShellPlace = {
  readonly index: number;
  readonly entryKey: string | undefined;
};

const entryKeyNow = () =>
  "navigation" in window ? window.navigation.currentEntry?.key : undefined;

function shellPlaceOf(source: History | PopStateEvent): ShellPlace | null {
  const state: unknown = source.state;

  return isPlainObject(state) &&
    "coreShellIndex" in state &&
    isNumber(state.coreShellIndex)
    ? { index: state.coreShellIndex, entryKey: entryKeyNow() }
    : null;
}

function stepsBetween(from: ShellPlace, to: ShellPlace): number {
  const keys =
    "navigation" in window
      ? window.navigation.entries().map(({ key }) => key)
      : [];

  const [start = -1, end = -1] = [from, to].map(({ entryKey }) =>
    entryKey ? keys.indexOf(entryKey) : -1,
  );

  return start < 0 || end < 0 ? to.index - from.index : end - start;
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

    let ownPlace: ShellPlace = {
      index: shellPlaceOf(history)?.index ?? 0,
      entryKey: entryKeyNow(),
    };

    let active = true;
    let refusedDestination: ShellPlace | null = null;
    let historyRests: ReturnType<typeof setTimeout> | undefined;
    let question: symbol | null = null;
    let agreedDestination: ShellPlace | null = null;
    let agreementEnds: ReturnType<typeof setTimeout> | undefined;

    const isOnTheWay = (place: ShellPlace, destination: ShellPlace) =>
      Math.min(ownPlace.index, destination.index) <= place.index &&
      place.index <= Math.max(ownPlace.index, destination.index);

    const forgetAnswer = () => {
      question = null;
      agreedDestination = null;
      clearTimeout(agreementEnds);
    };

    const stopReturning = () => {
      refusedDestination = null;
      clearTimeout(historyRests);
    };

    const askToLeave = (destination: ShellPlace) => {
      const asked = Symbol("leave question");
      question = asked;
      ask(() => {
        if (question !== asked) {
          return;
        }

        forgetAnswer();
        agreedDestination = destination;
        agreementEnds = setTimeout(forgetAnswer, TRAVERSAL_LIMIT_MS);
        history.go(stepsBetween(ownPlace, destination));
      });
    };

    const refuse = (
      event: PopStateEvent,
      landed: ShellPlace | null,
      destination: ShellPlace,
    ) => {
      event.stopImmediatePropagation();
      refusedDestination = destination;
      clearTimeout(historyRests);
      historyRests = setTimeout(() => {
        const left = landed ? stepsBetween(landed, ownPlace) : 0;

        if (left !== 0) {
          history.go(left);

          return;
        }

        stopReturning();
        askToLeave(destination);
      }, HISTORY_REST_MS);
    };

    originalReplace(
      isPlainObject(initialHistoryState)
        ? { ...initialHistoryState, coreShellIndex: ownPlace.index }
        : { coreShellIndex: ownPlace.index },
      "",
    );

    const pushState: History["pushState"] = (data, unused, url) => {
      if (!active) {
        originalPush(data, unused, url);

        return;
      }

      const rawData: unknown = data;
      const index = (shellPlaceOf(history) ?? ownPlace).index + 1;
      stopReturning();
      forgetAnswer();

      originalPush(
        isPlainObject(rawData)
          ? { ...rawData, coreShellIndex: index }
          : { coreShellIndex: index },
        unused,
        url,
      );
      ownPlace = { index, entryKey: entryKeyNow() };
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
          ? { ...rawData, coreShellIndex: ownPlace.index }
          : { coreShellIndex: ownPlace.index },
        unused,
        url,
      );

      if (!refusedDestination) {
        ownPlace = { ...ownPlace, entryKey: entryKeyNow() };
      }

      if (location.pathname !== pathname) {
        forgetAnswer();
      }
    };

    history.pushState = pushState;
    history.replaceState = replaceState;

    const onPopState = (event: PopStateEvent) => {
      const landed = shellPlaceOf(event);

      if (refusedDestination) {
        const isFurther = landed && !isOnTheWay(landed, refusedDestination);
        refuse(event, landed, isFurther ? landed : refusedDestination);

        return;
      }

      if (
        landed &&
        agreedDestination &&
        landed.index !== agreedDestination.index &&
        isOnTheWay(landed, agreedDestination)
      ) {
        event.stopImmediatePropagation();
        history.go(stepsBetween(landed, agreedDestination));

        return;
      }

      if (landed?.index === ownPlace.index) {
        ownPlace = landed;

        return;
      }

      const isAgreed = landed?.index === agreedDestination?.index;
      forgetAnswer();

      if (!landed) {
        return;
      }

      if (isAgreed || !hasUnsavedChanges()) {
        ownPlace = landed;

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
