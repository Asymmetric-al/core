"use client";

import { useRouter, useRouteTransition } from "@payloadcms/ui";
import { useEffect } from "react";

import { runDetached } from "../../../../../../lib/detached";
import { holdUnsavedForm } from "../../../../../cms/web-studio-document-load";
import { useAskBeforeLeaving } from "../../../shell/web-studio-leave-question";

function addressOutsideThisPage(event: MouseEvent): string | null {
  if (
    event.button !== 0 ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  ) {
    return null;
  }

  const link =
    event.target instanceof Element ? event.target.closest("a[href]") : null;

  if (
    !(link instanceof HTMLAnchorElement) ||
    link.target === "_blank" ||
    link.hasAttribute("download") ||
    !/^https?:$/.test(link.protocol)
  ) {
    return null;
  }

  const here = window.location;

  return link.origin === here.origin &&
    link.pathname === here.pathname &&
    link.search === here.search
    ? null
    : link.href;
}

export function DocumentLeaveGuard({
  isUnsaved,
  payloadAsksOnLinks = false,
}: {
  isUnsaved: boolean;
  payloadAsksOnLinks?: boolean;
}) {
  const router = useRouter();
  const { startRouteTransition } = useRouteTransition();
  const askBeforeLeaving = useAskBeforeLeaving();
  const guardsLinks = isUnsaved && !payloadAsksOnLinks;

  useEffect(
    () => (isUnsaved ? holdUnsavedForm() : () => undefined),
    [isUnsaved],
  );

  useEffect(() => {
    if (!guardsLinks) {
      return () => undefined;
    }

    const askBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };

    const askBeforeLink = (event: MouseEvent) => {
      const next = addressOutsideThisPage(event);

      if (next) {
        event.preventDefault();
        event.stopImmediatePropagation();
        askBeforeLeaving(() => {
          runDetached(startRouteTransition(() => router.push(next)));
        });
      }
    };

    window.addEventListener("beforeunload", askBeforeUnload);
    window.addEventListener("click", askBeforeLink, { capture: true });

    return () => {
      window.removeEventListener("beforeunload", askBeforeUnload);
      window.removeEventListener("click", askBeforeLink, { capture: true });
    };
  }, [askBeforeLeaving, guardsLinks, router, startRouteTransition]);

  return null;
}
