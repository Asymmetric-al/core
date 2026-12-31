import type { ImportAnswer } from "@asym/api/admin/imports-migration/import-answers";
import { HISTORY_WORDS } from "@asym/api/admin/imports-migration/import-history";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@asym/ui/components/shadcn/collapsible";
import { ChevronDownIcon } from "lucide-react";
import { useId } from "react";

type Entries = ImportAnswer["history"];

const SHOWN = 3;

function Entry({ who, did, when, at }: Entries[number]) {
  return (
    <li className="flex flex-col gap-x-3 lg:flex-row lg:flex-wrap lg:justify-between">
      <span className="min-w-0 wrap-anywhere">
        <bdi className="font-medium">{who}</bdi>
        {`: ${did}`}
      </span>
      <time dateTime={at} className="text-muted-foreground">
        {when}
      </time>
    </li>
  );
}

const keyOf = ({ revision, did, who, at }: Entries[number]) =>
  `${revision}/${did}/${who}/${at}`;

export function ImportHistory({ entries }: { entries: Entries }) {
  const id = useId();

  if (entries.length === 0) {
    return null;
  }

  const earlier = entries.slice(SHOWN);

  return (
    <section
      aria-labelledby={id}
      className="flex max-w-2xl flex-col gap-3 border-t pt-6 text-sm"
    >
      <h3 id={id} className="font-medium">
        {HISTORY_WORDS.title}
      </h3>
      <ol aria-labelledby={id} className="flex flex-col gap-2">
        {entries.slice(0, SHOWN).map((entry) => (
          <Entry key={keyOf(entry)} {...entry} />
        ))}
      </ol>
      {earlier.length === 0 ? null : (
        <Collapsible>
          <div className="-ml-4">
            <CollapsibleTrigger
              render={
                <Button type="button" variant="ghost" size="multiline">
                  {HISTORY_WORDS.earlier}
                  <ChevronDownIcon aria-hidden="true" data-icon="inline-end" />
                </Button>
              }
            />
          </div>
          <CollapsibleContent>
            <ol
              aria-label={HISTORY_WORDS.earlier}
              className="flex flex-col gap-2 pt-2"
            >
              {earlier.map((entry) => (
                <Entry key={keyOf(entry)} {...entry} />
              ))}
            </ol>
          </CollapsibleContent>
        </Collapsible>
      )}
    </section>
  );
}
