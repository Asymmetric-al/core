"use client";

import { PARTY_KIND_LIMIT, partyOrgTypeSchema } from "@asym/database/types";
import type { PartyListRow } from "@asym/database/types";
import {
  createDataGridSelectionColumn,
  DataGridSelectionBar,
  useDataGridPanelShowsCards,
} from "@asym/ui/components/data-grid-panel";
import type {
  DataGridColumnDef,
  DataGridTableOf,
} from "@asym/ui/components/data-grid-panel";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Button } from "@asym/ui/components/shadcn/button";
import { Checkbox } from "@asym/ui/components/shadcn/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import { Label } from "@asym/ui/components/shadcn/label";
import { ScrollArea } from "@asym/ui/components/shadcn/scroll-area";
import { ChevronDown } from "lucide-react";
import { createContext, use, useEffect, useRef, useState } from "react";
import type { Context } from "react";
import { runDetached } from "../_lib/route-guards";
import { describeKind } from "./use-kind-selection";
import type { KindSelection, Choice, Question } from "./use-kind-selection";
import { toCrmLabel } from "./crm-display";

function KindSelectAllHeader({
  table,
}: {
  table: DataGridTableOf<PartyListRow>;
}) {
  const selection = use(KindContext);
  const loaded = table.options.data.length;

  return (
    <div className="flex items-center">
      <Checkbox
        checked={selection?.first.checked ?? false}
        indeterminate={selection?.first.partial ?? false}
        disabled={!selection || loaded === 0}
        onCheckedChange={() => selection?.first.toggle()}
        aria-label={
          loaded > PARTY_KIND_LIMIT
            ? `Select first ${PARTY_KIND_LIMIT}`
            : "Select all"
        }
      />
    </div>
  );
}

export const kindColumn: DataGridColumnDef<PartyListRow> = {
  ...createDataGridSelectionColumn<PartyListRow>({
    getRowLabel: (row) => row.displayName,
  }),
  id: "select",
  header: ({ table }) => <KindSelectAllHeader table={table} />,
};

export const KindContext: Context<KindSelection | null> =
  createContext<KindSelection | null>(null);

export function KindCardCheckbox({
  row,
  onChange,
}: {
  row: PartyListRow;
  onChange: (checked: boolean) => void;
}) {
  const selection = use(KindContext);

  return selection && row.kind === null ? (
    <Checkbox
      expandTouchTarget
      checked={Boolean(selection.selected[row.id])}
      disabled={selection.full && !selection.selected[row.id]}
      aria-label={`Select ${row.displayName}`}
      onCheckedChange={onChange}
      onClick={(event) => event.stopPropagation()}
    />
  ) : null;
}

export function KindSelectAll({
  table,
}: {
  table: DataGridTableOf<PartyListRow>;
}) {
  const selection = use(KindContext);
  const cards = useDataGridPanelShowsCards();
  const loaded = table.options.data.length;

  if (!selection || !loaded) {
    return null;
  }

  return (
    <>
      {cards ? (
        <Label>
          <Checkbox
            expandTouchTarget
            checked={selection.first.checked}
            indeterminate={selection.first.partial}
            onCheckedChange={selection.first.toggle}
          />
          {loaded > PARTY_KIND_LIMIT
            ? `Select first ${PARTY_KIND_LIMIT}`
            : "Select all"}
        </Label>
      ) : null}
      {loaded > PARTY_KIND_LIMIT ? (
        <span className="text-sm text-muted-foreground">
          {cards
            ? `Select up to ${PARTY_KIND_LIMIT} records at a time.`
            : `Select up to ${PARTY_KIND_LIMIT} records at a time. The box at the top selects the first ${PARTY_KIND_LIMIT} in the list.`}
        </span>
      ) : null}
    </>
  );
}

function OrganizationChoices({ choose }: { choose: (choice: Choice) => void }) {
  return (
    <>
      {partyOrgTypeSchema.options
        .filter((type) => type !== "church")
        .map((type) => (
          <DropdownMenuItem key={type} onClick={() => choose(type)}>
            {type === "daf_sponsor"
              ? "Donor-advised fund sponsor"
              : toCrmLabel(type)}
          </DropdownMenuItem>
        ))}
      <DropdownMenuItem onClick={() => choose(null)}>
        Type not known
      </DropdownMenuItem>
    </>
  );
}

export function KindRowActions({ row }: { row: PartyListRow }) {
  const selection = use(KindContext);

  if (!selection || row.kind !== null) {
    return null;
  }

  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem onClick={() => selection.ask("person", row)}>
        Mark as a person
      </DropdownMenuItem>
      <DropdownMenuItem onClick={() => selection.ask("church", row)}>
        Mark as a church
      </DropdownMenuItem>
      <DropdownMenuSub>
        <DropdownMenuSubTrigger>Mark as an organization</DropdownMenuSubTrigger>
        <DropdownMenuSubContent>
          <OrganizationChoices choose={(type) => selection.ask(type, row)} />
        </DropdownMenuSubContent>
      </DropdownMenuSub>
    </>
  );
}

export function KindActions({
  selection,
  onRefresh,
  refreshing = false,
}: {
  selection: KindSelection;
  onRefresh: () => Promise<void> | void;
  refreshing?: boolean;
}) {
  const {
    count,
    select,
    ask,
    question,
    pending,
    feedback,
    focusResult,
    cancel,
    confirm,
  } = selection;

  const [shown, setShown] = useState<Question | undefined>(question);

  if (question && shown !== question) {
    setShown(question);
  }

  const notice = useRef<HTMLDivElement>(null);
  const announce = useStatusAnnouncer();

  useEffect(() => {
    announce("");

    if (feedback?.summary) {
      announce(feedback.summary);
    }
  }, [announce, feedback]);

  const active = question ?? shown;
  const size = active?.rows.length ?? 0;
  const kind = active ? describeKind(active.choice, size) : "";

  const confirmLabel =
    size === 1 ? `Mark as ${kind}` : `Mark ${size} as ${kind}`;

  const singleName =
    size === 1
      ? [
          ...new Intl.Segmenter().segment(
            (active?.rows[0]?.displayName ?? "").trim(),
          ),
        ]
          .slice(0, 200)
          .map(({ segment }) => segment)
          .join("")
      : "";

  return (
    <>
      {feedback ? (
        <div className="mx-4 rounded-lg border text-sm">
          <ScrollArea
            viewportProps={{
              ref: notice,
              role: "region",
              "aria-label": "Record kind results",
              tabIndex: 0,
              className: "max-h-44 rounded-lg p-3",
            }}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-medium">{feedback.summary}</p>
              {feedback.refreshable ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={refreshing}
                  focusableWhenDisabled
                  onClick={() => runDetached(Promise.resolve(onRefresh()))}
                >
                  Refresh the list
                </Button>
              ) : null}
            </div>
            {feedback.refused.length ? (
              <ul className="mt-1 space-y-1">
                {feedback.refused.map(({ id, name, reason }) => (
                  <li key={id} className="wrap-anywhere">
                    <span className="font-medium">{name}</span> — {reason}
                  </li>
                ))}
              </ul>
            ) : null}
          </ScrollArea>
        </div>
      ) : null}
      <DataGridSelectionBar
        count={count}
        noun="record"
        onClear={() => select({})}
      >
        <div className="contents">
          <span className="text-sm">Mark as</span>
          <Button
            variant="outline"
            size="sm"
            aria-label="Mark as people"
            onClick={() => ask("person")}
          >
            People
          </Button>
          <Button
            variant="outline"
            size="sm"
            aria-label="Mark as churches"
            onClick={() => ask("church")}
          >
            Churches
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  variant="outline"
                  size="sm"
                  aria-label="Mark as organizations"
                >
                  Organizations <ChevronDown aria-hidden="true" />
                </Button>
              }
            />
            <DropdownMenuContent align="end">
              <OrganizationChoices choose={ask} />
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </DataGridSelectionBar>
      <AlertDialog
        open={Boolean(question)}
        onOpenChange={(open) => {
          if (!open && !pending) {
            cancel();
          }
        }}
        onOpenChangeComplete={(open) => {
          if (!open) {
            setShown(undefined);
          }
        }}
      >
        <AlertDialogContent
          scrollable
          finalFocus={() => (focusResult ? (notice.current ?? true) : true)}
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="w-full">
              {size === 1 && singleName ? (
                <span className="block w-0 min-w-full">
                  Mark{" "}
                  <span className="inline-block max-w-full truncate align-bottom">
                    {singleName}
                  </span>{" "}
                  as {kind}?
                </span>
              ) : (
                `Mark ${size} ${size === 1 ? "record" : "records"} as ${kind}?`
              )}
            </AlertDialogTitle>
            <AlertDialogDescription>
              This can&apos;t be changed later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
            <Button
              onClick={confirm}
              disabled={pending}
              size={active?.choice === "daf_sponsor" ? "multiline" : "default"}
            >
              {pending ? "Saving…" : confirmLabel}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
