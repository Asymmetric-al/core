"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@asym/ui/components/shadcn/empty";
import {
  useDocumentDrawerContext,
  useDocumentInfo,
  useDocumentTitle,
  useModal,
} from "@payloadcms/ui";
import { Layers2 } from "lucide-react";
import { createContext, use, useId, useMemo } from "react";

import { isJsonBodyRecord } from "../../../../../../lib/value-guards";

import { documentIdFromData } from "./editor-state";
import { isCreateForm } from "../../../shell/web-studio-document-create";
import { getWebStudioCollectionConfig } from "../../config";

import type { WebStudioCollectionSlug } from "../../config";
import type { ReactNode } from "react";

type Held = "editing" | "opening" | "unsaved";

const NOTHING_OPEN: ReadonlyMap<string, Held> = new Map();

const OpenDocuments = createContext(NOTHING_OPEN);

const openAs = (collection: WebStudioCollectionSlug, id: string | null) =>
  `${collection}/${id?.toLowerCase() ?? "new"}`;

const focusWhenShown = (button: HTMLButtonElement | null) => {
  button?.focus();
};

function AlreadyOpenNotice({
  held,
  studioCollection,
}: {
  held: Held;
  studioCollection: WebStudioCollectionSlug;
}) {
  const { title } = useDocumentTitle();
  const { drawerSlug } = useDocumentDrawerContext();
  const { closeModal } = useModal();
  const reasonId = useId();

  const { titlePlural, titleSingular } =
    getWebStudioCollectionConfig(studioCollection);

  const name = titleSingular.toLowerCase();

  const notice = {
    editing: {
      heading: `“${title}” is already open`,
      reason:
        "You’re editing it behind this window. Close this window to go on.",
    },
    opening: {
      heading: `The new ${name} hasn’t opened yet`,
      reason: `It was created. Close this window and wait for it to open. If it doesn’t, copy anything you added since, then open it from ${titlePlural}. Don’t save it here again.`,
    },
    unsaved: {
      heading: `Save the new ${name} first`,
      reason:
        "It’s open behind this window. Close this window and save it. Then you can add another.",
    },
  }[held];

  return (
    <Empty className="py-16">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <Layers2 aria-hidden="true" />
        </EmptyMedia>
        <EmptyTitle>
          <h2 className="wrap-anywhere">{notice.heading}</h2>
        </EmptyTitle>
        <EmptyDescription id={reasonId}>{notice.reason}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button
          ref={focusWhenShown}
          type="button"
          aria-describedby={reasonId}
          onClick={() => closeModal(drawerSlug)}
        >
          Close window
        </Button>
      </EmptyContent>
    </Empty>
  );
}

export function DocumentOpenOnce({
  children,
  studioCollection,
}: {
  children: ReactNode;
  studioCollection: WebStudioCollectionSlug;
}) {
  const { data, id } = useDocumentInfo();
  const open = use(OpenDocuments);

  const savedId = documentIdFromData(isJsonBodyRecord(data) ? data : null);
  const openedId = isCreateForm(id) ? null : String(id);
  const held = open.get(openAs(studioCollection, savedId ?? openedId));

  const openHere = useMemo(() => {
    const here = new Map(open);

    for (const known of [savedId, openedId]) {
      if (known !== null) {
        here.set(openAs(studioCollection, known), "editing");
      }
    }

    if (openedId === null) {
      here.set(
        openAs(studioCollection, null),
        savedId === null ? "unsaved" : "opening",
      );
    }

    return here;
  }, [open, openedId, savedId, studioCollection]);

  if (held) {
    return (
      <AlreadyOpenNotice held={held} studioCollection={studioCollection} />
    );
  }

  return <OpenDocuments value={openHere}>{children}</OpenDocuments>;
}
