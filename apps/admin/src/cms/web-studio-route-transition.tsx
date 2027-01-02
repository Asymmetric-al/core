"use client";

import { RouteTransitionProvider as usePayloadRouteTransition } from "@payloadcms/ui";
import {
  isValidElement,
  startTransition,
  useCallback,
  useMemo,
  useOptimistic,
  useRef,
  useState,
} from "react";

import { isString } from "../../lib/value-guards";

import type { useRouteTransition } from "@payloadcms/ui";
import type { ReactNode } from "react";

type RouteTransition = ReturnType<typeof useRouteTransition>;

const LINE_WIDTH = 0.4;

async function waitForHolds(holds: ReadonlySet<Promise<void>>): Promise<void> {
  if (holds.size > 0) {
    await Promise.all(holds);
    await waitForHolds(holds);
  }
}

export function StudioRouteTransition({ children }: { children: ReactNode }) {
  const provided = usePayloadRouteTransition({ children: null });
  const [isChanging, setIsChanging] = useOptimistic(false);
  const [isHeld, setIsHeld] = useState(false);
  const holds = useRef(new Set<Promise<void>>());
  const isTransitioning = isChanging || isHeld;

  const startRouteTransition = useCallback<
    RouteTransition["startRouteTransition"]
  >(
    (change) => {
      const run = async () => {
        setIsChanging(true);
        await change?.();
        await waitForHolds(holds.current);
      };

      let action = Promise.resolve();

      startTransition(() => {
        action = run();

        return action;
      });

      return action;
    },
    [setIsChanging],
  );

  const holdRouteTransition = useCallback(() => {
    let release: (() => void) | undefined;

    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });

    holds.current.add(hold);
    setIsHeld(true);

    return () => {
      if (holds.current.delete(hold)) {
        release?.();
        setIsHeld(holds.current.size > 0);
      }
    };
  }, []);

  const value = useMemo<RouteTransition>(
    () => ({
      holdRouteTransition,
      isTransitioning,
      startRouteTransition,
      transitionProgress: LINE_WIDTH,
    }),
    [holdRouteTransition, isTransitioning, startRouteTransition],
  );

  if (!isValidElement(provided) || isString(provided.type)) {
    return children;
  }

  const { type: TransitionContext } = provided;

  return <TransitionContext value={value}>{children}</TransitionContext>;
}
