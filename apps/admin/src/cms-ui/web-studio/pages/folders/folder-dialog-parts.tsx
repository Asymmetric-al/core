"use client";

import { Alert, AlertDescription } from "@asym/ui/components/shadcn/alert";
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
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { useId } from "react";

import { runDetached } from "../../../../../lib/detached";
import { FOLDER_HELPER_TEXT } from "../../../../cms/folders/copy";
import { MAX_FOLDER_NAME_LENGTH } from "../../../../cms/folders/name-rules";
import { eligibleParentOptions } from "./folder-api";
import type {
  FolderCommandFailure,
  FolderTree,
  FolderTreeNode,
} from "./folder-api";
import { FolderPath } from "./FolderPath";
import type { FolderCommand } from "./use-folder-command";
import type { LibraryFolders } from "./use-library-folders";

import type { ReactNode } from "react";

export const TOP_LEVEL = "top-level";

export type FolderDialogProps = {
  siteId: string;
  library: LibraryFolders;
  returnFocus: () => HTMLElement | null;
  onClose: () => void;
};

export function FolderCommandMessages({
  command,
  failure = command.failure,
  changes,
  onTryAgain,
}: {
  command: FolderCommand;
  failure?: FolderCommandFailure | null;
  changes: readonly string[];
  onTryAgain?: () => void;
}) {
  const sentences =
    command.isRefreshed && changes.length === 0
      ? ["This is the latest version. Try again."]
      : changes;

  return (
    <>
      {failure ? (
        <Alert variant="destructive" role="alert">
          <AlertDescription>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>{failure.error}</span>
              {failure.reload ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => window.location.reload()}
                >
                  Reload page
                </Button>
              ) : null}
              {failure.stale ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={command.isRefreshing}
                  focusableWhenDisabled
                  onClick={() => runDetached(command.refresh())}
                >
                  {command.isRefreshing ? "Refreshing…" : "Refresh"}
                </Button>
              ) : null}
              {failure.retryable && onTryAgain ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={onTryAgain}
                >
                  Try again
                </Button>
              ) : null}
            </div>
          </AlertDescription>
        </Alert>
      ) : null}
      <div role="status" className="text-sm text-foreground empty:sr-only">
        {sentences.map((sentence) => (
          <p key={sentence}>{sentence}</p>
        ))}
      </div>
    </>
  );
}

export function FolderFormDialog({
  title,
  submitLabel,
  sendingLabel,
  command,
  changes,
  canSubmit,
  returnFocus,
  onSubmit,
  onClose,
  children,
}: Pick<FolderDialogProps, "onClose" | "returnFocus"> & {
  title: string;
  submitLabel: string;
  sendingLabel: string;
  command: FolderCommand;
  changes: readonly string[];
  canSubmit: boolean;
  onSubmit: () => Promise<void>;
  children: ReactNode;
}) {
  const blocked =
    command.isSending ||
    command.isRefreshing ||
    !canSubmit ||
    command.failure?.permissionLost === true;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !command.isSending) {
          onClose();
        }
      }}
    >
      <DialogContent
        scrollable
        finalFocus={returnFocus}
        className="sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle className="mr-6 leading-tight">
            <span className="wrap-anywhere">{title}</span>
          </DialogTitle>
          <DialogDescription>{FOLDER_HELPER_TEXT}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();

            if (!blocked) {
              runDetached(onSubmit());
            }
          }}
        >
          <FolderCommandMessages command={command} changes={changes} />
          {children}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={command.isSending}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={blocked}>
              {command.isSending ? sendingLabel : submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function FolderNameField({
  value,
  error,
  placeholder,
  onChange,
}: {
  value: string;
  error: string | null;
  placeholder?: string;
  onChange: (name: string) => void;
}) {
  const id = useId();
  const errorId = `${id}-error`;

  return (
    <Field data-invalid={error !== null}>
      <FieldLabel htmlFor={id}>Name</FieldLabel>
      <Input
        id={id}
        value={value}
        maxLength={MAX_FOLDER_NAME_LENGTH}
        autoComplete="off"
        aria-invalid={error !== null}
        aria-describedby={error === null ? undefined : errorId}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
      {error === null ? null : <FieldError id={errorId}>{error}</FieldError>}
    </Field>
  );
}

export function useParentChoice(
  tree: FolderTree,
  chosen: string,
  moving?: FolderTreeNode,
) {
  const parents = eligibleParentOptions(tree.flat, moving);

  const isThere =
    chosen === TOP_LEVEL || parents.some(({ id }) => id === chosen);

  return {
    parents,
    value: isThere ? chosen : null,
    changes: isThere
      ? []
      : ["The folder you chose is no longer available. Choose another place."],
  };
}

export function FolderParentField({
  parents,
  value,
  description,
  disabled,
  onChange,
}: {
  parents: readonly FolderTreeNode[];
  value: string | null;
  description?: string;
  disabled: boolean;
  onChange: (parent: string) => void;
}) {
  const id = useId();

  const items = [
    { value: TOP_LEVEL, label: "Top level" },
    ...parents.map((folder) => ({
      value: folder.id,
      label: <FolderPath names={folder.pathSegments} />,
    })),
  ];

  return (
    <Field>
      <FieldLabel htmlFor={id}>Inside</FieldLabel>
      <Select
        wrapLabels
        items={items}
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          if (next !== null) {
            onChange(next);
          }
        }}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue placeholder="Choose a place" />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              <span>{item.label}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {description ? <FieldDescription>{description}</FieldDescription> : null}
    </Field>
  );
}
