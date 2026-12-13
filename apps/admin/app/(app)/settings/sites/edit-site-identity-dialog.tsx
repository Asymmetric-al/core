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
import { Label } from "@asym/ui/components/shadcn/label";
import { Switch } from "@asym/ui/components/shadcn/switch";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";

import {
  errorText,
  isInvalidNameError,
  setSiteIdentity,
  stripNameEdges,
} from "./site-settings-api";
import type { SiteSummary } from "./site-settings-api";

const NAME_DESCRIPTION = "Up to 160 characters.";

export function EditSiteIdentityDialog({
  target,
  onClose,
  onSettled,
  finalFocus,
}: {
  target: SiteSummary | null;
  onClose: () => void;
  onSettled: () => Promise<void>;
  finalFocus: () => HTMLElement | boolean;
}) {
  const nameId = useId();
  const descriptionId = useId();
  const errorId = useId();
  const creditId = useId();
  const creditDescriptionId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const inFlightRef = useRef(false);
  const focusInputAfterInvalidRef = useRef(false);
  const [draftSiteId, setDraftSiteId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [footerCredit, setFooterCredit] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);

  if (target && draftSiteId !== target.id) {
    setDraftSiteId(target.id);
    setName(target.name);
    setFooterCredit(target.footer_credit);
    setError(null);
  } else if (!target && draftSiteId !== null) {
    setDraftSiteId(null);
  }

  useEffect(() => {
    if (target === null) {
      focusInputAfterInvalidRef.current = false;

      return;
    }

    if (!pending && focusInputAfterInvalidRef.current) {
      focusInputAfterInvalidRef.current = false;
      inputRef.current?.focus();
    }
  }, [pending, target]);

  const invalid = isInvalidNameError(error);

  const unchanged =
    target !== null &&
    stripNameEdges(name) === target.name &&
    footerCredit === target.footer_credit;

  const handleOpenChange = (next: boolean) => {
    if (next || inFlightRef.current) {
      return;
    }

    focusInputAfterInvalidRef.current = false;
    setError(null);
    onClose();
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (inFlightRef.current || !target) {
      return;
    }

    inFlightRef.current = true;
    const stripped = stripNameEdges(name);
    const nameChanged = stripped !== target.name;
    const creditChanged = footerCredit !== target.footer_credit;

    if (!nameChanged && !creditChanged) {
      inFlightRef.current = false;

      return;
    }

    setName(stripped);
    setError(null);
    setPending(true);
    let saved = false;

    try {
      const updated = await setSiteIdentity(target.id, {
        ...(nameChanged ? { name: stripped } : {}),
        ...(creditChanged ? { footerCredit } : {}),
      });

      saved = true;
      toast.success(`${updated.name} identity saved.`);
    } catch (caught) {
      setError(caught);

      if (isInvalidNameError(caught)) {
        focusInputAfterInvalidRef.current = true;
      }
    } finally {
      await onSettled();
      inFlightRef.current = false;
      setPending(false);

      if (saved) {
        onClose();
      }
    }
  };

  return (
    <Dialog open={target !== null} onOpenChange={handleOpenChange}>
      <DialogContent initialFocus={inputRef} finalFocus={finalFocus}>
        <DialogHeader>
          <DialogTitle>Edit Site identity</DialogTitle>
          <DialogDescription>
            Update the public Site name and whether the footer shows an
            Asymmetric.al credit.
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => void handleSubmit(event)}
          className="flex flex-col gap-4"
        >
          <Field data-invalid={invalid || undefined}>
            <FieldLabel htmlFor={nameId}>Site name</FieldLabel>
            <Input
              id={nameId}
              ref={inputRef}
              value={name}
              disabled={pending}
              autoComplete="off"
              aria-invalid={invalid || undefined}
              aria-describedby={
                invalid ? `${descriptionId} ${errorId}` : descriptionId
              }
              onChange={(event) => setName(event.target.value)}
            />
            <FieldDescription id={descriptionId}>
              {NAME_DESCRIPTION}
            </FieldDescription>
            {invalid ? (
              <FieldError id={errorId}>{errorText(error)}</FieldError>
            ) : null}
          </Field>
          <Field>
            <div className="flex items-center justify-between gap-4">
              <Label htmlFor={creditId}>
                Show Asymmetric.al credit in footer
              </Label>
              <Switch
                id={creditId}
                checked={footerCredit}
                disabled={pending}
                aria-describedby={creditDescriptionId}
                onCheckedChange={(checked) => setFooterCredit(Boolean(checked))}
              />
            </div>
            <FieldDescription id={creditDescriptionId}>
              Off by default. Turn on to show a small Asymmetric.al credit in
              this Site&apos;s public footer.
            </FieldDescription>
          </Field>
          {error && !invalid ? (
            <Alert variant="destructive" role="alert">
              <AlertDescription>{errorText(error)}</AlertDescription>
            </Alert>
          ) : null}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => handleOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={pending || unchanged}>
              Save changes
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
