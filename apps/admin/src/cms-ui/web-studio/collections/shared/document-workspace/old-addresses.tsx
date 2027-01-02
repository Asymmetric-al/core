"use client";

import { budgetLimit } from "@asym/lib/cms/capacity-profile";
import { useStatusAnnouncer } from "@asym/ui/components/primitives/status-announcer";
import { Button } from "@asym/ui/components/shadcn/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@asym/ui/components/shadcn/dialog";
import { Input } from "@asym/ui/components/shadcn/input";
import { Label } from "@asym/ui/components/shadcn/label";
import { formatAdminURL } from "payload/shared";
import { useId, useRef, useState } from "react";
import { z } from "zod";

import { runDetached } from "../../../../../../lib/detached";
import {
  addressHistory,
  repairReceipt,
} from "../../../../../cms/address-contract";
import {
  AddressTarget,
  ChooseDifferentPage,
  SpokenStatus,
  useAddressRead,
} from "./address-target";
import type { AddressScope, Destination } from "./address-target";

type Repair = { path: string; revision: string | null; remove: boolean };

const refusal = z.object({ error: z.string() });

async function confirm(apiRoute: string, body: string, key: string) {
  try {
    const response = await fetch(
      formatAdminURL({ apiRoute, path: "/web-studio/repair-address" }),
      {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(budgetLimit("address.requestTime")),
      },
    );

    const answer: unknown = await response.json();

    const receipt = repairReceipt.safeParse(answer).data;

    if (response.ok && receipt?.revision === key) {
      return { ok: true, current: receipt.current } as const;
    }

    if ([400, 403, 409].includes(response.status)) {
      return {
        ok: false,
        error:
          refusal.safeParse(answer).data?.error ??
          "Review the web address and page again.",
      } as const;
    }
  } catch {
    return null;
  }

  return null;
}

function ReviewRepair({
  scope,
  repair,
  onBack,
  onSaved,
  busy,
  setBusy,
}: {
  scope: AddressScope;
  repair: Repair;
  onBack: () => void;
  onSaved: (result: string) => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const [path, setPath] = useState(repair.path);
  const [destination, choose] = useState<Destination>();
  const [focusSearch, setFocusSearch] = useState(Boolean(repair.revision));
  const [error, setError] = useState("");
  const [retry, setRetry] = useState<{ body: string; key: string }>();
  const submitting = useRef(false);
  const field = useId();
  const help = useId();
  const effect = useId();
  const locked = busy || Boolean(retry);

  async function save() {
    if (submitting.current || !path || (!repair.remove && !destination)) {
      return;
    }

    submitting.current = true;
    setBusy(true);
    setError("");
    const key = retry?.key ?? crypto.randomUUID();

    const body =
      retry?.body ??
      JSON.stringify({
        siteId: scope.siteId,
        path,
        revision: repair.revision,
        requestKey: key,
        targetReleaseId: destination?.releaseId ?? null,
      });

    const result = await confirm(scope.apiRoute, body, key);
    submitting.current = false;
    setBusy(false);

    if (!result) {
      setRetry({ body, key });
      setError(
        "We couldn’t confirm the change. Try again to check the same request.",
      );

      return;
    }

    setRetry(undefined);

    if (!result.ok) {
      setError(result.error);

      return;
    }

    if (!result.current) {
      onSaved(
        `Your change to ${path} was saved, but this address or its page has changed since. Open the address to check where it leads now.`,
      );

      return;
    }

    onSaved(
      destination
        ? `Old web address updated. ${path} now leads to “${destination.title}”. You can change it under Old web addresses on that page.`
        : `Old web address updated. Visitors at ${path} now see “Page not found”.`,
    );
  }

  let label = "Confirm fix";

  if (repair.remove) {
    label = "Confirm removal";
  } else if (repair.revision) {
    label = "Confirm change";
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      {repair.revision ? (
        <p className="wrap-anywhere font-medium">{path}</p>
      ) : (
        <div className="flex flex-col gap-2">
          <Label htmlFor={field}>Old web address</Label>
          <Input
            id={field}
            value={path}
            disabled={locked}
            maxLength={budgetLimit("page.addressCharacters") + 1}
            placeholder="/old-page"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-describedby={help}
            onChange={(event) => {
              setPath(event.target.value);
              setError("");
            }}
          />
          <p id={help} className="text-sm text-muted-foreground">
            Use a path on this website starting with /. Leave out the website
            name.
          </p>
        </div>
      )}
      {!repair.remove && !destination ? (
        <AddressTarget
          apiRoute={scope.apiRoute}
          siteId={scope.siteId}
          disabled={locked}
          onChoose={choose}
          focusSearch={focusSearch}
        />
      ) : null}
      {destination ? (
        <ChooseDifferentPage
          disabled={locked}
          onClick={() => {
            choose(undefined);
            setFocusSearch(true);
            setError("");
          }}
        />
      ) : null}
      <SpokenStatus id={effect} className="text-sm wrap-anywhere">
        {repair.remove
          ? `Visitors at ${path} will see “Page not found”. Links to it in your menus disappear. This address stays reserved.`
          : null}
        {destination
          ? `Visitors at ${path || "the old address"} will go to “${destination.title}” (${destination.path}).`
          : null}
      </SpokenStatus>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          disabled={busy}
          variant="outline"
          onClick={onBack}
        >
          Back to addresses
        </Button>
        <Button
          type="button"
          aria-describedby={effect}
          disabled={busy || !path || (!repair.remove && !destination)}
          variant={repair.remove ? "destructive" : "default"}
          onClick={() => runDetached(save())}
        >
          {retry ? "Try again" : label}
        </Button>
      </div>
    </div>
  );
}

function History({
  scope,
  onReview,
  saved,
}: {
  scope: AddressScope;
  onReview: (repair: Repair) => void;
  saved: string;
}) {
  const [offset, setOffset] = useState(0);

  const params = new URLSearchParams({
    siteId: scope.siteId,
    docId: scope.docId,
    offset: String(offset),
  });

  const { data, last, reload } = useAddressRead(
    scope.apiRoute,
    `old-addresses?${params}`,
    addressHistory,
  );

  const loading = data === undefined;
  const shown = loading ? last : data;
  const paged = offset > 0 || Boolean(shown?.more);

  return (
    <>
      {saved ? (
        <p className="text-sm wrap-anywhere text-muted-foreground">{saved}</p>
      ) : null}
      <SpokenStatus className="text-sm text-muted-foreground">
        {data && data.rows.length > 0 && paged ? (
          <span className="block">
            Showing {offset + 1}–{offset + data.rows.length}.
          </span>
        ) : null}
        {loading ? "Checking old addresses…" : null}
        {data && !data.rows.length && !data.hidden
          ? "No old addresses yet."
          : null}
        {data && data.hidden > 0
          ? `${data.hidden} ${data.hidden === 1 ? "address is" : "addresses are"} hidden for safety.`
          : null}
      </SpokenStatus>
      {data === null ? (
        <>
          <p role="alert">We couldn’t check old addresses.</p>
          <Button type="button" onClick={reload}>
            Try again
          </Button>
        </>
      ) : null}
      {shown ? (
        <>
          <ul className="flex min-w-0 flex-col gap-3">
            {shown.rows.map(({ path, revision }) => (
              <li
                key={path}
                className="flex flex-wrap items-center justify-between gap-2 text-sm"
              >
                <span className="min-w-0 wrap-anywhere">{path}</span>
                {revision ? (
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={`Change ${path}`}
                      onClick={() =>
                        onReview({ path, revision, remove: false })
                      }
                    >
                      Change
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      aria-label={`Remove ${path}`}
                      onClick={() => onReview({ path, revision, remove: true })}
                    >
                      Remove
                    </Button>
                  </div>
                ) : (
                  <span className="text-muted-foreground">
                    Protected automatically
                  </span>
                )}
              </li>
            ))}
          </ul>
          {paged || loading ? (
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={!offset || loading}
                focusableWhenDisabled
                onClick={() =>
                  setOffset(offset - budgetLimit("address.historyRows"))
                }
              >
                Previous
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={!shown.more || loading}
                focusableWhenDisabled
                onClick={() =>
                  setOffset(offset + budgetLimit("address.historyRows"))
                }
              >
                Next
              </Button>
            </div>
          ) : null}
          <Button
            type="button"
            onClick={() =>
              onReview({ path: "", revision: null, remove: false })
            }
          >
            Fix an old web address
          </Button>
        </>
      ) : null}
    </>
  );
}

export function OldAddresses({
  automatic,
  ...scope
}: AddressScope & { automatic: boolean }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState("");
  const [repair, setRepair] = useState<Repair>();
  const title = useRef<HTMLHeadingElement>(null);
  const announce = useStatusAnnouncer();

  function review(next?: Repair, result = "") {
    setRepair(next);
    setSaved(result);
    title.current?.focus();
    announce(result);
  }

  let description =
    "Check what visitors will see before confirming. Changes take effect immediately.";

  if (!repair) {
    description = automatic
      ? "Earlier addresses for this page are protected automatically. You can also fix a link from an older website."
      : "You can fix a link from an older website.";
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) {
          setOpen(next);

          if (!next) {
            setRepair(undefined);
            setSaved("");
          }
        }
      }}
    >
      <DialogTrigger
        render={
          <Button type="button" size="sm" variant="outline">
            Old web addresses
          </Button>
        }
      />
      <DialogContent scrollable showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1}>
            Old web addresses
          </DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {open &&
          (repair ? (
            <ReviewRepair
              scope={scope}
              repair={repair}
              onSaved={(result) => review(undefined, result)}
              onBack={() => review()}
              busy={busy}
              setBusy={setBusy}
            />
          ) : (
            <History scope={scope} saved={saved} onReview={review} />
          ))}
      </DialogContent>
    </Dialog>
  );
}
