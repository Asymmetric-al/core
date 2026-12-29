import {
  FILE_WORDS,
  sheetNumber,
} from "@asym/api/admin/imports-migration/import-words";
import {
  FieldDescription,
  FieldError,
  FieldLegend,
  FieldSet,
} from "@asym/ui/components/shadcn/field";
import { RadioGroup } from "@asym/ui/components/shadcn/radio-group";
import { useId, useRef, useState } from "react";

import { Choice, SubmitButton } from "./parts";
import type { PreparedFile } from "./step-props";

export function SheetPicker({
  file,
  chosen,
  busy,
  onChoose,
  onRead,
}: {
  file: PreparedFile;
  chosen: number | undefined;
  busy: boolean;
  onChoose: (sheet: number) => void;
  onRead: (sheet: number) => void;
}) {
  const id = useId();
  const sheets = useRef<HTMLDivElement>(null);
  const [missing, setMissing] = useState(false);
  const isRead = file.state === "read";

  const about = [
    ...(isRead ? [`${id}-note`] : []),
    ...(missing ? [`${id}-missing`] : []),
  ].join(" ");

  return (
    <form
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();

        if (busy) {
          return;
        }

        if (chosen === undefined) {
          setMissing(true);
          sheets.current?.querySelector<HTMLElement>('[role="radio"]')?.focus();

          return;
        }

        onRead(chosen);
      }}
    >
      <FieldSet className="gap-3">
        <FieldLegend id={`${id}-sheets`} variant="label">
          {FILE_WORDS.whichSheet}
        </FieldLegend>
        {isRead ? (
          <FieldDescription id={`${id}-note`}>
            {FILE_WORDS.sheetNote}
          </FieldDescription>
        ) : null}
        <RadioGroup
          ref={sheets}
          aria-labelledby={`${id}-sheets`}
          aria-describedby={about === "" ? undefined : about}
          aria-invalid={missing ? true : undefined}
          value={chosen === undefined ? null : `${chosen}`}
          onValueChange={(value: string) => {
            onChoose(Number(value));
            setMissing(false);
          }}
        >
          {file.sheets.map(({ ordinal, name, hidden }) => (
            <Choice
              key={ordinal}
              id={`${id}-sheet-${ordinal}`}
              value={`${ordinal}`}
              hint={hidden ? FILE_WORDS.hiddenInFile : undefined}
            >
              {name ?? sheetNumber(ordinal)}
            </Choice>
          ))}
        </RadioGroup>
        {missing ? (
          <FieldError id={`${id}-missing`}>{FILE_WORDS.chooseSheet}</FieldError>
        ) : null}
      </FieldSet>
      {isRead && chosen === file.sheet ? null : (
        <SubmitButton busy={busy}>{FILE_WORDS.readSheet}</SubmitButton>
      )}
    </form>
  );
}
