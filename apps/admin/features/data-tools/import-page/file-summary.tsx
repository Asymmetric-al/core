import { FILE_WORDS } from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";

import type { PreparedFile } from "./step-props";

export function FileSummary({
  summary,
}: {
  summary: NonNullable<PreparedFile["summary"]>;
}) {
  const facts = [
    [
      summary.allRows === undefined ? FILE_WORDS.allRows : FILE_WORDS.dataRows,
      summary.rows.toLocaleString("en-US"),
    ],
    [FILE_WORDS.columns, summary.columns.toLocaleString("en-US")],
    [FILE_WORDS.sheet, summary.sheet],
    [FILE_WORDS.text, summary.text],
  ] as const;

  return (
    <section aria-label={FILE_WORDS.found} className="@container text-sm">
      <dl className="grid gap-x-6 gap-y-3 @md:grid-cols-2">
        {facts.map(([name, value]) => (
          <div key={name} className="min-w-0">
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="font-medium wrap-anywhere">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function FileLetters({
  samples,
  busy,
  onConfirm,
}: Pick<NonNullable<PreparedFile["letters"]>, "samples"> & {
  busy: boolean;
  onConfirm: () => void;
}) {
  if (samples === null) {
    return <p className="text-sm">{FILE_WORDS.lettersHidden}</p>;
  }

  return (
    <section
      aria-label={FILE_WORDS.letters}
      className="flex flex-col gap-3 text-sm"
    >
      <h4 className="font-medium">{FILE_WORDS.letters}</h4>
      <p className="text-muted-foreground">{FILE_WORDS.lettersNote}</p>
      <ul className="flex flex-col gap-1">
        {[...new Set(samples)].map((sample) => (
          <li
            key={sample}
            className="rounded-md bg-muted px-3 py-2 wrap-anywhere"
          >
            {sample}
          </li>
        ))}
      </ul>
      <p className="text-muted-foreground">{FILE_WORDS.lettersWrong}</p>
      <Button
        type="button"
        size="multiline"
        className="self-start"
        aria-disabled={busy ? true : undefined}
        onClick={() => {
          if (!busy) {
            onConfirm();
          }
        }}
      >
        {FILE_WORDS.lettersRight}
      </Button>
    </section>
  );
}
