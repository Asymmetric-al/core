"use client";

import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import { formatAdminURL } from "payload/shared";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { z } from "zod";

import { runDetached } from "../../../../../../lib/detached";
import { addressTargets } from "../../../../../cms/address-contract";

export type Destination = z.infer<typeof addressTargets>["pages"][number];

export type AddressScope = { apiRoute: string; siteId: string; docId: string };

export function useAddressRead<T>(
  apiRoute: string,
  path: string,
  schema: z.ZodType<T>,
) {
  const [request, setRequest] = useState({ path });
  const [read, setRead] = useState<{ request: object; value: T | null }>();

  if (request.path !== path) {
    setRequest({ path });
  }

  useEffect(() => {
    const controller = new AbortController();

    async function load() {
      let value = null;

      try {
        const response = await fetch(
          formatAdminURL({ apiRoute, path: `/web-studio/${request.path}` }),
          {
            cache: "no-store",
            credentials: "same-origin",
            signal: AbortSignal.any([
              controller.signal,
              AbortSignal.timeout(budgetLimit("address.requestTime")),
            ]),
          },
        );

        if (response.ok) {
          value = schema.parse(await response.json());
        }
      } catch {
        value = null;
      }

      if (!controller.signal.aborted) {
        setRead({ request, value });
      }
    }

    runDetached(load());

    return () => controller.abort();
  }, [apiRoute, request, schema]);

  return {
    data: read?.request === request ? read.value : undefined,
    last: read?.value ?? undefined,
    reload: () => setRequest({ path }),
  };
}

export function SpokenStatus({
  id,
  className,
  children,
}: {
  id?: string;
  className: string;
  children: ReactNode;
}) {
  return (
    <p id={id} role="status" className={className}>
      <span aria-live="polite" aria-atomic="true">
        {children}
      </span>
    </p>
  );
}

function focusControl(control: HTMLElement | null) {
  control?.focus();
}

export function ChooseDifferentPage({
  disabled,
  onClick,
}: {
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      ref={focusControl}
      variant="outline"
      disabled={disabled}
      onClick={onClick}
    >
      Choose a different page
    </Button>
  );
}

function foundText(
  { pages, more }: z.infer<typeof addressTargets>,
  offset: number,
) {
  if (pages.length === 0) {
    return "No matching pages. Try another title or address.";
  }

  return more || offset > 0
    ? `Showing ${offset + 1}–${offset + pages.length}.`
    : `${pages.length} ${pages.length === 1 ? "page" : "pages"} found.`;
}

type TargetProps = {
  apiRoute: string;
  siteId: string;
  exclude?: string;
  focusSearch?: boolean;
  disabled: boolean;
  onChoose: (target: Destination) => void;
};

export function AddressTarget({
  apiRoute,
  siteId,
  exclude,
  focusSearch,
  disabled,
  onChoose,
}: TargetProps) {
  const field = useId();
  const searchField = useRef<HTMLInputElement | null>(null);

  const openSearch = useCallback(
    (input: HTMLInputElement | null) => {
      searchField.current = input;

      if (focusSearch) {
        focusControl(input);
      }
    },
    [focusSearch],
  );

  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [paged, setPaged] = useState(false);

  const params = new URLSearchParams({
    siteId,
    search,
    offset: String(offset),
  });

  if (exclude) {
    params.set("docId", exclude);
  }

  const { data, reload } = useAddressRead(
    apiRoute,
    `address-targets?${params}`,
    addressTargets,
  );

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <Label htmlFor={field}>Find a listed page</Label>
      <Input
        id={field}
        ref={openSearch}
        type="search"
        placeholder="Title or web address"
        maxLength={budgetLimit("address.searchCharacters")}
        disabled={disabled}
        value={search}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
          }
        }}
        onChange={(event) => {
          setSearch(event.target.value);
          setOffset(0);
          setPaged(false);
        }}
      />
      <SpokenStatus className="text-sm text-muted-foreground">
        {data === undefined ? "Looking for pages…" : null}
        {data === null ? "We couldn’t load pages. Try again." : null}
        {data ? foundText(data, offset) : null}
      </SpokenStatus>
      {data === null ? (
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            focusControl(searchField.current);
            reload();
          }}
        >
          Try again
        </Button>
      ) : null}
      {data?.pages.map((page) => (
        <Button
          key={page.releaseId}
          type="button"
          disabled={disabled}
          variant="outline"
          size="multiline"
          onClick={() => onChoose(page)}
        >
          <span className="w-full text-left text-pretty">
            {page.title}{" "}
            <span className="text-muted-foreground">{page.path}</span>
          </span>
        </Button>
      ))}
      {paged || data?.more ? (
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={!offset || !data || disabled}
            focusableWhenDisabled
            onClick={() =>
              setOffset(offset - budgetLimit("address.targetRows"))
            }
          >
            Previous
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!data?.more || disabled}
            focusableWhenDisabled
            onClick={() => {
              setOffset(offset + budgetLimit("address.targetRows"));
              setPaged(true);
            }}
          >
            Next
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export type Replacement = Destination | null | undefined;

export function WithdrawalChoice({
  available,
  apiRoute,
  siteId,
  docId,
  value,
  disabled,
  onChange,
}: AddressScope & {
  available: boolean;
  disabled: boolean;
  value: Replacement;
  onChange: (value: Replacement) => void;
}) {
  const choice = useId();

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <SpokenStatus className="text-sm wrap-anywhere">
        {value === null ? "Visitors will see “Page not found”." : null}
        {value === undefined
          ? "Choose a listed page or clear the checkbox to show “Page not found”."
          : null}
        {value
          ? `Visitors using this page’s current and automatically protected addresses will go to “${value.title}” (${value.path}). Links fixed by hand will show “Page not found”.`
          : null}
      </SpokenStatus>
      {available || value !== null ? (
        <Label htmlFor={choice}>
          <Checkbox
            id={choice}
            expandTouchTarget
            disabled={disabled}
            checked={value !== null}
            onCheckedChange={(checked) => onChange(checked ? undefined : null)}
          />
          Send visitors to another page instead
        </Label>
      ) : null}
      {value === undefined ? (
        <AddressTarget
          apiRoute={apiRoute}
          siteId={siteId}
          exclude={docId}
          focusSearch
          disabled={disabled}
          onChoose={onChange}
        />
      ) : null}
      {value ? (
        <ChooseDifferentPage
          disabled={disabled}
          onClick={() => onChange(undefined)}
        />
      ) : null}
    </div>
  );
}
