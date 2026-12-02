"use client";

import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@asym/ui/components/shadcn/alert";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@asym/ui/components/shadcn/dialog";
import { Label } from "@asym/ui/components/shadcn/label";
import {
  RadioGroup,
  RadioGroupItem,
} from "@asym/ui/components/shadcn/radio-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@asym/ui/components/shadcn/select";
import { Spinner } from "@asym/ui/components/shadcn/spinner";
import { Textarea } from "@asym/ui/components/shadcn/textarea";
import { Globe, Undo2 } from "lucide-react";
import { formatAdminURL } from "payload/shared";
import { useId, useState } from "react";

import type { DocumentReleaseHeadPayload } from "./use-document-release-head";
import type { FormEvent } from "react";

export type DocumentPublishControlsProps = {
  apiRoute: string;
  docKind: "page" | "navigation";
  docId: string;
  siteId: string;
  locale: string;
  latestVersionId: string | null;
  navigationUpdatedAt: string | null;
  modified: boolean;
  headState: DocumentReleaseHeadPayload;
  onChanged: () => void;
};

type ReachChoice = "default" | "listed" | "link_only" | "";

async function readErrorMessage(
  response: Response,
  fallback: string,
): Promise<string> {
  const payload = (await response.json().catch(() => null)) as {
    error?: unknown;
    errors?: Array<{ message?: unknown }>;
  } | null;
  if (typeof payload?.error === "string" && payload.error.trim()) {
    return payload.error;
  }
  const first = payload?.errors?.[0]?.message;
  if (typeof first === "string" && first.trim()) {
    return first;
  }
  return fallback;
}

export function DocumentPublishControls({
  apiRoute,
  docKind,
  docId,
  siteId,
  locale,
  latestVersionId,
  navigationUpdatedAt,
  modified,
  headState,
  onChanged,
}: DocumentPublishControlsProps) {
  const [publishOpen, setPublishOpen] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [reach, setReach] = useState<ReachChoice>(
    headState.orgDefaultReach ? "default" : "",
  );
  const [pairedNavId, setPairedNavId] = useState<string>("none");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [withdrawError, setWithdrawError] = useState<string | null>(null);
  const [reasonError, setReasonError] = useState<string | null>(null);

  const defaultRadioId = useId();
  const listedRadioId = useId();
  const linkOnlyRadioId = useId();
  const navSelectId = useId();
  const reasonId = useId();
  const reasonErrorId = useId();

  if (!headState.canPublish) {
    return null;
  }

  const isLive = headState.head?.status === "live";
  const missingTarget =
    (docKind === "page" && !latestVersionId) ||
    (docKind === "navigation" && !navigationUpdatedAt);

  const resetPublish = () => {
    setReach(headState.orgDefaultReach ? "default" : "");
    setPairedNavId("none");
    setError(null);
  };

  const resetWithdraw = () => {
    setReason("");
    setWithdrawError(null);
    setReasonError(null);
  };

  const handlePublish = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (busy || modified || missingTarget) return;
    if (docKind === "page" && !reach) {
      setError("Choose a visibility reach before publishing.");
      return;
    }
    setBusy(true);
    setError(null);

    const pairedNav =
      docKind === "page" && pairedNavId !== "none"
        ? (headState.siteNavigations.find((nav) => nav.id === pairedNavId) ??
          null)
        : null;

    const payload = {
      siteId,
      locale,
      reach:
        docKind === "navigation"
          ? "listed"
          : reach === "default"
            ? null
            : reach,
      ...(docKind === "page"
        ? {
            page: { docId, versionId: latestVersionId! },
            ...(pairedNav
              ? {
                  navigation: {
                    docId: pairedNav.id,
                    updatedAt: pairedNav.updatedAt,
                  },
                }
              : {}),
          }
        : {
            navigation: { docId, updatedAt: navigationUpdatedAt! },
          }),
    };

    try {
      const url = formatAdminURL({
        apiRoute,
        path: "/web-studio/publish",
      });
      const response = await fetch(url, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        setError(
          await readErrorMessage(response, "Could not publish this document."),
        );
        return;
      }
      setPublishOpen(false);
      resetPublish();
      onChanged();
    } catch {
      setError("Could not reach the server. Check your connection and retry.");
    } finally {
      setBusy(false);
    }
  };

  const handleWithdraw = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
    const trimmed = reason.trim();
    if (!trimmed) {
      setReasonError("Enter a reason for withdrawing this document.");
      return;
    }
    setBusy(true);
    setReasonError(null);
    setWithdrawError(null);
    try {
      const url = formatAdminURL({
        apiRoute,
        path: "/web-studio/withdraw",
      });
      const response = await fetch(url, {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          siteId,
          docKind,
          docId,
          locale,
          reason: trimmed,
        }),
      });
      if (!response.ok) {
        setWithdrawError(
          await readErrorMessage(response, "Could not withdraw this document."),
        );
        return;
      }
      setWithdrawOpen(false);
      resetWithdraw();
      onChanged();
    } catch {
      setWithdrawError(
        "Could not reach the server. Check your connection and retry.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <Dialog
        open={publishOpen}
        onOpenChange={(next) => {
          if (busy) return;
          if (!next) resetPublish();
          setPublishOpen(next);
        }}
      >
        <DialogTrigger
          render={
            <Button size="sm">
              <Globe aria-hidden="true" />
              Publish
            </Button>
          }
        />
        <DialogContent scrollable>
          <form
            noValidate
            onSubmit={handlePublish}
            className="flex flex-col gap-4"
          >
            <DialogHeader>
              <DialogTitle>
                {docKind === "page" ? "Publish page" : "Publish navigation"}
              </DialogTitle>
              <DialogDescription>
                {docKind === "page"
                  ? "Make the latest saved draft version live on this Site."
                  : "Make the latest saved navigation menu live on this Site."}
              </DialogDescription>
            </DialogHeader>
            {modified ? (
              <Alert>
                <AlertTitle>Unsaved changes</AlertTitle>
                <AlertDescription>
                  Save your latest draft changes before publishing.
                </AlertDescription>
              </Alert>
            ) : null}
            {docKind === "page" ? (
              <fieldset className="flex flex-col gap-2">
                <legend className="text-sm font-medium">
                  Visibility reach
                </legend>
                <RadioGroup
                  value={reach}
                  onValueChange={(value) => {
                    if (
                      value === "default" ||
                      value === "listed" ||
                      value === "link_only"
                    ) {
                      setReach(value);
                      setError(null);
                    }
                  }}
                >
                  {headState.orgDefaultReach ? (
                    <div className="flex items-start gap-2">
                      <RadioGroupItem
                        id={defaultRadioId}
                        value="default"
                        disabled={busy}
                      />
                      <Label htmlFor={defaultRadioId}>
                        Organization default (
                        {headState.orgDefaultReach === "listed"
                          ? "Listed"
                          : "Link only"}
                        )
                      </Label>
                    </div>
                  ) : (
                    <p className="text-xs text-muted-foreground">
                      No organization default reach is set. Choose Listed or
                      Link only.
                    </p>
                  )}
                  <div className="flex items-start gap-2">
                    <RadioGroupItem
                      id={listedRadioId}
                      value="listed"
                      disabled={busy}
                    />
                    <Label htmlFor={listedRadioId}>
                      Listed — visible on the site and search
                    </Label>
                  </div>
                  <div className="flex items-start gap-2">
                    <RadioGroupItem
                      id={linkOnlyRadioId}
                      value="link_only"
                      disabled={busy}
                    />
                    <Label htmlFor={linkOnlyRadioId}>
                      Link only — accessible only by direct link
                    </Label>
                  </div>
                </RadioGroup>
              </fieldset>
            ) : (
              <p className="text-xs text-muted-foreground">
                Navigation menus are always published as Listed.
              </p>
            )}
            {docKind === "page" && headState.siteNavigations.length > 0 ? (
              <div className="flex flex-col gap-2">
                <Label htmlFor={navSelectId}>
                  Publish navigation together (optional)
                </Label>
                <Select
                  value={pairedNavId}
                  onValueChange={(value) => setPairedNavId(value ?? "none")}
                  disabled={busy}
                >
                  <SelectTrigger id={navSelectId} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Publish page only</SelectItem>
                    {headState.siteNavigations.map((nav) => (
                      <SelectItem key={nav.id} value={nav.id}>
                        {nav.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
            {error ? (
              <Alert variant="destructive">
                <AlertTitle>Publishing could not finish</AlertTitle>
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            ) : null}
            <DialogFooter>
              <DialogClose
                disabled={busy}
                render={<Button type="button" variant="outline" />}
              >
                Cancel
              </DialogClose>
              <Button
                type="submit"
                disabled={busy || modified || missingTarget}
              >
                {busy ? <Spinner aria-hidden="true" /> : null}
                {busy ? "Publishing…" : "Publish now"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {isLive ? (
        <Dialog
          open={withdrawOpen}
          onOpenChange={(next) => {
            if (busy) return;
            if (!next) resetWithdraw();
            setWithdrawOpen(next);
          }}
        >
          <DialogTrigger
            render={
              <Button variant="outline" size="sm">
                <Undo2 aria-hidden="true" />
                Withdraw
              </Button>
            }
          />
          <DialogContent>
            <form
              noValidate
              onSubmit={handleWithdraw}
              className="flex flex-col gap-4"
            >
              <DialogHeader>
                <DialogTitle>Withdraw from site</DialogTitle>
                <DialogDescription>
                  Remove the live release from the public site. Your draft stays
                  in Web Studio.
                </DialogDescription>
              </DialogHeader>
              <div className="flex flex-col gap-2">
                <Label htmlFor={reasonId}>Reason</Label>
                <Textarea
                  id={reasonId}
                  value={reason}
                  maxLength={500}
                  disabled={busy}
                  aria-invalid={reasonError ? true : undefined}
                  aria-describedby={reasonError ? reasonErrorId : undefined}
                  onChange={(event) => {
                    setReason(event.target.value);
                    if (reasonError) setReasonError(null);
                  }}
                />
                {reasonError ? (
                  <p id={reasonErrorId} className="text-sm text-destructive">
                    {reasonError}
                  </p>
                ) : null}
              </div>
              {withdrawError ? (
                <Alert variant="destructive">
                  <AlertTitle>Withdrawal could not finish</AlertTitle>
                  <AlertDescription>{withdrawError}</AlertDescription>
                </Alert>
              ) : null}
              <DialogFooter>
                <DialogClose
                  disabled={busy}
                  render={<Button type="button" variant="outline" />}
                >
                  Cancel
                </DialogClose>
                <Button type="submit" variant="destructive" disabled={busy}>
                  {busy ? <Spinner aria-hidden="true" /> : null}
                  {busy ? "Withdrawing…" : "Withdraw now"}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
