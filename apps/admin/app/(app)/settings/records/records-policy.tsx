"use client";

import { Badge } from "@asym/ui/components/shadcn/badge";
import { ItemGroup } from "@asym/ui/components/shadcn/item";
import { useId } from "react";

import { HiddenKind, KindOfRecord } from "./record-kind";
import { FAMILIES, inOrder, policyWords } from "./records-words";

import type { OpenRecords } from "./record-list";
import type { AskAboutRecords } from "./records-dialog";
import type { RecordEntity } from "@asym/api/field-accounts/records/answer";

type Kinds = RecordEntity["kinds"];

function Family({
  name,
  kinds,
  jurisdiction,
  observedAt,
  onAsk,
  onOpen,
}: {
  name: string;
  kinds: Kinds;
  jurisdiction: string;
  observedAt: string;
  onAsk: AskAboutRecords | null;
  onOpen: OpenRecords;
}) {
  const id = useId();

  return (
    <div className="flex flex-col gap-2">
      <h3 id={id} className="text-base font-medium">
        {name}
      </h3>
      <ItemGroup aria-labelledby={id} className="gap-2">
        {kinds.map((kind) =>
          kind.readable ? (
            <KindOfRecord
              key={kind.purpose}
              kind={kind}
              jurisdiction={jurisdiction}
              observedAt={observedAt}
              onAsk={onAsk}
              onOpen={onOpen}
            />
          ) : (
            <HiddenKind key={kind.purpose} purpose={kind.purpose} />
          ),
        )}
      </ItemGroup>
    </div>
  );
}

export function RecordsPolicy({
  entity: { kinds, jurisdiction },
  observedAt,
  onAsk,
  onOpen,
}: {
  entity: RecordEntity;
  observedAt: string;
  onAsk: AskAboutRecords | null;
  onOpen: OpenRecords;
}) {
  const id = useId();
  const { badge, summary, longer } = policyWords(kinds);
  const ordered = inOrder(kinds);

  return (
    <section aria-labelledby={id} className="flex w-full flex-col gap-6">
      <h2 id={id} className="text-lg font-semibold tracking-tight">
        Records policy
      </h2>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-base font-medium">Recommended configuration</h3>
          <Badge variant="outline">{badge}</Badge>
        </div>
        <p className="max-w-prose text-sm">{summary}</p>
        {longer === null ? null : (
          <p className="max-w-prose text-sm text-muted-foreground">{longer}</p>
        )}
      </div>
      {FAMILIES.map(({ family, name }) => {
        const own = ordered.filter((kind) => kind.family === family);

        return own.length === 0 ? null : (
          <Family
            key={family}
            name={name}
            kinds={own}
            jurisdiction={jurisdiction}
            observedAt={observedAt}
            onAsk={onAsk}
            onOpen={onOpen}
          />
        );
      })}
    </section>
  );
}
