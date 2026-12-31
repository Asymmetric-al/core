import { COLUMN_WORDS } from "@asym/api/admin/imports-migration/import-words";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { RadioGroup } from "@asym/ui/components/shadcn/radio-group";
import { useId } from "react";

import type { ImportSource } from "./import-api";
import { Choice } from "./parts";
import type { Prepared } from "./step-props";

export type Sources = NonNullable<Prepared["sources"]>;

export interface SourceAnswer {
  readonly picked: string | null;
  readonly name: string;
}

const ANOTHER = "another";

export const answerBefore = ({ known, chosen }: Sources): SourceAnswer => ({
  picked: known.length === 0 ? ANOTHER : chosen,
  name: "",
});

export function sourceOf({
  picked,
  name,
}: SourceAnswer): ImportSource | undefined {
  if (picked !== ANOTHER) {
    return picked === null ? undefined : { id: picked };
  }

  const given = name.trim();

  return given === "" ? undefined : { name: given };
}

export function SourceQuestion({
  sources,
  optional = false,
  answer,
  missing,
  onAnswer,
  onWritten,
}: {
  sources: Sources;
  optional?: boolean;
  answer: SourceAnswer;
  missing: boolean;
  onAnswer: (answer: SourceAnswer) => void;
  onWritten: () => void;
}) {
  const id = useId();
  const { picked, name } = answer;
  const choosing = missing && picked === null;
  const naming = missing && picked === ANOTHER;

  return (
    <div data-question="source" className="rounded-lg border p-4">
      <FieldSet>
        <FieldLegend id={`${id}-question`} variant="label">
          {optional ? COLUMN_WORDS.fileSource : COLUMN_WORDS.whichSource}
        </FieldLegend>
        <FieldDescription id={`${id}-note`}>
          {optional
            ? COLUMN_WORDS.fileSourceNote
            : COLUMN_WORDS.whichSourceNote}
        </FieldDescription>
        {sources.known.length === 0 ? null : (
          <RadioGroup
            aria-labelledby={`${id}-question`}
            aria-describedby={
              choosing ? `${id}-note ${id}-choose` : `${id}-note`
            }
            aria-invalid={choosing ? true : undefined}
            value={picked}
            onValueChange={(value: string) => {
              onAnswer({ ...answer, picked: value });
            }}
          >
            {sources.known.map((source) => (
              <Choice
                key={source.id}
                id={`${id}-${source.id}`}
                value={source.id}
              >
                {source.label}
              </Choice>
            ))}
            <Choice id={`${id}-another`} value={ANOTHER}>
              {COLUMN_WORDS.anotherSource}
            </Choice>
          </RadioGroup>
        )}
        {choosing ? (
          <FieldError id={`${id}-choose`}>
            {COLUMN_WORDS.chooseSource}
          </FieldError>
        ) : null}
        {picked === ANOTHER ? (
          <Field data-invalid={naming ? true : undefined}>
            <FieldLabel htmlFor={`${id}-name`}>
              {COLUMN_WORDS.sourceName}
            </FieldLabel>
            <Input
              id={`${id}-name`}
              autoComplete="off"
              maxLength={80}
              value={name}
              aria-invalid={naming ? true : undefined}
              aria-describedby={
                naming ? `${id}-note ${id}-missing` : `${id}-note`
              }
              onChange={(event) => {
                onAnswer({ ...answer, name: event.target.value });
              }}
              onBlur={onWritten}
            />
            {naming ? (
              <FieldError id={`${id}-missing`}>
                {COLUMN_WORDS.nameSource}
              </FieldError>
            ) : null}
          </Field>
        ) : null}
      </FieldSet>
    </div>
  );
}
