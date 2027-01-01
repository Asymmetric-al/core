"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { Item, ItemContent, ItemGroup } from "@asym/ui/components/shadcn/item";
import { useId } from "react";

import { Day } from "../../_lib/moment";
import { Fact, Facts } from "./facts";
import { dayIn, holdName } from "./records-words";

import type { AskAboutRecords } from "./records-dialog";
import type { RecordHold } from "@asym/api/field-accounts/records/answer";

function HoldItem({
  hold,
  onAsk,
}: {
  hold: RecordHold;
  onAsk: AskAboutRecords | null;
}) {
  const id = useId();

  return (
    <Item variant="outline" size="sm" aria-labelledby={id}>
      <ItemContent className="min-w-0 gap-3">
        <h3 id={id} className="font-medium wrap-anywhere">
          {holdName(hold)}
        </h3>
        <Facts>
          <Fact term="Reference">{hold.reference}</Fact>
          <Fact term="Placed">
            <Day on={dayIn(hold.placedAt)} />, by {hold.placedBy}
          </Fact>
          <Fact term="Look at it again on">
            <Day on={hold.reviewOn} />
            {hold.reviewDue ? ", due now" : null}
          </Fact>
        </Facts>
        {onAsk ? (
          <div>
            <Button
              variant="outline"
              size="sm"
              aria-describedby={id}
              onClick={({ currentTarget }) =>
                onAsk({ kind: "release", hold }, currentTarget)
              }
            >
              Release
            </Button>
          </div>
        ) : null}
      </ItemContent>
    </Item>
  );
}

export function LegalHolds({
  holds,
  onAsk,
}: {
  holds: readonly RecordHold[];
  onAsk: AskAboutRecords | null;
}) {
  const id = useId();

  return (
    <section
      aria-labelledby={id}
      className="flex w-full flex-col items-start gap-3"
    >
      <div className="flex flex-col gap-1">
        <h2 id={id} className="text-lg font-semibold tracking-tight">
          Legal holds
        </h2>
        <p className="max-w-prose text-sm text-muted-foreground">
          A hold keeps records, also after their period, until somebody releases
          it.
        </p>
      </div>
      {holds.length === 0 ? (
        <p className="text-sm">There is no legal hold.</p>
      ) : (
        <ItemGroup aria-labelledby={id} className="w-full gap-2">
          {holds.map((hold) => (
            <HoldItem key={hold.id} hold={hold} onAsk={onAsk} />
          ))}
        </ItemGroup>
      )}
      {onAsk ? (
        <Button
          variant="outline"
          size="sm"
          onClick={({ currentTarget }) =>
            onAsk({ kind: "hold" }, currentTarget)
          }
        >
          Place a legal hold
        </Button>
      ) : null}
    </section>
  );
}
