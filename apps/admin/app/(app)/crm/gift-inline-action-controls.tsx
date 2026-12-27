"use client";

import {
  OPERATION_CATEGORY_LABELS,
  OPERATION_DEFINITIONS,
} from "@asym/api/admin/contribution-operations/catalog";
import type {
  OperationCategory,
  OperationDefinition,
} from "@asym/api/admin/contribution-operations/catalog";
import { resolveCrmRowAction } from "@asym/api/admin/crm/table-preferences";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@asym/ui/components/shadcn/tooltip";
import { MoreHorizontal, Pin } from "lucide-react";
import { Fragment, useId } from "react";

import { isString } from "../_lib/route-guards";

import type {
  CrmGiftInlineActionEntry,
  CrmGiftInlineActions,
  CrmTablePreferencesResponse,
} from "@asym/database/types";

const OPERATION_CATEGORIES: readonly OperationCategory[] = [
  "correction",
  "receipt",
  "refund",
];

/**
 * The row's normalized entries and its resolved visible action: valid user
 * pin, then valid tenant default, then the system next-best (#271).
 */
export function resolveGiftRowAction(
  inlineActions: CrmGiftInlineActions | undefined,
  preferences: CrmTablePreferencesResponse | undefined,
) {
  const entries = inlineActions?.entries ?? [];

  const resolved = resolveCrmRowAction({
    userPin: preferences?.user ?? null,
    tenantDefault: preferences?.tenantDefault ?? null,
    entries,
  });

  return { entries, resolved };
}

/**
 * Server-computed inline operations for one gift row (#270): a single
 * next-best action plus a capability/state-filtered menu grouped by
 * operation category. Submissions run through the shared operation shell.
 *
 * The visible row action honors preferences (#271): valid user pin, then
 * valid tenant default, then the system next-best. Resolution re-validates
 * against the entries, so preferences never bypass capabilities or state.
 */
export function GiftInlineActionControls({
  inlineActions,
  preferences,
  onRunOperation,
  onPinChange,
  receiptSent = false,
  giftLabel,
}: {
  inlineActions: CrmGiftInlineActions | undefined;
  preferences: CrmTablePreferencesResponse | undefined;
  onRunOperation: (operation: OperationDefinition) => void;
  onPinChange: (actionId: string | null) => void;
  /** The gift's receipt already went out, so sending it is a resend. */
  receiptSent?: boolean;
  /** Names the actions menu after its gift ("$250.00 gift on May 1, 2026 to …"). */
  giftLabel?: string;
}) {
  const guidancePrefix = useId();

  const { entries, resolved } = resolveGiftRowAction(
    inlineActions,
    preferences,
  );

  if (entries.length === 0) {
    return null;
  }

  const rowAction = resolved.actionType
    ? OPERATION_DEFINITIONS[resolved.actionType]
    : undefined;

  const groups = OPERATION_CATEGORIES.flatMap((category) => {
    const items: {
      entry: CrmGiftInlineActionEntry;
      definition: OperationDefinition;
      guidanceId: string | undefined;
    }[] = [];

    for (const entry of entries) {
      if (!Object.hasOwn(OPERATION_DEFINITIONS, entry.actionType)) {
        continue;
      }

      const definition = OPERATION_DEFINITIONS[entry.actionType];

      if (definition.category !== category) {
        continue;
      }

      let guidanceId: string | undefined;

      if (!entry.available && (entry.blockedReason || entry.nextStep)) {
        const previous = items.at(-1);

        guidanceId =
          previous?.guidanceId &&
          previous.entry.blockedReason === entry.blockedReason &&
          previous.entry.nextStep === entry.nextStep
            ? previous.guidanceId
            : `${guidancePrefix}-${entry.actionType}`;
      }

      items.push({ definition, entry, guidanceId });
    }

    return items.length ? [{ category, items }] : [];
  });

  const isPinned = resolved.source === "user_pin";

  // A pinned action shows on every row whatever the gift's state (e.g.
  // "Send receipt" next to "Receipt sent"), so say it is the viewer's pin
  // rather than a suggestion for this gift.
  const rowActionHint = isPinned
    ? "Pinned row action. Change it in this gift's More actions menu."
    : resolved.explanation;

  return (
    <div className="flex shrink-0 items-center gap-1">
      {rowAction ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="outline"
                size="sm"
                onClick={() => onRunOperation(rowAction)}
              >
                {isPinned ? <Pin aria-hidden="true" /> : null}
                {rowAction.actionType === "resend_receipt" && receiptSent
                  ? "Resend receipt"
                  : rowAction.title}
                {isPinned ? <span className="sr-only">, pinned</span> : null}
              </Button>
            }
          />
          {rowActionHint ? (
            <TooltipContent>{rowActionHint}</TooltipContent>
          ) : null}
        </Tooltip>
      ) : null}
      {resolved.explanation ? (
        <span role="note" className="sr-only">
          {resolved.explanation}
        </span>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={
                giftLabel
                  ? `More actions for ${giftLabel}`
                  : "More gift actions"
              }
            >
              <MoreHorizontal aria-hidden="true" />
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          {groups.map((group, index) => (
            <DropdownMenuGroup key={group.category}>
              {index > 0 ? <DropdownMenuSeparator /> : null}
              {/* Muted, smaller group names, so they never read as actions. */}
              <DropdownMenuLabel>
                <span className="text-xs font-normal text-muted-foreground">
                  {OPERATION_CATEGORY_LABELS[group.category]}
                </span>
              </DropdownMenuLabel>
              {group.items.map((item, itemIndex) => {
                const { definition, entry, guidanceId } = item;

                // A sent receipt is resent, as the row button says.
                const availableLabel =
                  definition.actionType === "resend_receipt" && receiptSent
                    ? "Resend receipt"
                    : definition.title;

                // A blocked entry keeps the same server-computed reason and
                // next step the detail surface shows (#270), so staff learn
                // why an action is unavailable without leaving the row.
                const showGuidance =
                  guidanceId !== undefined &&
                  group.items[itemIndex + 1]?.guidanceId !== guidanceId;

                return (
                  <Fragment key={entry.actionType}>
                    <DropdownMenuItem
                      aria-describedby={guidanceId}
                      disabled={!entry.available}
                      onClick={() => {
                        if (entry.available) {
                          onRunOperation(definition);
                        }
                      }}
                    >
                      {entry.available ? availableLabel : definition.title}
                      {entry.available ? null : (
                        <DropdownMenuShortcut aria-hidden="true">
                          Blocked
                        </DropdownMenuShortcut>
                      )}
                    </DropdownMenuItem>
                    {showGuidance ? (
                      // The base item already dims disabled entries
                      // (data-disabled:opacity-50); no extra muted color, so the
                      // blocked reason stays legible — that's the point of
                      // showing it (#270).
                      <div
                        id={guidanceId}
                        className="mx-2 mb-1.5 flex max-w-64 flex-col gap-0.5 text-xs"
                      >
                        {entry.blockedReason ? (
                          <div>{entry.blockedReason}</div>
                        ) : null}
                        {entry.nextStep ? <div>{entry.nextStep}</div> : null}
                      </div>
                    ) : null}
                  </Fragment>
                );
              })}
            </DropdownMenuGroup>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuSub>
            <DropdownMenuSubTrigger>
              <Pin aria-hidden="true" />
              Pin row action
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup
                value={preferences?.user?.actionId ?? ""}
                onValueChange={(value) => {
                  if (isString(value)) {
                    onPinChange(value === "" ? null : value);
                  }
                }}
              >
                <DropdownMenuRadioItem value="">
                  System default
                </DropdownMenuRadioItem>
                {entries.map((entry) => {
                  if (!Object.hasOwn(OPERATION_DEFINITIONS, entry.actionType)) {
                    return null;
                  }

                  const definition = OPERATION_DEFINITIONS[entry.actionType];

                  return (
                    <DropdownMenuRadioItem
                      key={entry.actionType}
                      value={entry.actionType}
                    >
                      {definition.title}
                    </DropdownMenuRadioItem>
                  );
                })}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
