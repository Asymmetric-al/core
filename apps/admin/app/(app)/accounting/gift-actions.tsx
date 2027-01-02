"use client";

import { NAMED_ACTS } from "@asym/api/admin/accounting/named-facts";
import { Button } from "@asym/ui/components/shadcn/button";
import { useId } from "react";

import { WaitsForCheck } from "./book-check";
import { ACT_WORDS } from "./named-entries-words";
import { ReadingFailed } from "./reading-failed";
import { useBookHold } from "./use-book-check";
import { useGiftParts } from "./use-named-entries";

import type { NamedWriting } from "./named-writer";
import type { EntryDetail } from "@asym/api/admin/accounting/entries-answer";

const holdsGifts = ({ origin, source, named, correction }: EntryDetail) =>
  origin === "opening" ||
  source?.event === "gift_posted" ||
  (named?.act === "gift_from_history" && correction === null);

export function GiftActions({
  legalEntityId,
  entry,
  onWrite,
}: {
  legalEntityId: string;
  entry: EntryDetail;
  onWrite: (writing: NamedWriting) => void;
}) {
  const waitsId = useId();
  const held = useBookHold() !== null;
  const { entryId } = entry;

  const { parts, failed, retry } = useGiftParts(
    { legalEntityId },
    entryId,
    holdsGifts(entry),
  );

  if (failed) {
    return (
      <ReadingFailed
        quiet
        title="What still waits for this gift couldn’t load."
        onRetry={retry}
      />
    );
  }

  const waiting = NAMED_ACTS.flatMap((act) => {
    const own = parts.filter((part) => part.act === act);
    const [first] = own;

    return first ? [{ act: first.act, entryId, parts: own }] : [];
  });

  return waiting.length > 0 ? (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {waiting.map((writing) => (
          <Button
            key={writing.act}
            variant="outline"
            size="sm"
            disabled={held}
            focusableWhenDisabled
            aria-describedby={held ? waitsId : undefined}
            onClick={() => onWrite(writing)}
          >
            {ACT_WORDS[writing.act].title}
          </Button>
        ))}
      </div>
      <WaitsForCheck id={waitsId} />
    </div>
  ) : null;
}
