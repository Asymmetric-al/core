"use client";

import * as React from "react";

import { BREAKPOINTS, getBreakpoint } from "../responsive";
import type { Breakpoint } from "../responsive";

type MediaMatch = (media: MediaQueryList) => boolean;

const mobile = () => window.innerWidth < BREAKPOINTS.md;
const desktop = () => window.innerWidth >= BREAKPOINTS.lg;
const queryMatches: MediaMatch = (media) => media.matches;

function createMediaSnapshot() {
  let matches = false;

  return {
    read: () => matches,
    subscribe(query: string, match: MediaMatch, notify: () => void) {
      const media = window.matchMedia(query);

      const update = () => {
        matches = match(media);
        notify();
      };

      media.addEventListener("change", update);
      update();

      return () => media.removeEventListener("change", update);
    },
  };
}

function useMediaMatch(query: string, match: MediaMatch) {
  const [snapshot] = React.useState(createMediaSnapshot);

  const subscribe = React.useCallback(
    (notify: () => void) => snapshot.subscribe(query, match, notify),
    [match, query, snapshot],
  );

  return React.useSyncExternalStore(subscribe, snapshot.read, snapshot.read);
}

export function useIsMobile() {
  return useMediaMatch(`(max-width: ${BREAKPOINTS.md - 1}px)`, mobile);
}

export function useIsTablet() {
  const [isTablet, setIsTablet] = React.useState<boolean | undefined>(
    undefined,
  );

  React.useEffect(() => {
    const checkTablet = () => {
      const width = window.innerWidth;
      setIsTablet(width >= BREAKPOINTS.md && width < BREAKPOINTS.lg);
    };

    const mqlMin = window.matchMedia(`(min-width: ${BREAKPOINTS.md}px)`);
    const mqlMax = window.matchMedia(`(max-width: ${BREAKPOINTS.lg - 1}px)`);

    const onChange = () => checkTablet();
    mqlMin.addEventListener("change", onChange);
    mqlMax.addEventListener("change", onChange);
    checkTablet();

    return () => {
      mqlMin.removeEventListener("change", onChange);
      mqlMax.removeEventListener("change", onChange);
    };
  }, []);

  return !!isTablet;
}

export function useIsDesktop() {
  return useMediaMatch(`(min-width: ${BREAKPOINTS.lg}px)`, desktop);
}

export function useBreakpoint() {
  const [breakpoint, setBreakpoint] = React.useState<Breakpoint | "xs">("xs");

  React.useEffect(() => {
    const updateBreakpoint = () => {
      setBreakpoint(getBreakpoint(window.innerWidth));
    };

    updateBreakpoint();
    window.addEventListener("resize", updateBreakpoint);

    return () => window.removeEventListener("resize", updateBreakpoint);
  }, []);

  return breakpoint;
}

export function useMediaQuery(query: string) {
  return useMediaMatch(query, queryMatches);
}

export interface ResponsiveState {
  isMobile: boolean;
  isTablet: boolean;
  isDesktop: boolean;
  breakpoint: Breakpoint | "xs";
  width: number;
}

export function useResponsive(): ResponsiveState {
  const [state, setState] = React.useState<ResponsiveState>({
    isMobile: false,
    isTablet: false,
    isDesktop: true,
    breakpoint: "lg",
    width: BREAKPOINTS.lg,
  });

  React.useEffect(() => {
    const updateState = () => {
      const width = window.innerWidth;
      setState({
        isMobile: width < BREAKPOINTS.md,
        isTablet: width >= BREAKPOINTS.md && width < BREAKPOINTS.lg,
        isDesktop: width >= BREAKPOINTS.lg,
        breakpoint: getBreakpoint(width),
        width,
      });
    };

    updateState();
    window.addEventListener("resize", updateState);

    return () => window.removeEventListener("resize", updateState);
  }, []);

  return state;
}

export const useMobile = useIsMobile;
