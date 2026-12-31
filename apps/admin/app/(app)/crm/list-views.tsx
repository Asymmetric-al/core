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
import { useEffect, useId, useRef, useState } from "react";
import { sameId, samePartyDefinition } from "./list-address";
import type { ListViewsState } from "./use-list-views";
import { runDetached } from "../_lib/route-guards";

type Action = "create" | "rename" | "delete";

function dialogPrompt(action: Action | null, viewName: string) {
  if (action === "delete") {
    return {
      label: "Delete",
      title: "Delete view?",
      description: `Delete “${viewName}”? You’ll keep all the records.`,
    };
  }

  if (action === "rename") {
    return {
      label: "Rename",
      title: "Rename view",
      description: "Only you can see this view.",
    };
  }

  return {
    label: "Save",
    title: "Save as new view",
    description:
      "Save the filters, order and columns for yourself. Search text stays in the link.",
  };
}

function defaultText(action: "organization" | "personal", clear: boolean) {
  if (action === "organization") {
    return clear
      ? "Organization default cleared."
      : "Organization default saved.";
  }

  return clear ? "Your default was cleared." : "Your default was saved.";
}

function ViewChoices({
  views,
  title,
  model,
  scrollable = false,
}: {
  views: PartyView[];
  title: string;
  model: ListViewsState;
  scrollable?: boolean;
}) {
  const { chosen, query, select } = model;

  if (!views.length) {
    return null;
  }

  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel>{title}</DropdownMenuLabel>
      <div className={scrollable ? "max-h-56 overflow-y-auto" : undefined}>
        <DropdownMenuRadioGroup
          value={chosen?.id ?? ""}
          onValueChange={(id: string) => {
            const view = views.find((candidate) => sameId(candidate.id, id));

            if (view) {
              select(view);
            }
          }}
        >
          {views.map((view) => (
            <DropdownMenuRadioItem key={view.id} value={view.id} closeOnClick>
              <span className="flex min-w-0 max-w-60 flex-col whitespace-normal wrap-anywhere">
                <span dir="auto">{view.name}</span>
                {sameId(view.id, query.data?.userDefaultViewId) ? (
                  <span className="text-xs text-muted-foreground">
                    My default
                  </span>
                ) : null}
                {sameId(view.id, query.data?.tenantDefaultViewId) ? (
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
      </div>
    </DropdownMenuGroup>
  );
}

export function ListViews({ model }: { model: ListViewsState }) {
  const {
    query,
    mutation,
    readCached,
    chosen,
    shown,
    changed,
    notice,
    fromLink,
    loadError,
    first,
    openView,
    clearEdited,
    select,
    defaultAfterDelete,
    definition,
    state,
    stateKey,
  } = model;

  const [opened, setDialog] = useState<{
    action: Action;
    viewId: string | undefined;
  } | null>(null);

  const dialog = opened?.action ?? null;

  if (opened && opened.viewId !== chosen?.id) {
    setDialog(null);
  }

  const [conflicted, setConflicted] = useState(false);
  const [name, setName] = useState("");

  const [status, setStatus] = useState<{
    text: string;
    pending: boolean;
  } | null>(null);

  const [lastKey, setLastKey] = useState(stateKey);
  const trigger = useRef<HTMLButtonElement>(null);
  const saving = useRef(false);
  const saveFocused = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const focusTriggerOnLoad = useRef(false);

  const latest = useRef({
    search: state.search,
    definition,
    viewId: chosen?.id,
  });

  const nameId = useId();
  const { data } = query;
  const busy = mutation.isPending;
  const canEditOwn = Boolean(chosen && !chosen.isSystem && chosen.definition);
  const showSave = changed && canEditOwn;
  const failedAt = useRef<string | null>(null);
  const { isError, reset } = mutation;

  useEffect(() => {
    if (!isError) {
      failedAt.current = null;
    } else if (failedAt.current === null) {
      failedAt.current = stateKey;
    } else if (failedAt.current !== stateKey) {
      reset();
    }
  }, [isError, reset, stateKey]);

  useEffect(() => {
    if (!busy) {
      saving.current = false;
    }
  }, [busy]);

  useEffect(() => {
    if (!showSave && saveFocused.current) {
      saveFocused.current = false;

      if (document.activeElement === document.body) {
        trigger.current?.focus();
      }
    }
  }, [showSave]);

  useEffect(() => {
    latest.current = { search: state.search, definition, viewId: chosen?.id };
  }, [state.search, definition, chosen?.id]);

  useEffect(() => {
    if (data && shown && focusTriggerOnLoad.current) {
      focusTriggerOnLoad.current = false;

      if (document.activeElement === document.body) {
        trigger.current?.focus();
      }
    }
  }, [data, shown]);

  if (lastKey !== stateKey) {
    setLastKey(stateKey);

    if (status?.pending) {
      setStatus({ text: status.text, pending: false });
    } else if (status) {
      setStatus(null);
    }
  }

  if (!data || !shown || !first) {
    return (
      <div className="mb-3 flex min-h-8 items-center gap-2 text-sm text-muted-foreground pointer-coarse:min-h-11">
        <span role="status">
          {query.isPending ? "Loading views…" : loadError}
        </span>
        {query.errorUpdateCount > 0 ? (
          <Button
            variant="outline"
            size="sm"
            disabled={query.isFetching}
            focusableWhenDisabled
            onClick={() => {
              focusTriggerOnLoad.current = true;
              runDetached(query.refetch());
            }}
          >
            Retry views
          </Button>
        ) : null}
      </div>
    );
  }

  const canDeleteOwn = Boolean(chosen && !chosen.isSystem);
  const defaultTarget = chosen && !chosen.definition ? null : (chosen ?? shown);

  const personal = Boolean(
    defaultTarget && sameId(data.userDefaultViewId, defaultTarget.id),
  );

  const organization = Boolean(
    defaultTarget && sameId(data.tenantDefaultViewId, defaultTarget.id),
  );

  const dialogMutation =
    mutation.variables?.action === "create" ||
    mutation.variables?.action === "delete" ||
    (mutation.variables?.action === "update" &&
      mutation.variables.name !== undefined);

  const feedback = mutation.error ? (
    <p role="alert" className="text-sm text-destructive">
      {mutation.error instanceof PartyViewError
        ? mutation.error.message
        : "Couldn't save your changes. Try again."}
    </p>
  ) : null;

  const visibleStatus =
    status && !(status.text === "View saved." && changed) ? status.text : "";

  const deleting = dialog === "delete";
  const renaming = dialog === "rename";
  const prompt = dialogPrompt(dialog, chosen?.name ?? shown.name);

  function open(action: Action) {
    mutation.reset();
    setConflicted(false);
    setStatus(null);
    setName(action === "rename" ? (chosen?.name ?? "") : "");
    setDialog({ action, viewId: chosen?.id });
  }

  function close() {
    mutation.reset();
    setConflicted(false);
    setDialog(null);
  }

  function gone(error: Error, id: string) {
    return (
      error instanceof PartyViewError &&
      error.conflict &&
      !(readCached()?.views.some((view) => sameId(view.id, id)) ?? true)
    );
  }

  function finish(text: string, pending = false) {
    setConflicted(false);
    setDialog(null);
    setStatus({ text, pending });
  }

  function createView() {
    if (busy || !name.trim()) {
      return;
    }

    const address = window.location.href;

    mutation.mutate(
      { action: "create", name, definition },
      {
        onSuccess: (saved) => {
          if (saved?.definition && window.location.href === address) {
            openView(saved);
            finish("View saved.", true);
          } else {
            close();
          }
        },
      },
    );
  }

  function submit() {
    if (busy || (!deleting && !name.trim())) {
      return;
    }

    if (deleting) {
      if (!chosen) {
        return;
      }

      mutation.mutate(
        { action: "delete", id: chosen.id },
        {
          onSuccess: () => {
            const target = defaultAfterDelete();

            if (target) {
              select(target, latest.current.search);
              finish("View deleted.", true);
            } else {
              close();
            }
          },
        },
      );

      return;
    }

    if (renaming) {
      if (!chosen?.definition) {
        return;
      }

      const targetId = chosen.id;

      mutation.mutate(
        {
          action: "update",
          id: targetId,
          expectedUpdatedAt: chosen.updatedAt,
          name,
        },
        {
          onSuccess: () => finish("View renamed."),
          onError: (error) => {
            if (gone(error, targetId)) {
              close();
            } else if (error instanceof PartyViewError && error.conflict) {
              setConflicted(true);
            }
          },
        },
      );

      return;
    }

    createView();
  }

  function saveInline() {
    if (!chosen?.definition || busy || saving.current) {
      return;
    }

    const targetId = chosen.id;
    saving.current = true;
    setStatus(null);

    function savedIfCurrent(view: PartyView | null | undefined) {
      if (
        !view?.definition ||
        !sameId(latest.current.viewId, targetId) ||
        !samePartyDefinition(latest.current.definition, view.definition)
      ) {
        return false;
      }

      clearEdited();
      setStatus({ text: "View saved.", pending: false });

      return true;
    }

    mutation.mutate(
      {
        action: "update",
        id: targetId,
        expectedUpdatedAt: chosen.updatedAt,
        definition,
      },
      {
        onSuccess: (saved) => {
          savedIfCurrent(saved);
        },
        onError: (error) => {
          if (error instanceof PartyViewError && error.conflict) {
            const current = readCached()?.views.find((view) =>
              sameId(view.id, targetId),
            );

            if (gone(error, targetId) || savedIfCurrent(current)) {
              mutation.reset();
            }
          }
        },
        onSettled: () => {
          saving.current = false;
        },
      },
    );
  }

  function choose(
    action: "organization" | "personal",
    clear: boolean,
    targetId: string,
  ) {
    setStatus(null);
    mutation.mutate(
      { action, activeViewId: clear ? null : targetId },
      {
        onSuccess: () =>
          setStatus({ text: defaultText(action, clear), pending: false }),
        onError: (error) => {
          if (gone(error, targetId)) {
            mutation.reset();
          }
        },
      },
    );
  }

  return (
    <div
      role="group"
      aria-label="Saved views"
      className="mb-3 flex min-w-0 flex-wrap items-center gap-2"
    >
      <DropdownMenu
        onOpenChange={(openMenu) => {
          if (openMenu && !busy) {
            mutation.reset();
            setStatus(null);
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
              focusableWhenDisabled
              className="max-w-full"
              aria-label={`List views: ${shown.name}`}
            >
              <Bookmark aria-hidden="true" />
              <span dir="auto" className="truncate">
                {shown.name}
              </span>
              <ChevronDown aria-hidden="true" />
            </Button>
          }
        />
        <DropdownMenuContent align="start" className="max-w-full">
          <ViewChoices
            title="Built-in views"
            views={data.views.filter((view) => view.isSystem)}
            model={model}
          />
          <ViewChoices
            title="My views"
            views={data.views.filter((view) => !view.isSystem)}
            model={model}
            scrollable
          />
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={() => open("create")}>
              Save as new
            </DropdownMenuItem>
            {canEditOwn ? (
              <DropdownMenuItem onClick={() => open("rename")}>
                Rename
              </DropdownMenuItem>
            ) : null}
            {defaultTarget ? (
              <DropdownMenuItem
                onClick={() => choose("personal", personal, defaultTarget.id)}
              >
                {personal ? "Clear my default" : "Make my default"}
              </DropdownMenuItem>
            ) : null}
            {data.canManageTenantDefaults && defaultTarget?.isSystem ? (
              <DropdownMenuItem
                onClick={() =>
                  choose("organization", organization, defaultTarget.id)
                }
              >
                {organization
                  ? "Clear organization default"
                  : "Use for everyone who hasn't chosen"}
              </DropdownMenuItem>
            ) : null}
            {canDeleteOwn ? (
              <DropdownMenuItem
                variant="destructive"
                onClick={() => open("delete")}
              >
                Delete
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {changed ? (
        <span role="status" className="text-sm text-muted-foreground">
          Changed
        </span>
      ) : null}
      {model.linkEdits && canEditOwn ? (
        <span role="status" className="text-sm text-muted-foreground">
          Showing unsaved changes from the link. Save replaces what&apos;s in{" "}
          {chosen?.name} now.
        </span>
      ) : null}
      {showSave ? (
        <Button
          onFocus={() => {
            saveFocused.current = true;
          }}
          onBlur={() => {
            saveFocused.current = false;
          }}
          size="sm"
          disabled={busy}
          focusableWhenDisabled
          onClick={saveInline}
        >
          Save
        </Button>
      ) : null}
      {changed || fromLink ? (
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          focusableWhenDisabled
          onClick={() => open("create")}
        >
          Save as new
        </Button>
      ) : null}
      {changed ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          focusableWhenDisabled
          onClick={() => {
            mutation.reset();
            setStatus(null);
            select(shown);
            trigger.current?.focus();
          }}
        >
          Reset
        </Button>
      ) : null}
      {notice ? (
        <span role="status" className="text-sm text-muted-foreground">
          {notice}
        </span>
      ) : null}
      {visibleStatus ? (
        <span role="status" className="text-sm text-muted-foreground">
          {visibleStatus}
        </span>
      ) : null}
      {dialogMutation ? null : feedback}
      <Dialog
        open={dialog !== null}
        onOpenChange={(openDialog) => {
          if (!openDialog && !busy) {
            close();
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
              submit();
            }}
          >
            <DialogHeader>
              <DialogTitle>{prompt.title}</DialogTitle>
              <DialogDescription>
                <span className="wrap-anywhere">{prompt.description}</span>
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
                  readOnly={busy}
                  onChange={(event) => {
                    if (!busy) {
                      setName(event.target.value);
                    }
                  }}
                />
              </div>
            )}
            {dialogMutation ? feedback : null}
            <DialogFooter>
              <Button
                type="button"
                ref={cancel}
                variant="outline"
                disabled={busy}
                focusableWhenDisabled
                onClick={close}
              >
                Cancel
              </Button>
              {renaming && conflicted ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy || !name.trim()}
                  focusableWhenDisabled
                  onClick={createView}
                >
                  Save as new
                </Button>
              ) : null}
              <Button
                type="button"
                variant={deleting ? "destructive" : "default"}
                disabled={busy || (!deleting && !name.trim())}
                focusableWhenDisabled
                onClick={submit}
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
