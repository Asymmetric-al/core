"use client";
import { useDocumentScope } from "@asym/database/document-scope";
import { ownApiFetch } from "@asym/database/own-api";
import { Button } from "@asym/ui/components/shadcn/button";
import { Field, FieldLabel } from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { SearchableSelect } from "@asym/ui/components/shadcn/searchable-select";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useId } from "react";

type Kind = "fund" | "missionary";
export type AllocationDraft = {
  key: string;
  kind: Kind;
  target: string;
  amount: string;
};
export const newAllocation = (key: string): AllocationDraft => ({
  key,
  kind: "fund",
  target: "",
  amount: "",
});

async function directory(kind: Kind, offset: number, signal: AbortSignal) {
  const name = kind === "fund" ? "funds" : "missionaries";
  const result = await ownApiFetch(
    `/api/admin/${name}?limit=100&offset=${offset}`,
    { signal },
  );
  if (!result.ok) throw new Error("Could not load allocation destinations.");
  if (kind === "fund") {
    const data: { funds: { id: string; name: string | null }[] } =
      await result.json();
    return data.funds.map((row) => ({
      value: row.id,
      label: row.name || row.id,
    }));
  }
  const data: {
    missionaries: {
      id: string;
      profile?: {
        full_name?: string | null;
        display_name?: string | null;
      } | null;
    }[];
  } = await result.json();
  return data.missionaries.map((row) => ({
    value: row.id,
    label: row.profile?.full_name || row.profile?.display_name || row.id,
  }));
}

function AllocationRow({
  line,
  index,
  change,
  remove,
  currency,
}: {
  line: AllocationDraft;
  index: number;
  change: (line: AllocationDraft) => void;
  remove?: () => void;
  currency: string;
}) {
  const scope = useDocumentScope(),
    id = useId();
  const options = useInfiniteQuery({
    queryKey: [
      "parked-allocation-destinations",
      scope?.tenantId,
      scope?.userId,
      scope?.assignmentId,
      line.kind,
    ],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) => directory(line.kind, pageParam, signal),
    getNextPageParam: (last, _pages, offset) =>
      last.length === 100 ? offset + 100 : undefined,
  });
  return (
    <fieldset className="grid gap-2 rounded-md border p-3">
      <legend>Allocation {index + 1}</legend>
      <SearchableSelect
        label="Destination type"
        items={[
          { value: "fund", label: "Fund" },
          { value: "missionary", label: "Missionary" },
        ]}
        value={line.kind}
        onValueChange={(kind) => {
          if (kind === "fund" || kind === "missionary")
            change({ ...line, kind, target: "" });
        }}
      />
      <SearchableSelect
        label={line.kind === "fund" ? "Fund" : "Missionary"}
        placeholder="Choose a destination"
        items={options.data?.pages.flat() ?? []}
        value={line.target || null}
        onValueChange={(value) => change({ ...line, target: value ?? "" })}
      />
      {options.hasNextPage && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={options.isFetchingNextPage}
          onClick={() => void options.fetchNextPage()}
        >
          Load more destinations
        </Button>
      )}
      {options.isError && (
        <p role="alert">
          Could not load destinations.{" "}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void options.refetch()}
          >
            Try again
          </Button>
        </p>
      )}
      <Field>
        <FieldLabel htmlFor={id}>Amount ({currency.toUpperCase()})</FieldLabel>
        <Input
          id={id}
          inputMode="decimal"
          value={line.amount}
          onChange={(e) => change({ ...line, amount: e.target.value })}
          required
        />
      </Field>
      {remove && (
        <Button type="button" variant="outline" size="sm" onClick={remove}>
          Remove allocation
        </Button>
      )}
    </fieldset>
  );
}

export function ParkedAllocations({
  lines,
  update,
  currency,
}: {
  lines: AllocationDraft[];
  update: (lines: AllocationDraft[]) => void;
  currency: string;
}) {
  return (
    <div className="grid gap-2">
      <p>
        Allocate the collected amount. The gift will stay in staff review with
        no fee.
      </p>
      {lines.map((line, index) => (
        <AllocationRow
          key={line.key}
          line={line}
          index={index}
          currency={currency}
          change={(changed) =>
            update(lines.map((row) => (row.key === line.key ? changed : row)))
          }
          remove={
            lines.length > 1
              ? () => update(lines.filter((row) => row.key !== line.key))
              : undefined
          }
        />
      ))}
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={lines.length >= 100}
        onClick={() => update([...lines, newAllocation(crypto.randomUUID())])}
      >
        Add allocation
      </Button>
    </div>
  );
}
