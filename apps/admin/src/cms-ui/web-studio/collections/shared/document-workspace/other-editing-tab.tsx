import { WEB_STUDIO_API_PATH } from "@asym/auth/web-studio";
import { readJsonBody } from "@asym/lib/http/fetch-result";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  useAuth,
  useDocumentInfo,
  useModal,
  useRouteCache,
  useForm,
} from "@payloadcms/ui";
import { extractID } from "payload/shared";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";

import { runDetached } from "../../../../../../lib/detached";
import { reloadWebStudioDocument } from "../../../../../cms/web-studio-document-load";

import { documentLock } from "../../../shell/web-studio-document-fetch";
import {
  holdLockedDraft,
  loadedSaveKey,
  refuseTakeover,
} from "../../../shell/web-studio-loaded-save";
import { isSaveCheckedCollection } from "../../../../../cms/stale-document";

import type { User } from "payload";
import type { MouseEvent } from "react";

const path = `${WEB_STUDIO_API_PATH}/payload-locked-documents`;

const locks = z.object({ docs: z.array(documentLock) });
const transferAnswer = z.object({ doc: documentLock });

type Lock = z.infer<typeof documentLock>;

async function readLock(collection: string, id: string, signal?: AbortSignal) {
  const params = new URLSearchParams({
    depth: "0",
    "where[document.relationTo][equals]": collection,
    "where[document.value][equals]": id,
  });

  const response = await fetch(`${path}?${params}`, {
    cache: "no-store",
    signal,
  });

  if (!response.ok) {
    return null;
  }

  const docs = locks.safeParse((await readJsonBody(response)).body).data?.docs;
  const lock = docs?.length === 1 ? docs[0] : null;

  return lock?.document.relationTo === collection && lock.document.value === id
    ? lock
    : null;
}

async function takeLock(lock: Lock, userId: number | string | undefined) {
  const response = await fetch(`${path}/${lock.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });

  if (!response.ok) {
    return false;
  }

  const answer = transferAnswer.safeParse((await readJsonBody(response)).body)
    .data?.doc;

  const { relationTo, value } = lock.document;

  return (
    answer?.id === lock.id &&
    answer.document.relationTo === relationTo &&
    answer.document.value === value &&
    !answer.anotherTab &&
    (!answer.user || answer.user.value === userId) &&
    (relationTo === "media" ||
      relationTo === "forms" ||
      (lock.editorGeneration !== undefined &&
        answer.editorGeneration !== undefined &&
        answer.editorGeneration > lock.editorGeneration))
  );
}

function finishLockDialog(
  ref: ReturnType<typeof useDocumentInfo>["documentLockState"],
  editor: User | null,
) {
  if (editor) {
    ref.current = { hasShownLockedModal: true, isLocked: true, user: editor };
  } else if (ref.current) {
    ref.current = { ...ref.current, hasShownLockedModal: true };
  }
}

export function useDocumentTakeover() {
  const { user } = useAuth();

  const {
    collectionSlug,
    id,
    currentEditor,
    documentLockState,
    setCurrentEditor,
    setDocumentIsLocked,
  } = useDocumentInfo();

  const { clearRouteCache } = useRouteCache();
  const { closeModal } = useModal();
  const busy = useRef(false);
  const [taken, setTaken] = useState(0);

  const capture = (event: MouseEvent) => {
    const button =
      event.target instanceof Element
        ? event.target.closest(
            "button#document-locked-confirm, button#take-over",
          )
        : null;

    if (
      !button ||
      !user ||
      id === undefined ||
      id === null ||
      !isSaveCheckedCollection(collectionSlug)
    ) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    if (busy.current) {
      return;
    }

    const key = loadedSaveKey(collectionSlug, String(id));
    busy.current = true;

    const transfer = async () => {
      const lock = await readLock(collectionSlug, String(id));
      const holder = extractID(currentEditor);

      return Boolean(
        lock &&
        (!lock.user || lock.user.value === holder) &&
        (await takeLock(lock, user?.id)),
      );
    };

    const finish = async () => {
      const confirmed = await transfer().catch(() => false);
      busy.current = false;

      finishLockDialog(documentLockState, confirmed ? user : null);
      closeModal("document-locked");

      if (!confirmed) {
        refuseTakeover(key);

        return;
      }

      setCurrentEditor?.(user);
      setDocumentIsLocked?.(true);
      setTaken((count) => count + 1);
      clearRouteCache();
    };

    runDetached(finish());
  };

  return { capture, taken };
}

export type OtherTabAction = "takeover" | "reload" | null;

export function OtherEditingTab({
  collection,
  displaced,
  openedAt,
  failed,
  setReadOnly,
  id,
}: {
  collection: string;
  displaced: boolean;
  openedAt: string | null;
  failed?: boolean;
  setReadOnly: (value: OtherTabAction) => void;
  id: string;
}) {
  const { formRef, setDisabled } = useForm();
  const { user } = useAuth();
  const announce = useStatusAnnouncer();

  const [state, setState] = useState<"open" | "saving" | "failed" | "taken">(
    "open",
  );

  const query = useQuery({
    queryKey: [
      "web-studio",
      "editing-tab",
      collection,
      id,
      openedAt,
      displaced,
    ],
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    enabled: !failed,
    queryFn: ({ signal }) => readLock(collection, id, signal),
  });

  const row = query.data;

  useEffect(() => {
    if (
      displaced &&
      row?.user &&
      row.user.value !== user?.id &&
      (collection === "pages" || collection === "navigation")
    ) {
      holdLockedDraft(
        { code: "locked", collection, id, editor: null },
        null,
        null,
      );
    }
  }, [collection, displaced, id, row, user?.id]);

  const ownTab = row?.anotherTab && (!row.user || row.user.value === user?.id);
  const lock = ownTab && (state !== "taken" || displaced) ? row : null;
  const blocked = Boolean(lock) || Boolean(failed) || displaced;
  const canTakeOver = lock && !failed && state !== "failed";

  useEffect(() => {
    if (blocked) {
      setDisabled(true);
      setReadOnly(canTakeOver ? "takeover" : "reload");

      return () => {
        setReadOnly(null);
        setDisabled(false);
      };
    }

    return () => undefined;
  }, [blocked, canTakeOver, setDisabled, setReadOnly]);

  useEffect(() => {
    if (state !== "taken" || blocked) {
      return () => undefined;
    }

    announce("You can edit this draft now.");

    const frame = requestAnimationFrame(() => {
      const first = formRef.current?.querySelector<HTMLElement>(
        'input[name="title"]:enabled, input[name="label"]:enabled, [contenteditable="true"]',
      );

      const heading = document.querySelector<HTMLElement>("h1");
      (first ?? heading)?.focus();
    });

    return () => cancelAnimationFrame(frame);
  }, [announce, blocked, formRef, state]);

  if (!blocked || (displaced && !lock && !failed)) {
    return null;
  }

  async function transfer() {
    setState("saving");

    try {
      const confirmed = lock && (await takeLock(lock, user?.id));
      setState(confirmed ? "taken" : "failed");
    } catch {
      setState("failed");
    }
  }

  return (
    <Alert variant="warning" role={displaced ? "group" : "alert"}>
      <AlertDescription>
        {failed || state === "failed" ? (
          <>
            We couldn’t confirm the change. Reload before taking over.{" "}
            <Button type="button" onClick={() => reloadWebStudioDocument()}>
              Reload
            </Button>
          </>
        ) : (
          <>
            You’re editing in another tab. Taking over will stop saves there.{" "}
            <Button
              type="button"
              focusableWhenDisabled
              aria-busy={state === "saving"}
              disabled={state === "saving"}
              onClick={() => runDetached(transfer())}
            >
              Take over editing
            </Button>
          </>
        )}
      </AlertDescription>
    </Alert>
  );
}
