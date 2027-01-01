"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import { Item, ItemContent, ItemTitle } from "@asym/ui/components/shadcn/item";
import { useId } from "react";

import { Day, Moment } from "../../_lib/moment";
import { DownloadPackage } from "./download-package";
import { money } from "./reimbursement-words";

import type { Ask } from "./amount-item";
import type { ReimbursementPackage } from "@asym/api/field-accounts/reimbursements/answer";

export type PackageQuestion = {
  kind: "handoff";
  chosen: ReimbursementPackage;
};

export function PaymentPackageItem({
  chosen,
  onAsk,
}: {
  chosen: ReimbursementPackage;
  onAsk: Ask<PackageQuestion> | null;
}) {
  const id = useId();
  const { items, currency } = chosen;
  const total = items.reduce((sum, { amountMinor }) => sum + amountMinor, 0);
  const hasOwn = items.some(({ isYou }) => isYou);

  return (
    <Item
      variant="outline"
      size="sm"
      role="listitem"
      tabIndex={-1}
      aria-labelledby={id}
    >
      <ItemContent className="min-w-0 gap-1">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
          <ItemTitle id={id}>Payment package {chosen.number}</ItemTitle>
          <p className="font-medium tabular-nums">{money(total, currency)}</p>
        </div>
        <p className="text-muted-foreground wrap-anywhere">
          {chosen.legalEntityName}, prepared <Moment at={chosen.preparedAt} />
        </p>
        <ul className="flex flex-col gap-1">
          {items.map((item) => (
            <li
              key={item.amountId}
              className="flex flex-wrap justify-between gap-x-4 wrap-anywhere"
            >
              <span className="min-w-0">
                <span dir="auto">{item.payee}</span>:{" "}
                <span dir="auto">{item.merchant}</span>,{" "}
                <Day on={item.incurredOn} />
              </span>
              <span className="tabular-nums">
                {money(item.amountMinor, currency)}
              </span>
            </li>
          ))}
        </ul>
        <p>
          Downloading hands nothing over. Record the handoff after you have made
          it.
        </p>
        {hasOwn ? (
          <p>
            Your own expense is in this package. Another person records its
            handoff.
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2 pt-2">
          <DownloadPackage of={chosen} describedBy={id} />
          {onAsk && !hasOwn ? (
            <Button
              size="sm"
              aria-describedby={id}
              onClick={({ currentTarget }) =>
                onAsk({ kind: "handoff", chosen }, currentTarget)
              }
            >
              Record external handoff
            </Button>
          ) : null}
        </div>
      </ItemContent>
    </Item>
  );
}
