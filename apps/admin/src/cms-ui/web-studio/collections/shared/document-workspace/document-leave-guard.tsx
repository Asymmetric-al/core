"use client";

import {
  toast,
  useDocumentInfo,
  useRouter,
  useRouteTransition,
} from "@payloadcms/ui";
import { useEffect } from "react";

import { runDetached } from "../../../../../../lib/detached";
import { isSaveCheckedCollection } from "../../../../../cms/stale-document";
import { buildWebStudioAuthenticatedPreviewPath } from "../../../adapters/preview-url";
import { loadedSaveKey } from "../../../shell/web-studio-loaded-save";
import {
  isAnswerMissing,
  isSaveUnsettled,
  useSaveStatus,
} from "../../../shell/web-studio-save-status";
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
  holdsPreview = true,
  isUnsaved,
  payloadAsksOnLinks = false,
}: {
  holdsPreview?: boolean;
  isUnsaved: boolean;
  payloadAsksOnLinks?: boolean;
}): null {
  const router = useRouter();
  const { startRouteTransition } = useRouteTransition();
  const askBeforeLeaving = useAskBeforeLeaving();
  const { collectionSlug, id: documentId } = useDocumentInfo();
  const id = String(documentId ?? "");

  const key =
    isSaveCheckedCollection(collectionSlug) && id
      ? loadedSaveKey(collectionSlug, id)
      : null;

  const status = useSaveStatus(key);

  const isPreviewHeld =
    holdsPreview && collectionSlug === "pages" && isAnswerMissing(status);

  const shouldAsk = isUnsaved || isSaveUnsettled(status);
  const guardsLinks = shouldAsk && !(isUnsaved && payloadAsksOnLinks);

  useEffect(() => {
    if (!isPreviewHeld || !id) {
      return () => undefined;
    }

    const preview = buildWebStudioAuthenticatedPreviewPath({
      collectionSlug: "pages",
      id,
    });

    const hold = (event: MouseEvent) => {
      const link =
        event.target instanceof Element
          ? event.target.closest("a[href]")
          : null;

      if (
        !(link instanceof HTMLAnchorElement) ||
        link.origin !== window.location.origin
      ) {
        return;
      }

      if (
        link.pathname === preview ||
        link.pathname.includes(`/collections/pages/${id}/versions`)
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        toast.warning(
          `We need to confirm the save before ${link.pathname === preview ? "previewing" : "restoring"} this page.`,
          { id: "web-studio-unconfirmed-save" },
        );
      }
    };

    window.addEventListener("click", hold, true);
    window.addEventListener("auxclick", hold, true);

    return () => {
      window.removeEventListener("click", hold, true);
      window.removeEventListener("auxclick", hold, true);
    };
  }, [isPreviewHeld, id]);

  useEffect(
    () => (shouldAsk ? holdUnsavedForm() : () => undefined),
    [shouldAsk],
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
