"use client";

import type {
  FundMapping,
  MappingFund,
  MappingMissionary,
} from "@asym/api/admin/accounting/mapping-answer";
import { foldForSearch } from "@asym/lib/search-text";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Field, FieldLabel } from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { SearchableSelect } from "@asym/ui/components/shadcn/searchable-select";
import { CircleDashed } from "lucide-react";
import { useId, useMemo, useState } from "react";

import { tellApart } from "../_lib/tell-apart";
import {
  choiceOf,
  fundMeaning,
  needingFirst,
  waitingInWords,
} from "./fund-mapping-words";
import type { Draft } from "./fund-mapping-words";

const NO_FUND = "none";
const PAGE = 25;

const NEEDS = {
  not_assigned: "Needs a fund",
  fund_closed: "Fund closed",
} as const;

function MissionaryRow({
  missionary,
  name,
  chosen,
  funds,
  editable,
  onChoose,
}: {
  missionary: MappingMissionary;
  name: string;
  chosen: MappingFund | undefined;
  funds: readonly MappingFund[];
  editable: boolean;
  onChoose: (fundId: string | null) => void;
}) {
  const id = useId();

  const options = [
    ...(missionary.fundId || chosen
      ? [{ value: NO_FUND, label: "No fund" }]
      : []),
    ...funds.map((fund) => ({
      value: fund.id,
      label: fund.isActive ? fund.name : `${fund.name} (closed)`,
      disabled: !fund.isActive,
    })),
  ];

  const meanings = new Map(funds.map((fund) => [fund.id, fundMeaning(fund)]));

  return (
    <Item variant="outline" size="sm" role="listitem">
      <ItemContent className="min-w-0 sm:min-w-48">
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 wrap-anywhere">
            <ItemTitle>{name}</ItemTitle>
          </div>
          {missionary.needs ? (
            <Badge variant="outline">
              <CircleDashed aria-hidden="true" />
              {NEEDS[missionary.needs]}
            </Badge>
          ) : null}
        </div>
        {missionary.needs ? (
          <ItemDescription className="line-clamp-none">
            {waitingInWords(missionary)}
          </ItemDescription>
        ) : null}
      </ItemContent>
      <div className="flex w-full min-w-0 flex-col gap-1 text-sm sm:w-72">
        {editable ? (
          <SearchableSelect
            aria-label={`Fund for ${name}`}
            aria-describedby={chosen ? `${id}-fund` : undefined}
            placeholder="Choose a fund"
            items={options}
            value={chosen?.id ?? null}
            onValueChange={(value) => {
              if (value) {
                onChoose(value === NO_FUND ? null : value);
              }
            }}
            renderOption={({ value, label }) => (
              <>
                <span className="block whitespace-normal wrap-anywhere">
                  {label}
                </span>
                {meanings.has(value) ? (
                  <span className="block text-xs whitespace-normal text-muted-foreground">
                    {meanings.get(value)}
                  </span>
                ) : null}
              </>
            )}
          />
        ) : (
          <span className="wrap-anywhere">{chosen?.name ?? "No fund yet"}</span>
        )}
        {chosen ? (
          <span id={`${id}-fund`} className="text-muted-foreground">
            {chosen.isActive ? fundMeaning(chosen) : "Closed in Giving"}
          </span>
        ) : null}
      </div>
    </Item>
  );
}

export function MissionaryList({
  mapping,
  draft,
  editable,
  labelledBy,
  onChoose,
}: {
  mapping: FundMapping;
  draft: Draft;
  editable: boolean;
  labelledBy: string;
  onChoose: (missionary: MappingMissionary, fundId: string | null) => void;
}) {
  const id = useId();
  const [search, setSearch] = useState("");
  const [shown, setShown] = useState(PAGE);

  const { ordered, names, funds } = useMemo(() => {
    const labels = tellApart(mapping.funds);

    return {
      ordered: needingFirst(mapping.missionaries),
      names: tellApart(mapping.missionaries),
      funds: mapping.funds.map((fund) => ({
        ...fund,
        name: labels.get(fund.id) ?? fund.name,
      })),
    };
  }, [mapping]);

  const wanted = foldForSearch(search.trim());

  const found = ordered.filter((missionary) =>
    foldForSearch(names.get(missionary.id) ?? "").includes(wanted),
  );

  return (
    <div className="flex flex-col gap-4">
      <div className="sm:max-w-sm">
        <Field>
          <FieldLabel htmlFor={`${id}-search`}>Find a missionary</FieldLabel>
          <Input
            id={`${id}-search`}
            type="search"
            autoComplete="off"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setShown(PAGE);
            }}
          />
        </Field>
      </div>
      <p role="status" className="text-sm text-muted-foreground">
        {found.length === 0
          ? "No missionary has that name."
          : `Showing ${Math.min(shown, found.length)} of ${found.length}`}
      </p>
      {found.length > 0 ? (
        <ItemGroup aria-labelledby={labelledBy} className="gap-3">
          {found.slice(0, shown).map((missionary) => {
            const fundId = choiceOf(missionary, funds, draft);

            return (
              <MissionaryRow
                key={missionary.id}
                missionary={missionary}
                name={names.get(missionary.id) ?? missionary.name}
                chosen={funds.find((fund) => fund.id === fundId)}
                funds={funds}
                editable={editable}
                onChoose={(next) => onChoose(missionary, next)}
              />
            );
          })}
        </ItemGroup>
      ) : null}
      {found.length > shown ? (
        <Button
          variant="outline"
          className="self-start"
          onClick={() => setShown(shown + PAGE)}
        >
          Show more
        </Button>
      ) : null}
    </div>
  );
}
