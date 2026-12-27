"use client";

import { TenantLink as Link } from "@asym/auth/tenant-navigation";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@asym/ui/components/shadcn/alert-dialog";
import { Badge } from "@asym/ui/components/shadcn/badge";
import { Button } from "@asym/ui/components/shadcn/button";
import { Field, FieldLabel } from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@asym/ui/components/shadcn/item";
import { Skeleton } from "@asym/ui/components/shadcn/skeleton";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";

import { isUnknownOutcome } from "../route-answer";
import {
  nameOf,
  useSetUpdateReader,
  useUpdateReaders,
} from "./update-readers-api";
import type { UpdateReader } from "./update-readers-api";

const TYPING_SETTLES_MS = 300;

function useSettled(value: string) {
  const [settled, setSettled] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), TYPING_SETTLES_MS);

    return () => clearTimeout(timer);
  }, [value]);

  return settled;
}

function ReaderRow({
  reader,
  disabled,
  onChange,
}: {
  reader: UpdateReader;
  disabled: boolean;
  onChange: () => void;
}) {
  const removed = reader.state === "removed";
  const action = removed ? "Let back in" : "Remove";

  return (
    <Item variant="outline" size="sm" tabIndex={-1}>
      <ItemContent className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 wrap-anywhere">
            <ItemTitle>
              <Link
                href={`/crm?donor=${encodeURIComponent(reader.donorId)}`}
                className="rounded-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
              >
                {nameOf(reader)}
              </Link>
            </ItemTitle>
          </div>
          {removed ? <Badge variant="outline">Removed</Badge> : null}
        </div>
        {reader.hasSignIn ? null : (
          <ItemDescription>No sign-in yet</ItemDescription>
        )}
      </ItemContent>
      <ItemActions>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-label={`${action} ${nameOf(reader)}`}
          disabled={disabled}
          focusableWhenDisabled
          onClick={onChange}
        >
          {action}
        </Button>
      </ItemActions>
    </Item>
  );
}

function ReaderRowSkeleton() {
  return (
    <Item variant="outline" size="sm">
      <ItemContent className="min-w-0">
        <Skeleton className="h-4 w-32 max-w-full" />
      </ItemContent>
      <ItemActions>
        <Skeleton className="h-8 w-20" />
      </ItemActions>
    </Item>
  );
}

function RemoveDialog({
  open: isOpen,
  reader,
  workerName,
  isSaving,
  error,
  onRemove,
  onClose,
}: {
  open: boolean;
  reader: UpdateReader | null;
  workerName: string;
  isSaving: boolean;
  error: string | null;
  onRemove: (reader: UpdateReader) => void;
  onClose: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  return (
    <AlertDialog
      open={isOpen}
      onOpenChange={(open, details) => {
        if (open) {
          return;
        }

        if (isSaving) {
          details.cancel();

          return;
        }

        onClose();
      }}
    >
      <AlertDialogContent initialFocus={cancelRef}>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {`Remove ${reader ? nameOf(reader) : ""} from ${workerName}’s partners-only updates?`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            Their account won’t be able to read them, even after a gift to this
            worker. They can still read public updates, and you can let them
            back in at any time.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel ref={cancelRef} disabled={isSaving}>
            Cancel
          </AlertDialogCancel>
          <Button
            type="button"
            variant="destructive"
            disabled={isSaving}
            focusableWhenDisabled
            onClick={() => {
              if (reader) {
                onRemove(reader);
              }
            }}
          >
            {isSaving ? "Removing…" : "Remove"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function UpdateReaders({
  assignmentId,
  workerName,
}: {
  assignmentId: string;
  workerName: string;
}) {
  const id = useId();
  const [typed, setTyped] = useState("");
  const search = useSettled(typed.trim());
  const list = useUpdateReaders(assignmentId, search);
  const write = useSetUpdateReader(assignmentId);
  const [asked, setAsked] = useState<UpdateReader | null>(null);
  const [isAsking, setIsAsking] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement | null>(null);
  const items = useRef<HTMLDivElement | null>(null);
  const firstNew = useRef<number | null>(null);
  const changed = useRef<string | null>(null);

  const readers = list.data?.pages.flatMap((page) => page.readers) ?? [];
  const shown = readers.length;

  useEffect(() => {
    if (firstNew.current === null || firstNew.current >= shown) {
      return;
    }

    const added = items.current?.children.item(firstNew.current);
    firstNew.current = null;

    if (added instanceof HTMLElement) {
      added.focus();
    }
  }, [shown]);

  useEffect(() => {
    const isListed = list.data?.pages.some((page) =>
      page.readers.some(({ donorId }) => donorId === changed.current),
    );

    if (changed.current === null || isListed) {
      return;
    }

    changed.current = null;

    if (document.activeElement === document.body) {
      heading.current?.focus();
    }
  }, [list.data]);

  const save = async (reader: UpdateReader, removed: boolean) => {
    if (write.isPending) {
      return;
    }

    setRefusal(null);
    setNotice(null);
    changed.current = reader.donorId;

    try {
      await write.mutateAsync({ donorId: reader.donorId, removed });
      setIsAsking(false);
      toast.success(
        removed
          ? `${nameOf(reader)} is removed from ${workerName}’s partners-only updates`
          : `${nameOf(reader)} is no longer removed`,
      );
    } catch (error) {
      if (isUnknownOutcome(error)) {
        setIsAsking(false);
        setNotice(
          `Core couldn’t confirm the change for ${nameOf(reader)}. Check this list before you try again.`,
        );
      } else {
        const message = error instanceof Error ? error.message : String(error);

        if (removed) {
          setRefusal(message);
        } else {
          setNotice(message);
        }
      }
    }
  };

  let status = `${shown} ${shown === 1 ? "person" : "people"} shown`;

  if (list.isPending) {
    status = "Loading who can read them…";
  } else if (shown === 0) {
    status = search
      ? "Nobody in this list has that name."
      : "Nobody is in this list yet.";
  }

  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h2
        ref={heading}
        id={id}
        tabIndex={-1}
        className="text-sm font-medium outline-none"
      >
        Who can read partners-only updates
      </h2>
      <p className="text-sm text-muted-foreground">
        People who gave to this worker and approved followers can read them.
        Anyone with a restricted record isn’t listed. Someone who only gave
        anonymously is listed for finance staff and administrators only.
      </p>
      <div className="sm:max-w-sm">
        <Field>
          <FieldLabel htmlFor={`${id}-search`}>Find a person</FieldLabel>
          <Input
            id={`${id}-search`}
            type="search"
            autoComplete="off"
            maxLength={200}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
        </Field>
      </div>
      {notice ? (
        <p role="alert" className="text-sm text-destructive">
          {notice}
        </p>
      ) : null}
      {list.isError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          <span>{list.error.message}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              list.refetch().catch(globalThis.reportError);
            }}
          >
            Try again
          </Button>
        </div>
      ) : null}
      {list.isError && !list.data ? null : (
        <p role="status" className="text-sm text-muted-foreground">
          {status}
        </p>
      )}
      {list.isPending ? (
        <ItemGroup aria-hidden="true" className="gap-2">
          <ReaderRowSkeleton />
          <ReaderRowSkeleton />
        </ItemGroup>
      ) : null}
      {shown > 0 ? (
        <ItemGroup
          ref={items}
          aria-labelledby={id}
          aria-busy={list.isPlaceholderData}
          className="gap-2"
        >
          {readers.map((reader) => (
            <ReaderRow
              key={reader.donorId}
              reader={reader}
              disabled={write.isPending}
              onChange={() => {
                if (reader.state === "removed") {
                  save(reader, false).catch(globalThis.reportError);
                } else {
                  setRefusal(null);
                  setAsked(reader);
                  setIsAsking(true);
                }
              }}
            />
          ))}
        </ItemGroup>
      ) : null}
      {list.hasNextPage ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="self-start"
          disabled={list.isFetchingNextPage}
          focusableWhenDisabled
          onClick={() => {
            firstNew.current = shown;
            list.fetchNextPage().catch(globalThis.reportError);
          }}
        >
          {list.isFetchingNextPage ? "Loading…" : "Show more"}
        </Button>
      ) : null}
      <RemoveDialog
        open={isAsking}
        reader={asked}
        workerName={workerName}
        isSaving={write.isPending}
        error={refusal}
        onRemove={(reader) => {
          save(reader, true).catch(globalThis.reportError);
        }}
        onClose={() => setIsAsking(false)}
      />
    </section>
  );
}
