"use client";

import { PartyViewError } from "@asym/database/hooks";
import type { PartyView } from "@asym/database/types";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@asym/ui/components/shadcn/dropdown-menu";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import { Bookmark, ChevronDown } from "lucide-react";
import { useId, useRef, useState } from "react";
import type { ListViewsState } from "./use-list-views";
import { runDetached } from "../_lib/route-guards";

type Action = "create" | "rename" | "delete";

function ViewChoices({
  views,
  title,
  model,
}: {
  views: PartyView[];
  title: string;
  model: ListViewsState;
}) {
  const { active, query, select } = model;

  if (!views.length) {
    return null;
  }

  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel>{title}</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={active?.id ?? ""}
        onValueChange={(id) => {
          const view = views.find((candidate) => candidate.id === id);

          if (view) {
            select(view);
          }
        }}
      >
        {views.map((view) => (
          <DropdownMenuRadioItem key={view.id} value={view.id} closeOnClick>
            <span className="flex min-w-0 flex-col whitespace-normal wrap-anywhere">
              <span>{view.name}</span>
              {view.id === query.data?.userDefaultViewId ? (
                <span className="text-xs text-muted-foreground">
                  My default
                </span>
              ) : null}
              {view.id === query.data?.tenantDefaultViewId ? (
                <span className="text-xs text-muted-foreground">
                  Chosen for the organization
                </span>
              ) : null}
              {view.definition ? null : (
                <span className="text-xs text-muted-foreground">
                  Unavailable
                </span>
              )}
            </span>
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </DropdownMenuGroup>
  );
}

export function ListViews({ model }: { model: ListViewsState }) {
  const {
    query,
    mutation,
    active,
    changed,
    notice,
    first,
    select,
    definition,
  } = model;

  const [dialog, setDialog] = useState<Action | null>(null);
  const [name, setName] = useState("");
  const [status, setStatus] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const nameId = useId();
  const { data } = query;
  const busy = mutation.isPending;

  if (!data || !active || !first) {
    return (
      <div className="mb-3 flex items-center gap-2 text-sm text-muted-foreground">
        {query.isPending ? (
          <span role="status">Loading views…</span>
        ) : (
          <>
            <span role="status">Couldn’t load views.</span>
            <Button
              variant="outline"
              size="sm"
              disabled={query.isFetching}
              onClick={() => runDetached(query.refetch())}
            >
              Retry views
            </Button>
          </>
        )}
      </div>
    );
  }

  const personal = data.userDefaultViewId === active.id;
  const organization = data.tenantDefaultViewId === active.id;

  const conflict =
    mutation.error instanceof PartyViewError && mutation.error.conflict;

  const error =
    mutation.error instanceof PartyViewError
      ? mutation.error.message
      : "Couldn’t save your changes. Try again.";

  const feedback = mutation.error ? (
    <p role="alert" className="text-sm text-destructive">
      {error}
    </p>
  ) : null;

  const deleting = dialog === "delete";
  const renaming = dialog === "rename" && !conflict;

  const saving = {
    label: conflict ? "Save as new" : "Save",
    title: "Save as new view",
    description:
      "Save the filters, order and columns for yourself. Search text stays in the link.",
  };

  const editing = renaming
    ? {
        label: "Rename",
        title: "Rename view",
        description: "Only you can see this view.",
      }
    : saving;

  const prompt = deleting
    ? {
        label: "Delete",
        title: "Delete view?",
        description: `Delete “${active.name}”? You’ll keep all the records.`,
      }
    : editing;

  function open(action: Action) {
    mutation.reset();
    setStatus("");
    setName(action === "rename" ? (active?.name ?? "") : "");
    setDialog(action);
  }

  function finish(view: PartyView | null) {
    if (view) {
      select(view);
    }

    setDialog(null);
    setStatus("View saved.");
  }

  const save = () => {
    if (deleting) {
      mutation.mutate(
        { action: "delete", id: active.id },
        {
          onSuccess: () => {
            select(first);
            setDialog(null);
            setStatus("View deleted.");
          },
        },
      );
    } else if (renaming) {
      mutation.mutate(
        {
          action: "update",
          id: active.id,
          expectedUpdatedAt: active.updatedAt,
          name,
        },
        {
          onSuccess: () => {
            setDialog(null);
            setStatus("View renamed.");
          },
        },
      );
    } else {
      mutation.mutate(
        { action: "create", name, definition },
        { onSuccess: finish },
      );
    }
  };

  const choose = (action: "organization" | "personal", clear: boolean) => {
    setStatus("");
    mutation.mutate(
      { action, activeViewId: clear ? null : active.id },
      {
        onSuccess: () => {
          if (action === "organization") {
            setStatus(
              clear
                ? "Organization default cleared."
                : "Organization default saved.",
            );
          } else {
            setStatus(
              clear ? "Your default was cleared." : "Your default was saved.",
            );
          }
        },
      },
    );
  };

  return (
    <div
      role="group"
      aria-label="Saved views"
      className="mb-3 flex min-w-0 flex-wrap items-center gap-2"
    >
      <DropdownMenu
        onOpenChange={(shown) => {
          if (shown && !busy) {
            mutation.reset();
            setStatus("");
          }
        }}
      >
        <DropdownMenuTrigger
          render={
            <Button
              variant="outline"
              ref={trigger}
              size="sm"
              disabled={busy}
              className="max-w-full"
              aria-label={`List views: ${active.name}`}
            >
              <Bookmark aria-hidden="true" />
              <span className="truncate">{active.name}</span>
              <ChevronDown aria-hidden="true" />
            </Button>
          }
        />
        <DropdownMenuContent align="start" className="w-72 max-w-full">
          <ViewChoices
            title="Built-in views"
            views={data.views.filter((view) => view.isSystem)}
            model={model}
          />
          <ViewChoices
            title="My views"
            views={data.views.filter((view) => !view.isSystem)}
            model={model}
          />
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={() => open("create")}>
              Save as new
            </DropdownMenuItem>
            {active.isSystem ? null : (
              <DropdownMenuItem onClick={() => open("rename")}>
                Rename
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onClick={() => choose("personal", personal)}>
              {personal ? "Clear my default" : "Make my default"}
            </DropdownMenuItem>
            {data.canManageTenantDefaults && active.isSystem ? (
              <DropdownMenuItem
                className="whitespace-normal"
                onClick={() => choose("organization", organization)}
              >
                {organization
                  ? "Clear organization default"
                  : "Use for everyone who hasn't chosen"}
              </DropdownMenuItem>
            ) : null}
            {active.isSystem ? null : (
              <DropdownMenuItem
                variant="destructive"
                onClick={() => open("delete")}
              >
                Delete
              </DropdownMenuItem>
            )}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {changed ? (
        <>
          <span role="status" className="text-sm text-muted-foreground">
            Changed
          </span>
          {active.isSystem ? null : (
            <Button
              size="sm"
              disabled={busy}
              onClick={() => {
                setStatus("");
                mutation.mutate(
                  {
                    action: "update",
                    id: active.id,
                    expectedUpdatedAt: active.updatedAt,
                    definition,
                  },
                  { onSuccess: finish },
                );
              }}
            >
              Save
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => open("create")}
          >
            Save as new
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              mutation.reset();
              setStatus("");
              select(active);
            }}
          >
            Reset
          </Button>
        </>
      ) : null}
      <span role="status" className="text-sm text-muted-foreground">
        {notice || status}
      </span>
      {dialog ? null : feedback}
      <Dialog
        open={dialog !== null}
        onOpenChange={(shown) => {
          if (!shown && !busy) {
            mutation.reset();
            setDialog(null);
          }
        }}
      >
        <DialogContent
          initialFocus={deleting ? cancel : input}
          finalFocus={trigger}
        >
          <form
            className="flex flex-col gap-4"
            onSubmit={(event) => {
              event.preventDefault();

              if (!busy) {
                save();
              }
            }}
          >
            <DialogHeader>
              <DialogTitle>{prompt.title}</DialogTitle>
              <DialogDescription className="wrap-anywhere">
                {prompt.description}
              </DialogDescription>
            </DialogHeader>
            {deleting ? null : (
              <div className="flex flex-col gap-2">
                <Label htmlFor={nameId}>View name</Label>
                <Input
                  id={nameId}
                  ref={input}
                  required
                  maxLength={80}
                  value={name}
                  disabled={busy}
                  onChange={(event) => setName(event.target.value)}
                />
              </div>
            )}
            {feedback}
            <DialogFooter>
              <Button
                type="button"
                ref={cancel}
                variant="outline"
                disabled={busy}
                onClick={() => {
                  mutation.reset();
                  setDialog(null);
                }}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                variant={deleting ? "destructive" : "default"}
                disabled={busy || (!deleting && !name.trim())}
              >
                {prompt.label}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
