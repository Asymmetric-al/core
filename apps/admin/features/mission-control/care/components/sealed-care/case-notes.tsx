"use client";

import { sealedCareEntrySchema } from "@asym/database/sealed-care";
import type { SealedCareEntry } from "@asym/database/sealed-care";
import { useLocaleFormat } from "@asym/lib/hooks/use-locale-format";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { useId, useRef } from "react";
import type { Dispatch, SetStateAction } from "react";
import { toast } from "sonner";

import type { useAddSealedCareEntry } from "../../hooks/use-care";
import { CaseCard } from "./case-card";
import { sealedCareFailure } from "./run-change";
import { problemIn } from "./sealed-care-words";

const NOT_SAVED =
  "The note may not be saved. Your text is kept; try again with the same words, and it is saved only once.";

export type NoteDraft = {
  content: string;
  corrects: number | null;
  problem: string | null;
};

export const EMPTY_DRAFT: NoteDraft = {
  content: "",
  corrects: null,
  problem: null,
};

export function CaseNotes({
  add,
  entries,
  canWrite,
  draft,
  onDraft,
  more,
}: {
  add: ReturnType<typeof useAddSealedCareEntry>;
  draft: NoteDraft;
  onDraft: Dispatch<SetStateAction<NoteDraft>>;
  entries: readonly SealedCareEntry[];
  canWrite: boolean;
  more: { has: boolean; loading: boolean; failed: boolean; load: () => void };
}) {
  const id = useId();
  const { formatDateTime } = useLocaleFormat();
  const field = useRef<HTMLTextAreaElement>(null);
  const saving = useRef(false);
  const { content, corrects, problem } = draft;

  const setProblem = (found: string | null) =>
    onDraft((written) => ({ ...written, problem: found }));

  const setCorrects = (entryNo: number | null) =>
    onDraft((written) => ({ ...written, corrects: entryNo }));

  const correctionsOf = (entryNo: number) =>
    entries
      .filter((entry) => entry.corrects_no === entryNo)
      .map((entry) => entry.entry_no)
      .sort((first, second) => first - second);

  const save = async () => {
    if (saving.current) {
      return;
    }

    const found = problemIn(sealedCareEntrySchema.pick({ content: true }), {
      content,
    });

    setProblem(found);

    if (found !== null) {
      field.current?.focus();

      return;
    }

    saving.current = true;

    try {
      await add.mutateAsync({ content, correctsNo: corrects });
      onDraft(EMPTY_DRAFT);
      toast.success("Note saved");
    } catch (error) {
      setProblem(
        error instanceof Error
          ? sealedCareFailure(error, NOT_SAVED)
          : NOT_SAVED,
      );
    } finally {
      saving.current = false;
    }
  };

  return (
    <CaseCard
      title="Notes"
      description="A saved note can’t be changed or deleted. To put something right, write a correction."
    >
      <div className="flex flex-col gap-6">
        {canWrite ? (
          <form
            noValidate
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              save().catch(globalThis.reportError);
            }}
          >
            <Field data-invalid={problem !== null}>
              <FieldLabel htmlFor={id}>
                {corrects === null
                  ? "New note"
                  : `Correction of note ${corrects}`}
              </FieldLabel>
              <Textarea
                id={id}
                ref={field}
                rows={4}
                value={content}
                disabled={add.isPending}
                aria-invalid={problem !== null}
                aria-describedby={`${id}-hint ${id}-problem`}
                onChange={(event) => {
                  onDraft({
                    content: event.target.value,
                    corrects,
                    problem: null,
                  });
                }}
              />
              <FieldDescription id={`${id}-hint`}>
                Everybody on this case can read it.
              </FieldDescription>
              <FieldError id={`${id}-problem`}>{problem}</FieldError>
            </Field>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" size="sm" disabled={add.isPending}>
                {add.isPending ? "Saving…" : "Save note"}
              </Button>
              {corrects === null ? null : (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={add.isPending}
                  onClick={() => setCorrects(null)}
                >
                  Write a new note instead
                </Button>
              )}
            </div>
          </form>
        ) : null}
        {entries.length === 0 ? (
          <p className="text-sm text-muted-foreground">No notes yet.</p>
        ) : (
          <ol className="flex flex-col gap-4">
            {entries.map((entry) => {
              const corrections = correctionsOf(entry.entry_no);

              return (
                <li
                  key={entry.id}
                  className="flex flex-col gap-1 border-t pt-4 text-sm first:border-t-0 first:pt-0"
                >
                  <p className="text-muted-foreground wrap-anywhere">
                    Note {entry.entry_no} · {entry.author_name} ·{" "}
                    {formatDateTime(entry.created_at, {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </p>
                  {entry.corrects_no === null ? null : (
                    <p className="font-medium">
                      Corrects note {entry.corrects_no}
                    </p>
                  )}
                  {corrections.length === 0 ? null : (
                    <p className="font-medium">
                      {`Corrected by ${corrections.length === 1 ? "note" : "notes"} ${corrections.join(", ")}`}
                    </p>
                  )}
                  <p className="whitespace-pre-line wrap-anywhere">
                    {entry.content}
                  </p>
                  {canWrite ? (
                    <div>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="-ms-3"
                        disabled={add.isPending}
                        onClick={() => {
                          setCorrects(entry.entry_no);
                          field.current?.focus();
                        }}
                      >
                        Correct{" "}
                        <span className="sr-only">note {entry.entry_no}</span>
                      </Button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ol>
        )}
        {more.failed ? (
          <p role="alert" className="text-sm">
            Couldn’t load older notes. Try again.
          </p>
        ) : null}
        {more.has ? (
          <div>
            <Button
              variant="outline"
              size="sm"
              disabled={more.loading}
              focusableWhenDisabled
              onClick={more.load}
            >
              {more.loading ? "Loading…" : "Load older notes"}
            </Button>
          </div>
        ) : null}
      </div>
    </CaseCard>
  );
}
