import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import {
  OUTCOME_TITLES,
  RESULTS_DOWNLOAD_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Select,
  SelectContent,
  SelectControlLabel,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { useId, useState } from "react";

import { downloadResults, refusalOf } from "./import-api";
import type { RowOutcome } from "./import-api";
import { Notice } from "./parts";
import { useDownload } from "./use-download";

const ALL = "all";

const FORMS = [
  { form: "xlsx", label: RESULTS_DOWNLOAD_WORDS.excel },
  { form: "csv", label: RESULTS_DOWNLOAD_WORDS.csv },
] as const;

const listsOf = ({ outcomes }: ImportAnswer) => {
  const lists: readonly (readonly [RowOutcome, number])[] = [
    ["added", outcomes.written],
    ["not_added", outcomes.notWritten],
    ["filled_in", outcomes.filledIn],
    ["not_filled_in", outcomes.notFilledIn],
    ["kept", outcomes.allKept],
  ];

  return lists.flatMap(([list, count]) => (count > 0 ? [list] : []));
};

function Offer({
  view,
  planRevision,
}: {
  view: ImportAnswer;
  planRevision: number;
}) {
  const id = useId();
  const [chosen, setChosen] = useState<string>(ALL);
  const lists = listsOf(view);
  const results = lists.find((list) => list === chosen);

  const { busy, problem, start } = useDownload(async (form, signal) => {
    await downloadResults(view.id, { planRevision, results, form }, signal);
  });

  const items = [
    { value: ALL, label: RESULTS_DOWNLOAD_WORDS.all },
    ...lists.map((list) => ({ value: list, label: OUTCOME_TITLES[list] })),
  ];

  const refusal = refusalOf(problem ?? null);

  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h4 id={id} className="font-medium">
        {RESULTS_DOWNLOAD_WORDS.title}
      </h4>
      <div className="flex max-w-sm min-w-0 flex-col gap-2">
        <Select
          wrapLabels
          items={items}
          value={results ?? ALL}
          onValueChange={(value) => {
            setChosen(value ?? ALL);
          }}
        >
          <SelectControlLabel>
            {RESULTS_DOWNLOAD_WORDS.which}
          </SelectControlLabel>
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {items.map(({ value, label }) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex flex-wrap gap-3">
        {FORMS.map(({ form, label }) => (
          <Button
            key={form}
            type="button"
            variant="outline"
            size="multiline"
            disabled={busy !== undefined}
            focusableWhenDisabled
            onClick={() => {
              start(form);
            }}
          >
            {busy === form ? RESULTS_DOWNLOAD_WORDS.preparing : label}
          </Button>
        ))}
      </div>
      <p className="text-sm text-muted-foreground">
        {RESULTS_DOWNLOAD_WORDS.about}
      </p>
      {problem ? (
        <Notice
          title={refusal?.error ?? RESULTS_DOWNLOAD_WORDS.notDownloaded}
          nextStep={refusal?.nextStep ?? RESULTS_DOWNLOAD_WORDS.again}
        />
      ) : null}
    </section>
  );
}

export function DownloadResults({ view }: { view: ImportAnswer }) {
  const revision = view.plan?.revision;

  return revision === undefined ||
    view.hidden ||
    !view.resultsDownload ? null : (
    <Offer view={view} planRevision={revision} />
  );
}
