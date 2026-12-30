"use client";

import { CHECK_IN_MAX_CHARACTERS } from "@asym/api/check-in/answer";
import { useLocaleFormat } from "@asym/lib/hooks";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { ScrollArea } from "@asym/ui/components/shadcn/scroll-area";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { focusIsLost } from "@asym/ui/hooks";
import { Check, LoaderCircle, TriangleAlert } from "lucide-react";
import { useEffect, useId, useRef } from "react";

import { useCheckInWriting } from "./use-check-in-writing";

import type { CheckInStatus } from "./use-check-in-writing";
import type { CheckInDraft, OfferedCheckIn } from "@asym/api/check-in/answer";

function useWhen() {
  const { formatDate, formatDateTime } = useLocaleFormat();

  return {
    moment: (value: string) =>
      formatDateTime(value, { dateStyle: "medium", timeStyle: "short" }),
    day: (value: string) => formatDate(value, { dateStyle: "long" }),
  };
}

function SaveStatus({ id, status }: { id: string; status: CheckInStatus }) {
  const when = useWhen();

  if (status.kind === "not_saved" || status.kind === "unconfirmed") {
    return (
      <p id={id} className="flex items-start gap-2 text-sm">
        <TriangleAlert
          aria-hidden="true"
          className="mt-0.5 size-4 shrink-0 text-destructive"
        />
        <span>
          {status.kind === "not_saved" ? (
            <strong className="font-medium">Not saved. </strong>
          ) : null}
          {status.reason}
        </span>
      </p>
    );
  }

  if (status.kind === "saved") {
    return (
      <p
        id={id}
        className="flex items-start gap-2 text-sm text-muted-foreground"
      >
        <Check aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <span>
          <strong className="font-medium text-foreground">Draft saved</strong>{" "}
          {when.moment(status.draft.savedAt)}. If you don’t change it again,
          it’s deleted on {when.day(status.draft.keptUntil)}.
        </span>
      </p>
    );
  }

  return (
    <p id={id} className="flex items-start gap-2 text-sm text-muted-foreground">
      {status.kind === "saving" ? (
        <>
          <LoaderCircle
            aria-hidden="true"
            className="mt-0.5 size-4 shrink-0 motion-safe:animate-spin"
          />
          Saving…
        </>
      ) : (
        "Nothing is saved."
      )}
    </p>
  );
}

function OtherText({ other }: { other: CheckInDraft | null }) {
  const when = useWhen();
  const heading = useId();

  if (!other) {
    return null;
  }

  return (
    <section aria-labelledby={heading} className="flex flex-col gap-2">
      <h2 id={heading} className="text-sm font-medium">
        The other text, saved {when.moment(other.savedAt)}
      </h2>
      <div className="rounded-md border bg-muted/40">
        <ScrollArea
          viewportProps={{
            className: "max-h-80",
            "aria-labelledby": heading,
            role: "group",
          }}
        >
          <p className="px-3 py-2 text-base wrap-anywhere whitespace-pre-wrap md:text-sm">
            {other.text}
          </p>
        </ScrollArea>
      </div>
    </section>
  );
}

function conflictChoice(saved: OfferedCheckIn | null, text: string) {
  const other = saved?.draft;

  if ((!saved || saved.readOnly) && text !== "") {
    return {
      title: "Check-ins aren’t available",
      description:
        "Your text is still below. You can copy it before discarding it.",
      mine: null,
      theirs: "Discard my text",
    };
  }

  if (!other && text === "") {
    return {
      title: "There’s no saved check-in",
      description: "There’s nothing left to delete.",
      mine: null,
      theirs: "Dismiss",
    };
  }

  if (!other) {
    return {
      title: "There’s no saved check-in",
      description:
        "A check-in may have been started or deleted elsewhere. Your text is still below, but it isn’t saved.",
      mine: "Save my text",
      theirs: "Discard my text",
    };
  }

  if (text === "") {
    return {
      title: "There’s a saved check-in",
      description:
        "It may be from an earlier save or another device. Review the text below before deciding whether to delete it.",
      mine: "Delete saved check-in",
      theirs: "Keep saved check-in",
    };
  }

  return {
    title: "Changed somewhere else",
    description:
      "Another tab or device saved a check-in. Your text is still below. Saving yours replaces the saved check-in.",
    mine: "Save my text",
    theirs: "Use the other text",
  };
}

export function CheckInEditor({
  saved,
  readFailed,
}: {
  saved: OfferedCheckIn | null;
  readFailed: boolean;
}) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const status = useStatusAnnouncer();
  const limit = useStatusAnnouncer();
  const writing = useCheckInWriting(saved, readFailed, { status, limit });
  const { conflict } = writing;
  const choice = conflict ? conflictChoice(saved, writing.text) : null;

  const canTryAgain =
    "canTryAgain" in writing.status && writing.status.canTryAgain;

  const retryChange =
    writing.text === "" ? "Try deleting again" : "Try saving again";

  const retryLabel = readFailed ? retryChange : "Try again";
  const maximum = CHECK_IN_MAX_CHARACTERS.toLocaleString("en-US");

  const closedHelp = saved?.draft
    ? "Writing is closed. You can copy your text or delete your saved check-in."
    : "Writing is closed. You can copy your text before discarding it.";

  const offersAction =
    choice !== null || canTryAgain || writing.canDiscard || writing.canDelete;

  const offeredAction = useRef(offersAction);

  useEffect(() => {
    const actionLeft = offeredAction.current && !offersAction;
    offeredAction.current = offersAction;

    if (actionLeft && focusIsLost()) {
      field.current?.focus();
    }
  }, [offersAction]);

  return (
    <div className="flex flex-col gap-6">
      {choice ? (
        <div className="flex flex-col gap-4">
          <Alert variant="warning">
            <TriangleAlert aria-hidden="true" />
            <AlertTitle>{choice.title}</AlertTitle>
            <AlertDescription>
              <p>{choice.description}</p>
            </AlertDescription>
          </Alert>
          <OtherText other={saved?.draft ?? null} />
          <div className="flex flex-col gap-2 sm:flex-row">
            {choice.mine ? (
              <Button
                type="button"
                disabled={!writing.storable || !writing.canWrite}
                onClick={writing.keepMine}
              >
                {choice.mine}
              </Button>
            ) : null}
            <Button type="button" variant="outline" onClick={writing.takeOther}>
              {choice.theirs}
            </Button>
          </div>
        </div>
      ) : null}
      <Field data-invalid={writing.storable ? undefined : true}>
        <FieldLabel htmlFor={id}>Your check-in</FieldLabel>
        <FieldDescription id={`${id}-help`}>
          {writing.closed
            ? closedHelp
            : `Write up to ${maximum} characters. It saves as you write. To delete it, clear the text.`}
        </FieldDescription>
        <div className="flex max-h-80 min-h-64 flex-col sm:max-h-112">
          <Textarea
            ref={field}
            id={id}
            value={writing.text}
            readOnly={!writing.canWrite || writing.closed}
            autoComplete="off"
            aria-describedby={
              writing.storable && writing.status.kind !== "unconfirmed"
                ? `${id}-help`
                : `${id}-status ${id}-help`
            }
            aria-invalid={writing.storable ? undefined : true}
            className="grow"
            onChange={(event) => writing.write(event.target.value)}
            onCompositionStart={writing.startComposing}
            onCompositionEnd={writing.endComposing}
            onBlur={writing.leaveField}
          />
        </div>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
          <SaveStatus id={`${id}-status`} status={writing.status} />
          {writing.nearLimit ? (
            <p className="shrink-0 text-sm text-muted-foreground tabular-nums">
              {writing.length.toLocaleString("en-US")} of {maximum} characters
            </p>
          ) : null}
        </div>
        {writing.canDelete ? (
          <Button
            type="button"
            variant="outline"
            className="self-start"
            disabled={!writing.canWrite}
            onClick={() => writing.write("")}
          >
            Delete saved check-in
          </Button>
        ) : null}
        {writing.canDiscard ? (
          <Button
            type="button"
            variant="outline"
            className="self-start"
            onClick={writing.discard}
          >
            Discard my text
          </Button>
        ) : null}
        {canTryAgain ? (
          <Button
            type="button"
            variant="outline"
            className="self-start"
            disabled={writing.isSaving || !writing.canWrite}
            focusableWhenDisabled
            onClick={writing.tryAgain}
          >
            {writing.isSaving ? "Trying again…" : retryLabel}
          </Button>
        ) : null}
      </Field>
    </div>
  );
}
