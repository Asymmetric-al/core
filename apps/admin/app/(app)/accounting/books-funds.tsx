"use client";

import { Badge } from "@asym/ui/components/shadcn/badge";
import { useId } from "react";

import type { ShownFund } from "@asym/api/admin/accounting/chart-answer";

const RESTRICTIONS: Record<ShownFund["restrictionClass"], string> = {
  unrestricted: "Unrestricted",
  purpose_restricted: "Purpose-restricted",
};

export function BooksFunds({ funds }: { funds: readonly ShownFund[] }) {
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2
          id={headingId}
          className="text-lg font-semibold tracking-tight outline-none"
        >
          Funds
        </h2>
        <p className="text-sm text-muted-foreground">
          These are the funds donors give to in Asym, as they’re set up today.
          Your books use them and never change them. What a donor accepted is
          kept with each gift, not here.
        </p>
      </div>
      {funds.length > 0 ? (
        <ul
          aria-labelledby={headingId}
          className="flex flex-col divide-y divide-border text-sm"
        >
          {funds.map((fund) => (
            <li
              key={fund.fundId}
              className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2"
            >
              <span className="min-w-0 flex-1 basis-40 wrap-anywhere">
                {fund.name}
              </span>
              <span className="text-muted-foreground">
                {RESTRICTIONS[fund.restrictionClass]}
              </span>
              {fund.isActive ? null : <Badge variant="outline">Closed</Badge>}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">
          This legal entity has no funds yet.
        </p>
      )}
    </section>
  );
}
