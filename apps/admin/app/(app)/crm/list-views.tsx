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

interface Outcome {
  text: string;
  key: string;
  seen: boolean;
  hideIfChanged: boolean;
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

  const items = (
    <DropdownMenuRadioGroup
      value={chosen?.id ?? ""}
      onValueChange={(id) => {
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
              <span className="text-xs text-muted-foreground">My default</span>
            ) : null}
            {sameId(view.id, query.data?.tenantDefaultViewId) ? (
              <span className="text-xs text-muted-foreground">
                Chosen for the organization
              </span>
            ) : null}
            {view.definition ? null : (
              <span className="text-xs text-muted-foreground">Unavailable</span>
            )}
          </span>
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );

  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel>{title}</DropdownMenuLabel>
      {scrollable ? (
        <div className="max-h-56 overflow-y-auto">{items}</div>
      ) : (
        items
      )}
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
    first,
    openView,
    select,
    defaultAfterDelete,
    definition,
    state,
    stateKey,
    stateKeyForView,
  } = model;

  const [dialog, setDialog] = useState<Action | null>(null);
  const [conflicted, setConflicted] = useState(false);
  const [name, setName] = useState("");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const focusTriggerOnLoad = useRef(false);
  const latest = useRef({ stateKey, search: state.search, definition });
  const nameId = useId();
  const { data } = query;
  const busy = mutation.isPending;

  useEffect(() => {
    latest.current = { stateKey, search: state.search, definition };
  }, [stateKey, state.search, definition]);

  useEffect(() => {
    if (data && shown && focusTriggerOnLoad.current) {
      focusTriggerOnLoad.current = false;
      trigger.current?.focus();
    }
  }, [data, shown]);

  if (
    outcome &&
    !outcome.seen &&
    outcome.key === stateKey &&
    !(outcome.hideIfChanged && changed)
  ) {
    setOutcome({ ...outcome, seen: true });
  } else if (
    outcome &&
    outcome.seen &&
    (outcome.key !== stateKey || (outcome.hideIfChanged && changed))
  ) {
    setOutcome(null);
  }

  if (!data || !shown || !first) {
    return (
      <div className="mb-3 flex items-center gap-2 text-sm text-muted-foreground">
        {query.isPending ? (
          <span role="status">Loading views…</span>
        ) : (
          <>
            <span role="status">Couldn&apos;t load views.</span>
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
          </>
        )}
      </div>
    );
  }

  const unusable = Boolean(chosen && chosen.definition === null);
  const canEditOwn = Boolean(chosen && !chosen.isSystem && chosen.definition);
  const canDeleteOwn = Boolean(chosen && !chosen.isSystem);
  const defaultTarget = unusable ? null : (chosen ?? shown);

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

  const errorText =
    mutation.error instanceof PartyViewError
      ? mutation.error.message
      : "Couldn't save your changes. Try again.";

  const feedback = mutation.error ? (
    <p role="alert" className="text-sm text-destructive">
      {errorText}
    </p>
  ) : null;

  const visibleOutcome =
    outcome && outcome.key === stateKey && !(outcome.hideIfChanged && changed)
      ? outcome.text
      : "";

  const deleting = dialog === "delete";
  const renaming = dialog === "rename";

  const prompt = (() => {
    if (deleting) {
      return {
        label: "Delete",
        title: "Delete view?",
        description: `Delete “${chosen?.name ?? shown.name}”? You’ll keep all the records.`,
      };
    }

    if (renaming) {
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
  })();

  function open(action: Action) {
    mutation.reset();
    setConflicted(false);
    setOutcome(null);
    setName(action === "rename" ? (chosen?.name ?? "") : "");
    setDialog(action);
  }

  function close() {
    mutation.reset();
    setConflicted(false);
    setDialog(null);
  }

  function stillExists(id: string) {
    return readCached()?.views.some((view) => sameId(view.id, id)) ?? true;
  }

  function createView() {
    if (busy || !name.trim()) {
      return;
    }

    mutation.mutate(
      { action: "create", name, definition },
      {
        onSuccess: (saved) => {
          setConflicted(false);
          setDialog(null);

          if (saved) {
            openView(saved.id);

            if (saved.definition) {
              const key = stateKeyForView(saved, latest.current.search);

              setOutcome({
                text: "View saved.",
                key,
                seen: key === latest.current.stateKey,
                hideIfChanged: true,
              });
            }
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
            setConflicted(false);
            setDialog(null);

            if (target) {
              select(target, latest.current.search);
              setOutcome({
                text: "View deleted.",
                key: stateKeyForView(target, latest.current.search),
                seen: false,
                hideIfChanged: false,
              });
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
          onSuccess: () => {
            setConflicted(false);
            setDialog(null);
            setOutcome({
              text: "View renamed.",
              key: latest.current.stateKey,
              seen: true,
              hideIfChanged: false,
            });
          },
          onError: (error) => {
            if (error instanceof PartyViewError && error.conflict) {
              if (stillExists(targetId)) {
                setConflicted(true);
              } else {
                close();
              }
            }
          },
        },
      );

      return;
    }

    createView();
  }

  function saveInline() {
    if (!chosen?.definition || busy) {
      return;
    }

    const targetId = chosen.id;
    setOutcome(null);
    mutation.mutate(
      {
        action: "update",
        id: targetId,
        expectedUpdatedAt: chosen.updatedAt,
        definition,
      },
      {
        onSuccess: (saved) => {
          const matchesLive =
            saved?.definition !== null &&
            saved?.definition !== undefined &&
            samePartyDefinition(latest.current.definition, saved.definition);

          if (matchesLive) {
            setOutcome({
              text: "View saved.",
              key: latest.current.stateKey,
              seen: false,
              hideIfChanged: true,
            });

            if (document.activeElement === saveButton.current) {
              trigger.current?.focus();
            }
          }
        },
        onError: (error) => {
          if (
            error instanceof PartyViewError &&
            error.conflict &&
            !stillExists(targetId)
          ) {
            mutation.reset();

            if (document.activeElement === saveButton.current) {
              trigger.current?.focus();
            }
          }
        },
      },
    );
  }

  function choose(
    action: "organization" | "personal",
    clear: boolean,
    targetId: string,
  ) {
    setOutcome(null);
    mutation.mutate(
      { action, activeViewId: clear ? null : targetId },
      {
        onSuccess: () => {
          let text: string;

          if (action === "organization") {
            text = clear
              ? "Organization default cleared."
              : "Organization default saved.";
          } else {
            text = clear
              ? "Your default was cleared."
              : "Your default was saved.";
          }

          setOutcome({
            text,
            key: latest.current.stateKey,
            seen: true,
            hideIfChanged: false,
          });
        },
        onError: (error) => {
          if (
            error instanceof PartyViewError &&
            error.conflict &&
            !stillExists(targetId)
          ) {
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
            setOutcome(null);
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
        <>
          <span role="status" className="text-sm text-muted-foreground">
            Changed
          </span>
          {canEditOwn ? (
            <Button
              ref={saveButton}
              size="sm"
              disabled={busy}
              focusableWhenDisabled
              onClick={saveInline}
            >
              Save
            </Button>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            focusableWhenDisabled
            onClick={() => open("create")}
          >
            Save as new
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            focusableWhenDisabled
            onClick={() => {
              mutation.reset();
              setOutcome(null);
              select(shown);
              trigger.current?.focus();
            }}
          >
            Reset
          </Button>
        </>
      ) : null}
      {!changed && fromLink ? (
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
      {notice ? (
        <span role="status" className="text-sm text-muted-foreground">
          {notice}
        </span>
      ) : null}
      {visibleOutcome ? (
        <span role="status" className="text-sm text-muted-foreground">
          {visibleOutcome}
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
