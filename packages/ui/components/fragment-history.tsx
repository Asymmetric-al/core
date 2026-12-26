"use client";

import { useEffect } from "react";

import { isObjectValue } from "../lib/guards";
import { finishEntriesFirst } from "../lib/traversals";

type EntryState = {
  readonly __NA?: boolean;
  readonly __PRIVATE_NEXTJS_INTERNALS_TREE?: object;
  readonly corePageTree?: object;
} | null;

const readEntry = (): EntryState => {
  const state: unknown = window.history.state;

  return isObjectValue(state) ? state : null;
};

const writeEntry = (state: EntryState) => {
  History.prototype.replaceState.call(window.history, state, "");
};

export function FragmentHistory() {
  useEffect(() => {
    let page: { path: string; tree: object } | null = null;

    const rememberPage = () => {
      const entry = readEntry();

      const tree =
        entry?.__PRIVATE_NEXTJS_INTERNALS_TREE ?? entry?.corePageTree;

      if (tree) {
        page = { path: window.location.pathname, tree };
      }
    };

    const handToRouter = () => {
      const entry = readEntry();

      if (entry?.__NA || entry?.corePageTree) {
        return;
      }

      const mark =
        page?.path === window.location.pathname
          ? { corePageTree: page.tree }
          : null;

      if (window.history.state === null) {
        window.history.replaceState(mark ?? {}, "", window.location.href);
      } else if (entry && mark) {
        writeEntry({ ...entry, ...mark });
      }
    };

    const handReplacedToRouter = (event: NavigationCurrentEntryChangeEvent) => {
      if (event.navigationType === "replace") {
        handToRouter();
      }
    };

    const finishForRouter = (event: PopStateEvent) => {
      const state = readEntry();

      if (!state?.corePageTree || state.__NA) {
        return;
      }

      event.stopImmediatePropagation();

      const finished = {
        ...state,
        __NA: true,
        __PRIVATE_NEXTJS_INTERNALS_TREE: state.corePageTree,
      };

      writeEntry(finished);
      window.dispatchEvent(new PopStateEvent("popstate", { state: finished }));
    };

    const entries = "navigation" in window ? window.navigation : null;

    rememberPage();
    window.addEventListener("click", rememberPage, true);
    const stopFinishing = finishEntriesFirst(finishForRouter);
    window.addEventListener("hashchange", handToRouter);
    entries?.addEventListener("navigate", rememberPage);
    entries?.addEventListener("currententrychange", handReplacedToRouter);

    return () => {
      window.removeEventListener("click", rememberPage, true);
      stopFinishing();
      window.removeEventListener("hashchange", handToRouter);
      entries?.removeEventListener("navigate", rememberPage);
      entries?.removeEventListener("currententrychange", handReplacedToRouter);
    };
  }, []);

  return null;
}
