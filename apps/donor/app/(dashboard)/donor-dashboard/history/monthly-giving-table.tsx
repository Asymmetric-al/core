import { minorUnitExponent } from "@asym/api/money";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@asym/ui/components/shadcn/collapsible";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@asym/ui/components/shadcn/table";
import { ChevronDown } from "lucide-react";

import type { MonthlyGivingPoint } from "./monthly-giving-chart";

import { formatGiftMoney } from "@/lib/gift-status";

export function MonthlyGivingTable({
  caption,
  year,
  data,
  currency = "USD",
}: {
  /** Names the chart and its period, e.g. "Paid gifts by month in 2026". */
  caption: string;
  year: string;
  data: MonthlyGivingPoint[];
  currency?: string;
}) {
  return (
    <Collapsible className="min-w-0">
      <CollapsibleTrigger
        render={
          <Button variant="outline" size="sm">
            Monthly amounts
            <ChevronDown
              data-icon="inline-end"
              aria-hidden
              className="in-aria-expanded:rotate-180"
            />
          </Button>
        }
      />
      <CollapsibleContent className="pt-3">
        <Table>
          <TableCaption>{caption}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">Month</TableHead>
              <TableHead scope="col">
                <span className="block text-end">Paid</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.length === 0 ? (
              <TableRow>
                <TableCell colSpan={2}>{`No gifts in ${year}.`}</TableCell>
              </TableRow>
            ) : null}
            {data.map((point, monthIndex) => (
              <TableRow key={point.month}>
                <TableHead scope="row">
                  {new Date(Number(year), monthIndex, 1).toLocaleString(
                    "en-US",
                    {
                      month: "long",
                    },
                  )}
                </TableHead>
                <TableCell>
                  <span className="block text-end tabular-nums">
                    {formatGiftMoney(
                      Math.round(
                        point.amount * 10 ** minorUnitExponent(currency),
                      ),
                      currency,
                    )}
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CollapsibleContent>
    </Collapsible>
  );
}
