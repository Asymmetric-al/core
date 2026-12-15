"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import {
  DropdownMenuGroup,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import { Settings2 } from "lucide-react";

import { isString } from "../_lib/route-guards";

import type { ViewSettingsPatch } from "./crm-detail-shared";
import type {
  CrmGiftHistoryFiltersSortSettings,
  CrmGiftHistoryViewSettings,
  CrmViewSettingsScope,
} from "@asym/database/types";

type GiftHistorySortSelection = Pick<
  CrmGiftHistoryFiltersSortSettings,
  "sortField" | "sortDirection"
>;

const GIFT_HISTORY_SORT_OPTIONS = new Map<string, GiftHistorySortSelection>([
  ["giftDate:desc", { sortField: "giftDate", sortDirection: "desc" }],
  ["giftDate:asc", { sortField: "giftDate", sortDirection: "asc" }],
  ["amountCents:desc", { sortField: "amountCents", sortDirection: "desc" }],
  ["amountCents:asc", { sortField: "amountCents", sortDirection: "asc" }],
]);

const GIFT_HISTORY_PAYMENT_STATUS_OPTIONS = new Map<
  string,
  CrmGiftHistoryFiltersSortSettings["paymentStatus"]
>([
  ["all", "all"],
  ["completed", "completed"],
  ["refunded", "refunded"],
]);

const GIFT_HISTORY_ISSUE_OPTIONS = new Map<
  string,
  CrmGiftHistoryFiltersSortSettings["issue"]
>([
  ["all", "all"],
  ["needs_attention", "needs_attention"],
  ["receipt_affected", "receipt_affected"],
  ["pending_correction", "pending_correction"],
]);

/**
 * One CRM gift-history view settings surface (#272): columns, filters/sort,
 * granular resets, and — for capability holders and delegated managers only
 * (server-computed flag) — tenant-default management. The server preference
 * record is authoritative; toggles save optimistically through the
 * preferences mutation.
 */
export function GiftHistoryViewSettingsMenu({
  settings,
  canManageTenantDefaults,
  onPatch,
  onRequestReset,
  onRequestSetTenantDefault,
}: {
  settings: CrmGiftHistoryViewSettings;
  /** Server-computed (#272); mirrors the tenant-default write gate exactly. */
  canManageTenantDefaults: boolean;
  onPatch: (patch: ViewSettingsPatch) => void;
  onRequestReset: (scope: CrmViewSettingsScope) => void;
  onRequestSetTenantDefault: () => void;
}) {
  const sortValue = `${settings.filtersSort.sortField}:${settings.filtersSort.sortDirection}`;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Gift history view settings"
          >
            <Settings2 aria-hidden="true" />
          </Button>
        }
      />
      <DropdownMenuContent align="end">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Columns</DropdownMenuLabel>
          <DropdownMenuCheckboxItem
            checked={settings.columns.designation}
            onCheckedChange={(checked) =>
              onPatch({
                columns: { ...settings.columns, designation: checked },
              })
            }
          >
            Designation
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem
            checked={settings.columns.statusLine}
            onCheckedChange={(checked) =>
              onPatch({
                columns: { ...settings.columns, statusLine: checked },
              })
            }
          >
            Receipt / CRM status
          </DropdownMenuCheckboxItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>Sort</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={sortValue}
            onValueChange={(value) => {
              if (!isString(value)) {
                return;
              }

              const parsed = GIFT_HISTORY_SORT_OPTIONS.get(value);

              if (!parsed) {
                return;
              }

              onPatch({
                filtersSort: {
                  ...settings.filtersSort,
                  sortField: parsed.sortField,
                  sortDirection: parsed.sortDirection,
                },
              });
            }}
          >
            <DropdownMenuRadioItem value="giftDate:desc">
              Newest first
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="giftDate:asc">
              Oldest first
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="amountCents:desc">
              Largest amount
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>Filter</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={settings.filtersSort.paymentStatus}
            onValueChange={(value) => {
              if (!isString(value)) {
                return;
              }

              const paymentStatus =
                GIFT_HISTORY_PAYMENT_STATUS_OPTIONS.get(value);

              if (!paymentStatus) {
                return;
              }

              onPatch({
                filtersSort: {
                  ...settings.filtersSort,
                  paymentStatus,
                },
              });
            }}
          >
            <DropdownMenuRadioItem value="all">
              All payments
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="completed">
              Completed only
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="refunded">
              Refunded only
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel>Issues</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={settings.filtersSort.issue}
            onValueChange={(value) => {
              if (!isString(value)) {
                return;
              }

              const issue = GIFT_HISTORY_ISSUE_OPTIONS.get(value);

              if (!issue) {
                return;
              }

              onPatch({
                filtersSort: {
                  ...settings.filtersSort,
                  issue,
                },
              });
            }}
          >
            <DropdownMenuRadioItem value="all">All gifts</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="needs_attention">
              Needs attention
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="receipt_affected">
              Receipt affected
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="pending_correction">
              Pending correction
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>Reset view settings</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuItem onClick={() => onRequestReset("columns")}>
              Reset columns…
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onRequestReset("filtersSort")}>
              Reset filters & sort…
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onRequestReset("pinnedAction")}>
              Reset pinned row action…
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => onRequestReset("all")}>
              Reset all view settings…
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        {canManageTenantDefaults ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuLabel>Organization default</DropdownMenuLabel>
              <DropdownMenuItem onClick={onRequestSetTenantDefault}>
                Set current settings as organization default…
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
