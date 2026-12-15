"use client";

import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@asym/ui/components/shadcn/dialog";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";

import type { ViewNameDialogState } from "./use-gift-history-view-controller";
import type { CrmNamedView } from "@asym/database/types";

function viewNameDialogTitle(state: ViewNameDialogState): string {
  switch (state.mode) {
    case "create": {
      return "Save current as view";
    }

    case "rename": {
      return "Rename view";
    }

    case "duplicate": {
      return "Duplicate view";
    }

    default: {
      const exhaustiveState: never = state;

      return exhaustiveState;
    }
  }
}

interface ViewSettingsResetDialogProps {
  description: string | undefined;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ViewSettingsResetDialog({
  description,
  onCancel,
  onConfirm,
}: ViewSettingsResetDialogProps) {
  if (!description) {
    return null;
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onCancel();
        }
      }}
    >
      <DialogContent
        className="sm:max-w-md"
        data-testid="view-settings-reset-preview"
      >
        <DialogHeader>
          <DialogTitle>Reset view settings</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button onClick={onConfirm}>Reset</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface SetTenantDefaultDialogProps {
  open: boolean;
  isSaving: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Publishing to the whole organization always confirms first, mirroring the
 * reset-preview idiom (#272).
 */
export function SetTenantDefaultDialog({
  open,
  isSaving,
  onCancel,
  onConfirm,
}: SetTenantDefaultDialogProps) {
  if (!open) {
    return null;
  }

  return (
    <Dialog
      open
      onOpenChange={(dialogOpen) => {
        if (!dialogOpen) {
          onCancel();
        }
      }}
    >
      <DialogContent
        className="sm:max-w-md"
        data-testid="tenant-default-confirm"
      >
        <DialogHeader>
          <DialogTitle>Set organization default</DialogTitle>
          <DialogDescription>
            The current columns, filters, sort, and pinned row action become the
            default for everyone in your organization. Personal view settings
            are not changed and keep overriding the organization default.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="outline" onClick={onCancel}>
              Cancel
            </Button>
            <Button
              disabled={isSaving}
              focusableWhenDisabled={isSaving}
              onClick={onConfirm}
            >
              {isSaving ? "Saving..." : "Set organization default"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface NamedViewNameDialogProps {
  state: ViewNameDialogState | null;
  value: string;
  onCancel: () => void;
  onSubmit: () => void;
  onValueChange: (value: string) => void;
}

export function NamedViewNameDialog({
  state,
  value,
  onCancel,
  onSubmit,
  onValueChange,
}: NamedViewNameDialogProps) {
  if (!state) {
    return null;
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onCancel();
        }
      }}
    >
      <DialogContent
        className="sm:max-w-md"
        data-testid="named-view-name-dialog"
      >
        <DialogHeader>
          <DialogTitle>{viewNameDialogTitle(state)}</DialogTitle>
          <DialogDescription>
            Named views are personal — they save your columns, filters, sort,
            and pinned row action.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Label htmlFor="named-view-name">View name</Label>
          <Input
            id="named-view-name"
            value={value}
            onChange={(event) => onValueChange(event.target.value)}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button disabled={!value.trim()} onClick={onSubmit}>
            Save view
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface DeleteNamedViewDialogProps {
  nextDefaultChoice: string;
  onCancel: () => void;
  onConfirm: () => void;
  onNextDefaultChoiceChange: (value: string) => void;
  view: CrmNamedView | null;
  views: CrmNamedView[];
}

export function DeleteNamedViewDialog({
  nextDefaultChoice,
  onCancel,
  onConfirm,
  onNextDefaultChoiceChange,
  view,
  views,
}: DeleteNamedViewDialogProps) {
  if (!view) {
    return null;
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onCancel();
        }
      }}
    >
      <DialogContent
        className="sm:max-w-md"
        data-testid="named-view-delete-dialog"
      >
        <DialogHeader>
          <DialogTitle>Delete “{view.name}”</DialogTitle>
          <DialogDescription>
            {view.isDefault
              ? "This is your default view. Choose another default or fall back to the organization or system default."
              : "This personal view will be removed. Your current working settings stay as they are."}
          </DialogDescription>
        </DialogHeader>
        {view.isDefault ? (
          <RadioGroup
            aria-label="Replacement default view"
            value={nextDefaultChoice}
            onValueChange={onNextDefaultChoiceChange}
          >
            {views.flatMap((candidate) =>
              candidate.id === view.id
                ? []
                : [
                    <div
                      key={candidate.id}
                      className="flex items-center gap-2 text-sm"
                    >
                      <RadioGroupItem
                        value={candidate.id}
                        id={`next-default-view-${candidate.id}`}
                      />
                      <Label htmlFor={`next-default-view-${candidate.id}`}>
                        Make “{candidate.name}” the default
                      </Label>
                    </div>,
                  ],
            )}
            <div className="flex items-center gap-2 text-sm">
              <RadioGroupItem value="" id="next-default-view-none" />
              <Label htmlFor="next-default-view-none">
                No default (use the organization or system default)
              </Label>
            </div>
          </RadioGroup>
        ) : null}
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={onConfirm}>
            Delete view
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
