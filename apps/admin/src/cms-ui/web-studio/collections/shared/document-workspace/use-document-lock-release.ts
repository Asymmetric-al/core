import { WEB_STUDIO_API_PATH } from "@asym/auth/web-studio";
import { useAuth } from "@payloadcms/ui";
import { useCallback, useEffect } from "react";

import { runDetached } from "../../../../../../lib/detached";
import {
  giveTurnBack,
  keepTurnHere,
  loadedSaveKey,
  namesTheTab,
  readTurnsHere,
} from "../../../shell/web-studio-loaded-save";
import { runWithin } from "../../../shell/web-studio-save-request";

import type { WebStudioCollectionConfig } from "../../config";

type Holder = string | number;

const ANSWER_LIMIT_MS = 5000;

async function sendRelease(key: string, holder: Holder): Promise<void> {
  const [collection = "", documentId = ""] = key.split("/");

  const ownLock = new URLSearchParams({
    "where[document.relationTo][equals]": collection,
    "where[document.value][equals]": documentId,
    "where[user.value][equals]": String(holder),
  });

  const response = await fetch(
    `${WEB_STUDIO_API_PATH}/payload-locked-documents?${ownLock}`,
    { credentials: "include", keepalive: true, method: "DELETE" },
  ).catch(() => null);

  if (!response?.ok && namesTheTab(key)) {
    keepTurnHere(key);
  }
}

async function release(key: string, holder: Holder): Promise<void> {
  if (giveTurnBack(key)) {
    await runWithin(undefined, ANSWER_LIMIT_MS, () => sendRelease(key, holder));
  }
}

export function releaseOwnLocks(holder: Holder): void {
  for (const key of readTurnsHere()) {
    runDetached(release(key, holder));
  }
}

export function useDocumentLockRelease({
  collection,
  documentId,
  isEdited = false,
}: {
  collection: WebStudioCollectionConfig["slug"];
  documentId: string | null;
  isEdited?: boolean;
}): () => Promise<void> {
  const holder = useAuth().user?.id ?? null;
  const key = documentId && loadedSaveKey(collection, documentId);

  const giveBack = useCallback(async () => {
    if (key && holder !== null) {
      await release(key, holder);
    }
  }, [holder, key]);

  useEffect(() => {
    if (key && isEdited) {
      keepTurnHere(key);
    }
  });

  useEffect(() => {
    const giveBackOnUnload = (event: PageTransitionEvent) => {
      if (!event.persisted) {
        runDetached(giveBack());
      }
    };

    window.addEventListener("pagehide", giveBackOnUnload);

    return () => {
      const address = `${window.location.pathname.toLowerCase()}/`;
      window.removeEventListener("pagehide", giveBackOnUnload);

      if (!address.includes(`/collections/${key}/`)) {
        runDetached(giveBack());
      }
    };
  }, [giveBack, key]);

  return giveBack;
}
