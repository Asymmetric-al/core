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
import { FieldError } from "@asym/ui/components/shadcn/field";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import * as React from "react";
import { toast } from "sonner";

import { useSaveSupportSavedView } from "../../hooks/use-support-mutations";
import { useSupportSavedViews } from "../../hooks/use-support-saved-views";

import type { SupportSavedView, SupportInboxRouteState } from "../../types";

interface SaveViewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Live state from the inbox toolbar — captured into the saved view. */
  routeState: SupportInboxRouteState;
  /** When set, the dialog renames + reshapes an existing saved view. */
  editingView?: SupportSavedView | null;
}

const VIEW_SCOPES = ["personal", "workspace"] as const;

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, "-")
    .replaceAll(/^-+|-+$/g, "")
    .slice(0, 60);
}

function SaveViewForm({
  onOpenChange,
  routeState,
  editingView,
}: Omit<SaveViewDialogProps, "open">) {
  const { access } = useSupportSavedViews();
  const saveSavedView = useSaveSupportSavedView();
  const [name, setName] = React.useState(editingView?.name ?? "");

  const [scope, setScope] = React.useState<"personal" | "workspace">(
    editingView?.scope ?? "personal",
  );

  const nameRef = React.useRef<HTMLInputElement>(null);
  const [nameError, setNameError] = React.useState("");
  const trimmed = name.trim();

  const handleSave = async () => {
    if (trimmed.length === 0) {
      setNameError("Enter a view name.");
      nameRef.current?.focus();

      return;
    }

    if (scope === "workspace" && !access.canManageAll) {
      return;
    }

    try {
      await saveSavedView.mutateAsync({
        id: editingView?.id,
        name: trimmed,
        slug:
          editingView?.slug ??
          (slugify(trimmed) || `view-${crypto.randomUUID().slice(0, 8)}`),
        ownerAgentId:
          scope === "personal"
            ? (editingView?.ownerAgentId ?? access.agentId)
            : null,
        scope,
        filter: {
          view: routeState.view,
          layout: routeState.layout,
          status: routeState.status,
          q: routeState.q,
          labelSlugs: routeState.labelSlugs,
          assignee: routeState.assignee,
        },
      });
      toast.success(editingView ? "View updated." : "View saved.");
      onOpenChange(false);
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Could not save the view.",
      );
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {editingView ? "Edit saved view" : "Save current filter"}
        </DialogTitle>
        <DialogDescription>
          {editingView ? "Saving also replaces its filters with" : "Saves"} the
          inbox’s current view, layout, status, labels, assignee, and search.
        </DialogDescription>
      </DialogHeader>
      {/* `contents` keeps the dialog's grid spacing between body and footer. */}
      <form
        className="contents"
        onSubmit={(event) => {
          event.preventDefault();

          if (!saveSavedView.isPending) {
            handleSave().catch(globalThis.reportError);
          }
        }}
      >
        <div className="flex flex-col gap-4 py-2">
          <div className="space-y-2">
            <Label htmlFor="support-save-view-name">Name</Label>
            <Input
              id="support-save-view-name"
              ref={nameRef}
              value={name}
              aria-invalid={nameError ? true : undefined}
              aria-describedby={
                nameError ? "support-save-view-name-error" : undefined
              }
              onChange={(event) => {
                setName(event.target.value);
                setNameError("");
              }}
              placeholder="Mine - Open"
              maxLength={80}
              autoFocus={Boolean(editingView)}
            />
            <FieldError id="support-save-view-name-error">
              {nameError}
            </FieldError>
          </div>
          <div className="space-y-2">
            <p
              id="support-save-view-scope"
              className="text-sm leading-none font-medium"
            >
              Scope
            </p>
            <RadioGroup
              aria-labelledby="support-save-view-scope"
              value={scope}
              onValueChange={(next) => {
                const nextScope = VIEW_SCOPES.find((option) => option === next);

                if (nextScope) {
                  setScope(nextScope);
                }
              }}
            >
              <div className="flex items-center gap-2">
                <RadioGroupItem value="personal" id="scope-personal" />
                <Label htmlFor="scope-personal">Just me</Label>
              </div>
              <div className="flex items-center gap-2">
                <RadioGroupItem
                  value="workspace"
                  id="scope-workspace"
                  disabled={!access.canManageAll}
                  aria-describedby={
                    access.canManageAll ? undefined : "workspace-scope-reason"
                  }
                />
                <Label htmlFor="scope-workspace">Whole workspace</Label>
              </div>
            </RadioGroup>
            {!access.canManageAll && (
              <p
                id="workspace-scope-reason"
                className="text-xs text-muted-foreground"
              >
                Only support admins can share a view with the whole workspace.
              </p>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            focusableWhenDisabled={saveSavedView.isPending}
            type="submit"
            disabled={saveSavedView.isPending}
          >
            {editingView ? "Save changes" : "Save view"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

/**
 * Names the active inbox filter and saves it through
 * `useSaveSupportSavedView` (the saved-views route); the mutation
 * invalidates the support query cache, so the saved-views bar updates on
 * its own.
 */
export function SaveViewDialog({
  open,
  onOpenChange,
  routeState,
  editingView,
}: SaveViewDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {/* The popup unmounts while closed and the key follows the target
            view, so the form re-initializes from props on every open without
            a reset effect. */}
        <SaveViewForm
          key={editingView?.id ?? "new"}
          onOpenChange={onOpenChange}
          routeState={routeState}
          editingView={editingView}
        />
      </DialogContent>
    </Dialog>
  );
}
