import {
  allValues,
  CHANGE_WORDS,
  PAGE_WORDS,
  REVIEW_WORDS,
} from "@asym/api/admin/imports-migration/import-words";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@asym/ui/components/shadcn/table";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import type { ReviewRow } from "./import-api";

const VALUES_AT_FIRST = 8;

type Change = NonNullable<ReviewRow["changes"]>[number];

function Value({ children }: { children: string | null }) {
  return children === null || children === "" ? (
    <span className="text-muted-foreground italic">{REVIEW_WORDS.empty}</span>
  ) : (
    <bdi className="whitespace-pre-wrap wrap-anywhere">{children}</bdi>
  );
}

function Result({ now, result, note }: Change) {
  return (
    <>
      {result === null && now !== null ? (
        <span className="text-muted-foreground italic">
          {REVIEW_WORDS.removed}
        </span>
      ) : (
        <Value>{result}</Value>
      )}
      {note === null ? null : (
        <span className="text-muted-foreground"> {note}</span>
      )}
    </>
  );
}

export function Cells({ cells }: Pick<ReviewRow, "cells">) {
  const id = useId();
  const [all, setAll] = useState(false);

  if (cells === null) {
    return <p className="text-muted-foreground">{PAGE_WORDS.hiddenValues}</p>;
  }

  const shown = all ? cells : cells.slice(0, VALUES_AT_FIRST);

  return (
    <div className="flex flex-col gap-2">
      <dl id={id} className="grid gap-x-6 gap-y-2 @lg:grid-cols-2">
        {shown.map(({ column, label, value }) => (
          <div key={column} className="min-w-0">
            <dt className="text-muted-foreground wrap-anywhere">{label}</dt>
            <dd>
              <Value>{value}</Value>
            </dd>
          </div>
        ))}
      </dl>
      {cells.length <= VALUES_AT_FIRST ? null : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          aria-expanded={all}
          aria-controls={id}
          onClick={() => {
            setAll(!all);
          }}
        >
          {all ? REVIEW_WORDS.fewerValues : allValues(cells.length)}
        </Button>
      )}
    </div>
  );
}

const Wrapped = ({ children }: { children: ReactNode }) => (
  <span className="block whitespace-normal wrap-anywhere">{children}</span>
);

export function Changes({
  label,
  changes,
}: {
  label: string;
  changes: readonly Change[];
}) {
  if (changes.length === 0) {
    return <p>{REVIEW_WORDS.noChange}</p>;
  }

  return (
    <>
      <div className="hidden @2xl:block">
        <Table aria-label={label}>
          <TableHeader>
            <TableRow>
              {[
                REVIEW_WORDS.field,
                CHANGE_WORDS.now,
                CHANGE_WORDS.inYourFile,
                CHANGE_WORDS.result,
              ].map((name) => (
                <TableHead key={name} scope="col">
                  {name}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {changes.map((change) => (
              <TableRow key={change.label}>
                <TableHead scope="row" className="w-1/4">
                  <Wrapped>{change.label}</Wrapped>
                </TableHead>
                <TableCell className="w-1/4">
                  <Wrapped>
                    <Value>{change.now}</Value>
                  </Wrapped>
                </TableCell>
                <TableCell className="w-1/4">
                  <Wrapped>
                    <Value>{change.inYourFile}</Value>
                  </Wrapped>
                </TableCell>
                <TableCell className="w-1/4">
                  <Wrapped>
                    <Result {...change} />
                  </Wrapped>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul
        aria-label={label}
        data-slot="narrow-changes"
        className="flex flex-col gap-3 @2xl:hidden"
      >
        {changes.map((change) => (
          <li key={change.label} className="flex min-w-0 flex-col gap-1">
            <span className="font-medium wrap-anywhere">{change.label}</span>
            <span>
              {CHANGE_WORDS.now}: <Value>{change.now}</Value>
            </span>
            <span>
              {CHANGE_WORDS.inYourFile}: <Value>{change.inYourFile}</Value>
            </span>
            <span>
              {CHANGE_WORDS.result}: <Result {...change} />
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}
