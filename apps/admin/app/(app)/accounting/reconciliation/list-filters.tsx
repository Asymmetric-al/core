"use client";

import { useEffect, useId, useRef, useState } from "react";

import { inDollars, plainAmount } from "../amounts";
import { TickBox } from "../books-form";
import { TextField } from "../text-field";
import { signedCentsOf } from "./reconciliation-words";

import type { ListFilters } from "./reconciliation-api";

const TYPING_PAUSE = 400;

export const ALL_OF_IT: ListFilters = {
  onlyOpen: false,
  amountCents: null,
  from: "",
  to: "",
};

export const STILL_OPEN: ListFilters = { ...ALL_OF_IT, onlyOpen: true };

function searchedCents(text: string) {
  const cents = signedCentsOf(text);

  return cents === null ? null : Math.abs(cents);
}

export function Filters({
  label,
  filters,
  onChange,
  withOpen = false,
}: {
  label: string;
  filters: ListFilters;
  onChange: (change: Partial<ListFilters>) => void;
  withOpen?: boolean;
}) {
  const id = useId();
  const pause = useRef<ReturnType<typeof setTimeout>>(undefined);

  const [amount, setAmount] = useState(
    filters.amountCents === null ? "" : plainAmount(filters.amountCents),
  );

  const [left, setLeft] = useState(false);

  useEffect(() => () => clearTimeout(pause.current), []);

  const wrong = amount.trim() !== "" && searchedCents(amount) === null;

  const search = (text: string) => {
    clearTimeout(pause.current);
    const amountCents = searchedCents(text);

    if (amountCents !== null || text.trim() === "") {
      onChange({ amountCents });
    }
  };

  const shownNow =
    filters.amountCents === null
      ? "every amount"
      : inDollars(filters.amountCents);

  return (
    <div role="group" aria-label={label} className="flex flex-col gap-3">
      <div className="grid items-start gap-3 sm:grid-cols-3">
        <div
          onBlur={() => {
            setLeft(true);
            search(amount);
          }}
        >
          <TextField
            id={`${id}-amount`}
            label="Amount"
            description="Finds money in and money out."
            inputMode="decimal"
            value={amount}
            onChange={(text) => {
              setAmount(text);
              setLeft(false);
              clearTimeout(pause.current);
              pause.current = setTimeout(() => search(text), TYPING_PAUSE);
            }}
            problem={
              wrong && left
                ? `Enter an amount such as 125.00. Until then the lists show ${shownNow}.`
                : undefined
            }
          />
        </div>
        <TextField
          id={`${id}-from`}
          label="From"
          type="date"
          value={filters.from}
          onChange={(from) => onChange({ from })}
          problem={undefined}
        />
        <TextField
          id={`${id}-to`}
          label="Through"
          type="date"
          value={filters.to}
          onChange={(to) => onChange({ to })}
          problem={undefined}
        />
      </div>
      {withOpen ? (
        <TickBox
          id={`${id}-open`}
          checked={filters.onlyOpen}
          onChange={(onlyOpen) => onChange({ onlyOpen })}
          problem={undefined}
        >
          Only what’s still open
        </TickBox>
      ) : null}
    </div>
  );
}
