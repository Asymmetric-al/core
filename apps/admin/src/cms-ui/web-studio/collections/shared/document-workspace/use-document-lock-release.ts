import { formatAdminURL } from "payload/shared";
import { useEffect, useState } from "react";

import { runDetached } from "../../../../../../lib/detached";

import type { WebStudioCollectionConfig } from "../../config";

function useHolderUntilLeft(
  documentId: string | null,
  holder: string | number | null,
) {
  const [known, setKnown] = useState({ documentId, holder });

  if (
    known.documentId !== documentId ||
    (holder !== null && holder !== known.holder)
  ) {
    setKnown({ documentId, holder });
  }

  return known.holder;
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
  const releaseFor = useHolderUntilLeft(documentId, holder);

  useEffect(() => {
    if (!documentId || releaseFor === null) {
      return () => undefined;
    }

    const release = () => {
      const ownLock = new URLSearchParams({
        "where[document.relationTo][equals]": collection,
        "where[document.value][equals]": documentId,
        "where[user.value][equals]": String(releaseFor),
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
  }, [apiRoute, collection, documentId, releaseFor]);
}
