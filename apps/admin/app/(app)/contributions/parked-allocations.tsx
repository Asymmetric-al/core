"use client";

import { useDocumentScope } from "@asym/database/document-scope";
import { ownApiFetch } from "@asym/database/own-api";
import { Button } from "@asym/ui/components/shadcn/button";
import { Field, FieldLabel } from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { SearchableSelect } from "@asym/ui/components/shadcn/searchable-select";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useId } from "react";
import { z } from "zod";

import { runDetached } from "../_lib/route-guards";

import type { ParkedProviderWorkItem } from "@asym/database/types";

const fundDirectoryResponseSchema = z.object({
  funds: z.array(
    z.object({
      id: z.string(),
      name: z.string().nullish(),
    }),
  ),
});

const missionaryDirectoryResponseSchema = z.object({
  missionaries: z.array(
    z.object({
      id: z.string(),
      profile: z
        .object({
          full_name: z.string().nullish(),
          display_name: z.string().nullish(),
        })
        .nullish(),
    }),
  ),
});

const eligibleDestinationIdsSchema = z.array(z.string());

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

  if (!result.ok) {
    throw new Error("Could not load allocation destinations.");
  }

  if (kind === "fund") {
    const data = fundDirectoryResponseSchema.parse(await result.json());

    return data.funds.map((row) => ({
      value: row.id,
      label: row.name || row.id,
    }));
  }

  const data = missionaryDirectoryResponseSchema.parse(await result.json());

  return data.missionaries.map((row) => ({
    value: row.id,
    label: row.profile?.full_name || row.profile?.display_name || row.id,
  }));
}

async function eligiblePage(
  decision: Pick<
    ParkedProviderWorkItem,
    "kind" | "id" | "generation" | "evidenceEventId"
  >,
  kind: Kind,
  offset: number,
  signal: AbortSignal,
) {
  const page = await directory(kind, offset, signal);
  const next = page.length === 100 ? offset + 100 : undefined;

  if (
    !page.length ||
    (decision.kind !== "event_case" && !decision.evidenceEventId)
  ) {
    return { items: [], next };
  }

  const query = new URLSearchParams({
    kind: decision.kind,
    id: decision.id,
    generation: String(decision.generation),
    target: kind,
    candidates: page.map((row) => row.value).join(","),
  });

  if (decision.evidenceEventId) {
    query.set("event", decision.evidenceEventId);
  }

  const response = await ownApiFetch(
    `/api/admin/contribution-operations/parked?${query}`,
    { signal },
  );

  if (!response.ok) {
    throw new Error("Could not load allocation destinations.");
  }

  const ids = eligibleDestinationIdsSchema.parse(await response.json());
  const allowed = new Set(ids);

  return { items: page.filter((row) => allowed.has(row.value)), next };
}

function AllocationRow({
  line,
  index,
  change,
  remove,
  currency,
  decision,
}: {
  line: AllocationDraft;
  index: number;
  change: (line: AllocationDraft) => void;
  remove?: () => void;
  currency: string;
  decision: ParkedProviderWorkItem;
}) {
  const scope = useDocumentScope();
  const id = useId();

  const {
    kind: decisionKind,
    id: decisionId,
    generation,
    evidenceEventId,
  } = decision;

  const options = useInfiniteQuery({
    queryKey: [
      "parked-allocation-destinations",
      scope?.tenantId,
      scope?.userId,
      scope?.assignmentId,
      decisionKind,
      decisionId,
      generation,
      evidenceEventId,
      line.kind,
    ],
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }) =>
      eligiblePage(
        { kind: decisionKind, id: decisionId, generation, evidenceEventId },
        line.kind,
        pageParam,
        signal,
      ),
    getNextPageParam: (last) => last.next,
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
          if (kind === "fund" || kind === "missionary") {
            change({ ...line, kind, target: "" });
          }
        }}
      />
      <SearchableSelect
        label={line.kind === "fund" ? "Fund" : "Missionary"}
        placeholder="Choose a destination"
        items={options.data?.pages.flatMap((page) => page.items) ?? []}
        value={line.target || null}
        onValueChange={(value) => change({ ...line, target: value ?? "" })}
      />
      {options.hasNextPage && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={options.isFetchingNextPage}
          onClick={() => {
            runDetached(options.fetchNextPage());
          }}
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
            onClick={() => {
              runDetached(options.refetch());
            }}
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
  decision,
}: {
  lines: AllocationDraft[];
  update: (lines: AllocationDraft[]) => void;
  currency: string;
  decision: ParkedProviderWorkItem;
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
          decision={decision}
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
