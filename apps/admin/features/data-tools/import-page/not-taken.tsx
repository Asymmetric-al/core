import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  columnName,
  REVIEW_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { useId } from "react";

function Listed({
  title,
  items,
}: {
  title: string;
  items: readonly {
    readonly key: number | string;
    readonly words: string;
    readonly header?: string;
  }[];
}) {
  const id = useId();

  return items.length === 0 ? null : (
    <section
      aria-labelledby={id}
      className="flex max-w-2xl flex-col gap-2 text-sm"
    >
      <h4 id={id} className="font-medium">
        {title}
      </h4>
      <ul className="list-disc pl-5">
        {items.map(({ key, words, header }) => (
          <li key={key} className="wrap-anywhere">
            {header === undefined ? null : (
              <>
                <bdi>{header}</bdi>
                {": "}
              </>
            )}
            {words}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function FieldsNotWritten({
  fields,
}: {
  readonly fields: ImportAnswer["notWritten"];
}) {
  return (
    <Listed
      title={REVIEW_WORDS.notWrittenFields}
      items={fields.map(({ field, happened }) => ({
        key: field,
        words: happened,
      }))}
    />
  );
}

export function ColumnsLeftOut({
  columns,
}: {
  readonly columns: ImportAnswer["leftOut"];
}) {
  return (
    <Listed
      title={REVIEW_WORDS.leftOutColumns}
      items={columns.map(({ column, header, reason }) => ({
        key: column,
        header: header?.trim() || columnName(column),
        words: reason,
      }))}
    />
  );
}
