"use client";

import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@asym/ui/components/shadcn/card";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { cn } from "@asym/ui/lib/utils";
import { useDocumentInfo } from "@payloadcms/ui";
import { Folder } from "lucide-react";
import { useRef, useState } from "react";

import { runDetached } from "../../../../../lib/detached";
import { isJsonBodyRecord, isString } from "../../../../../lib/value-guards";
import type { JsonBodyValue } from "../../../../../lib/value-guards";
import { FolderPath } from "./FolderPath";
import { FolderPickerDialog } from "./FolderPickerDialog";
import { useLibraryFolders, useMarkFoldersOld } from "./use-library-folders";
import type { LibraryFolders } from "./use-library-folders";

const idIn = (value: JsonBodyValue | undefined) => {
  const id = isJsonBodyRecord(value) ? value.id : value;

  return isString(id) && id !== "" ? id : null;
};

function CurrentFolder({
  library,
  pageId,
}: {
  library: LibraryFolders;
  pageId: string;
}) {
  const place = library.placeOf(pageId);

  if (library.failure) {
    return (
      <Alert variant="destructive" role="alert">
        <AlertDescription>
          <div className="flex flex-col gap-2">
            <span>{library.failure.error}</span>
            {library.failure.retryable ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => runDetached(library.refresh())}
              >
                Retry
              </Button>
            ) : null}
          </div>
        </AlertDescription>
      </Alert>
    );
  }

  if (library.isLoading) {
    return (
      <div role="group" aria-busy="true" aria-label="Loading folder">
        <Skeleton className="h-5 w-32" />
      </div>
    );
  }

  return (
    <p className="flex min-w-0 items-center gap-1.5 text-sm text-foreground">
      <Folder
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground"
      />
      <span className="min-w-0 wrap-anywhere">
        {place ? <FolderPath names={place.pathSegments} /> : null}
        {place === null ? "Unfiled" : null}
        {place === undefined ? "—" : null}
      </span>
    </p>
  );
}

export function PageFolderCard({
  isBelowText = false,
}: {
  isBelowText?: boolean;
}) {
  const { id, data, hasSavePermission, isTrashed } = useDocumentInfo();
  const page = isJsonBodyRecord(data) ? data : null;
  const pageId = isString(id) ? id : "";
  const isOrdinary = page?.family === "standard" || page?.family === "article";
  const isShown = pageId !== "" && isOrdinary && !isTrashed;

  const library = useLibraryFolders({
    requestedSiteId: idIn(page?.site),
    view: null,
    pageIds: [pageId],
    enabled: isShown,
  });

  const markFoldersOld = useMarkFoldersOld();
  const [isChoosing, setIsChoosing] = useState(false);
  const [resultText, setResultText] = useState("");
  const button = useRef<HTMLButtonElement>(null);

  if (!isShown) {
    return null;
  }

  const canMove =
    hasSavePermission === true && library.placeOf(pageId) !== undefined;

  const content = (
    <>
      <CardHeader>
        <CardTitle>
          <h2>Folder</h2>
        </CardTitle>
        <CardDescription>Staff organization only</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-3">
        <CurrentFolder library={library} pageId={pageId} />
        {canMove ? (
          <Button
            ref={button}
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setIsChoosing(true)}
          >
            Move to folder
          </Button>
        ) : null}
        <p
          role="status"
          className="text-xs text-muted-foreground has-[>:empty]:sr-only"
        >
          <span aria-live="polite" aria-atomic="true">
            {resultText}
          </span>
        </p>
      </CardContent>
    </>
  );

  return (
    <section
      aria-label="Folder"
      data-page-folder=""
      className={cn(
        "relative",
        isBelowText && "xl:in-data-[inspector=open]:hidden",
      )}
    >
      {isBelowText ? (
        <div className="flex flex-col gap-4 border-t bg-card py-4 text-card-foreground">
          {content}
        </div>
      ) : (
        <Card>{content}</Card>
      )}
      {isChoosing && library.siteId !== null ? (
        <FolderPickerDialog
          siteId={library.siteId}
          library={library}
          pages={[pageId]}
          returnFocus={() => button.current}
          onClose={() => setIsChoosing(false)}
          onMoved={({ folder }) => {
            setResultText(
              folder ? `Moved to “${folder.name}”.` : "Moved to Unfiled.",
            );
            runDetached(markFoldersOld());
          }}
        />
      ) : null}
    </section>
  );
}
