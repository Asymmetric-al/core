"use client";

import {
  readLoadFailure,
  useListLoadOptions,
} from "@asym/database/load-failure";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@asym/ui/components/shadcn/tooltip";
import { focusOn, pageHeading, useFocusHandoff } from "@asym/ui/hooks";
import { toast, useConfig } from "@payloadcms/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pin } from "lucide-react";
import { useRef } from "react";

import { runDetached } from "../../../../../../lib/detached";
import {
  DASHBOARD_DOCUMENTS_QUERY_KEY,
  PINNED_DOCUMENTS_QUERY_KEY,
  pinnedDocumentKey,
  pinnedDocumentsURL,
  readPinnedDocuments,
  updatePinnedDocument,
} from "../../../preferences/pinned-documents";

/**
 * Pins the open document to the user's Studio home. Writes Payload's own
 * `pinned-documents` preference (the record its stock dashboard widget
 * reads), so pins stay one list wherever they are made or removed.
 */
export function DocumentPinToggle({
  collectionSlug,
  documentId,
}: {
  collectionSlug: string;
  /** Payload's id as stored (a number for serial ids), not a URL string. */
  documentId: string | number;
}) {
  const queryClient = useQueryClient();
  const pinButton = useRef<HTMLButtonElement>(null);

  const pinsNotice = useFocusHandoff(
    (from) => focusOn(pinButton.current) || focusOn(pageHeading(from)),
  );

  const {
    config: { routes, serverURL },
  } = useConfig();

  const url = pinnedDocumentsURL({ apiRoute: routes.api, serverURL });

  const pins = useQuery({
    ...useListLoadOptions(PINNED_DOCUMENTS_QUERY_KEY),
    queryKey: [...PINNED_DOCUMENTS_QUERY_KEY, url],
    queryFn: () => readPinnedDocuments(url),
  });

  const document = { id: documentId, collectionSlug };
  const key = pinnedDocumentKey(document);

  const { blocking, retained } = readLoadFailure(pins.error, {
    hasRows: pins.data !== undefined,
  });

  const pinned =
    pins.data?.some((pin) => pinnedDocumentKey(pin) === key) ?? false;

  const toggle = useMutation({
    mutationFn: (shouldPin: boolean) =>
      updatePinnedDocument({ document, shouldPin, url }),
    onError: () => {
      toast.error("Pins couldn't be updated. Try again.");
    },
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: PINNED_DOCUMENTS_QUERY_KEY }),
        queryClient.invalidateQueries({
          queryKey: DASHBOARD_DOCUMENTS_QUERY_KEY,
        }),
      ]),
  });

  let hint = pinned ? "Pinned to your Studio home" : "Pin to your Studio home";

  if (blocking) {
    hint = "Pins are unavailable right now";
  }

  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              ref={pinButton}
              type="button"
              variant={pinned ? "secondary" : "outline"}
              size="sm"
              aria-label="Pin to Studio home"
              aria-pressed={pinned}
              disabled={pins.isPending || blocking !== null || toggle.isPending}
              focusableWhenDisabled={toggle.isPending}
              onClick={() => toggle.mutate(!pinned)}
            >
              <Pin aria-hidden="true" />
              {/* A toggle keeps one name; pressed state shows as the filled
                variant and `aria-pressed`. Phones show the icon only. */}
              <span className="hidden md:inline">Pin</span>
            </Button>
          }
        />
        <TooltipContent>{hint}</TooltipContent>
      </Tooltip>
      {retained ? (
        <span
          ref={pinsNotice}
          role="status"
          className="inline-flex items-center gap-1 text-sm text-muted-foreground"
        >
          Pins may be out of date.
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pins.isFetching}
            focusableWhenDisabled
            onClick={() => {
              if (!pins.isFetching) {
                runDetached(pins.refetch({ cancelRefetch: false }));
              }
            }}
          >
            Retry pins
          </Button>
        </span>
      ) : null}
    </>
  );
}
