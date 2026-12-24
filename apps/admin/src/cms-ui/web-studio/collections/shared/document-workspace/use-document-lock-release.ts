import { useAuth, useDocumentInfo } from "@payloadcms/ui";
import { extractID, formatAdminURL } from "payload/shared";
import { useEffect, useLayoutEffect } from "react";

import { runDetached } from "../../../../../../lib/detached";

import type { WebStudioCollectionConfig } from "../../config";
import type { User } from "payload";

type DocumentLock = ReturnType<
  typeof useDocumentInfo
>["documentLockState"]["current"];

function isOwnLockWithoutEditor(
  currentEditor: User | null | undefined,
  lock: DocumentLock,
  userId: string | number,
): boolean {
  if (currentEditor || !lock?.isLocked) {
    return false;
  }

  return extractID(lock.user) === userId;
}

function useTakenOverLock() {
  const { user } = useAuth();

  const {
    currentEditor,
    documentLockState,
    setCurrentEditor,
    setDocumentIsLocked,
  } = useDocumentInfo();

  useLayoutEffect(() => {
    if (
      user &&
      isOwnLockWithoutEditor(currentEditor, documentLockState.current, user.id)
    ) {
      setCurrentEditor?.(user);
      setDocumentIsLocked?.(true);
    }
  }, [
    currentEditor,
    documentLockState,
    setCurrentEditor,
    setDocumentIsLocked,
    user,
  ]);
}

export function useDocumentLockRelease({
  apiRoute,
  collection,
  documentId,
  holder,
}: {
  apiRoute: string;
  collection: WebStudioCollectionConfig["slug"];
  documentId: string | null;
  holder: string | number | null;
}) {
  useTakenOverLock();

  useEffect(() => {
    if (!documentId || holder === null) {
      return () => undefined;
    }

    const release = () => {
      const ownLock = new URLSearchParams({
        "where[document.relationTo][equals]": collection,
        "where[document.value][equals]": documentId,
        "where[user.value][equals]": String(holder),
      });

      const address = formatAdminURL({
        apiRoute,
        path: "/payload-locked-documents",
      });

      runDetached(
        Promise.allSettled([
          fetch(`${address}?${ownLock}`, {
            credentials: "include",
            keepalive: true,
            method: "DELETE",
          }),
        ]),
      );
    };

    const releaseOnUnload = (event: PageTransitionEvent) => {
      if (!event.persisted) {
        release();
      }
    };

    window.addEventListener("pagehide", releaseOnUnload);

    return () => {
      window.removeEventListener("pagehide", releaseOnUnload);

      if (
        !`${window.location.pathname}/`.includes(
          `/collections/${collection}/${documentId}/`,
        )
      ) {
        release();
      }
    };
  }, [apiRoute, collection, documentId, holder]);
}
