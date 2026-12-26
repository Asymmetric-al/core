"use client";

import { foldForSearch } from "@asym/lib/search-text";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@asym/ui/components/shadcn/avatar";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxItemIndicator,
  ComboboxList,
  ComboboxTrigger,
  createComboboxItems,
} from "@asym/ui/components/shadcn/combobox";
import { InputGroup } from "@asym/ui/components/shadcn/input-group";
import { Check, ChevronsUpDown, Loader2, User, X } from "lucide-react";
import { useId, useMemo, useRef } from "react";

export interface TaskPartner {
  avatar_url?: string | null;
  email?: string | null;
  id: string;
  name: string;
}

export interface TaskPartnerSelectProps {
  donors: TaskPartner[];
  selectedPartner?: TaskPartner | null;
  value: string;
  loading: boolean;
  failed?: boolean;
  onChange: (value: string) => void;
  onBlur?: () => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function PartnerAvatar({
  donor,
  size,
}: {
  donor: TaskPartner;
  size: "sm" | "md";
}) {
  return (
    <Avatar className={size === "sm" ? "size-6" : "size-8"}>
      <AvatarImage src={donor.avatar_url || undefined} />
      <AvatarFallback>
        {donor.name
          .split(" ")
          .map((name) => name[0])
          .join("")
          .slice(0, 2)}
      </AvatarFallback>
    </Avatar>
  );
}

function PartnersEmptyText({ failed }: { failed: boolean }) {
  return failed ? "Couldn’t load your partners." : "No partners found.";
}

export function TaskPartnerSelect({
  donors,
  selectedPartner,
  value,
  loading,
  failed = false,
  onChange,
  onBlur,
  open,
  onOpenChange,
}: TaskPartnerSelectProps) {
  const labelId = useId();
  const hintId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);

  const selectedDonor =
    donors.find((donor) => donor.id === value) ??
    (selectedPartner?.id === value ? selectedPartner : undefined);

  const items = useMemo(
    () =>
      createComboboxItems(donors, {
        getValue: (donor) => donor.id,
        getLabel: (donor) => donor.name,
      }),
    [donors],
  );

  return (
    <div className="grid gap-2">
      <span id={labelId} className="text-sm font-medium text-foreground">
        Partner
      </span>
      <Combobox
        items={items}
        value={value || null}
        open={open}
        onOpenChange={onOpenChange}
        onValueChange={(nextValue, details) => {
          if (
            nextValue === null ||
            (nextValue === value && details.reason !== "item-press")
          ) {
            return;
          }

          onChange(nextValue === value ? "" : nextValue);
          onBlur?.();
        }}
        filter={(donor, query) =>
          foldForSearch(`${donor.name} ${donor.email ?? ""}`).includes(
            foldForSearch(query.trim()),
          )
        }
      >
        <div className="flex min-w-0 items-center gap-2">
          <div className="min-w-0 flex-1">
            <ComboboxTrigger
              ref={triggerRef}
              aria-labelledby={labelId}
              aria-describedby={hintId}
              render={<Button variant="outline" />}
              className="w-full"
            >
              {selectedDonor ? (
                <span className="flex min-w-0 items-center gap-2">
                  <PartnerAvatar donor={selectedDonor} size="sm" />
                  <span className="truncate">{selectedDonor.name}</span>
                </span>
              ) : (
                <span className="flex min-w-0 items-center gap-2">
                  <User className="size-4" />
                  <span className="truncate">
                    {value ? "Selected partner" : "Select partner (optional)"}
                  </span>
                </span>
              )}
              <ChevronsUpDown className="size-4 shrink-0 opacity-50" />
            </ComboboxTrigger>
          </div>
          {value && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Clear associated partner"
              onClick={() => {
                onChange("");
                onBlur?.();
                triggerRef.current?.focus();
              }}
            >
              <X aria-hidden="true" />
            </Button>
          )}
        </div>
        <ComboboxContent aria-labelledby={labelId}>
          <div className="m-2">
            <InputGroup>
              <ComboboxInput
                aria-label="Search partners"
                placeholder="Search partners..."
              />
            </InputGroup>
          </div>
          <ComboboxEmpty>
            {loading ? (
              <span
                role="status"
                className="flex items-center justify-center gap-2"
              >
                <Loader2 className="size-4 animate-spin" />
                Loading partners...
              </span>
            ) : (
              <PartnersEmptyText failed={failed} />
            )}
          </ComboboxEmpty>
          <ComboboxList>
            {(donor: TaskPartner) => (
              <ComboboxItem key={donor.id} value={donor.id}>
                <PartnerAvatar donor={donor} size="md" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {donor.name}
                  </span>
                  {donor.email && (
                    <span className="block truncate text-xs text-muted-foreground">
                      {donor.email}
                    </span>
                  )}
                </span>
                <ComboboxItemIndicator>
                  <Check className="size-4 shrink-0" />
                </ComboboxItemIndicator>
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
      <p id={hintId} className="text-xs text-muted-foreground">
        Link this task to a specific partner for easy tracking
      </p>
    </div>
  );
}
